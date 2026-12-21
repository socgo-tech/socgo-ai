import fs from 'node:fs';
import { repo } from '../db/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { personalizeZaloMessage, splitZaloMessageParts } from './personalize.js';
import { readMediaMeta, resolveMediaRef } from './campaignMedia.js';
import type { ZaloAccount, ZaloCampaign, ZaloCampaignTarget } from './types.js';
import { zaloPersonalService } from './zaloPersonalService.js';
import { getTodayVnDate, zaloRepo } from './zaloRepo.js';
import { isEmergencyStopActive, readEmergencyStopState } from '../emergency/emergencyService.js';
import { buildScheduledDelegationSubject, type ServerVerifiedSubject } from '../policy/policyEngine.js';
import {
  resolveStoredApprovalRecord,
  verifyLocalFilesMatchSnapshot,
} from '../policy/approvalBinding.js';
import { computeZaloCampaignScheduleOptions } from '../policy/executionSnapshotBuilders.js';
import { config } from '../config.js';

let schedulerTimer: NodeJS.Timeout | null = null;
let ticking = false;
const nextAllowedRunAt = new Map<string, number>(); // campaignId -> epoch ms
const accountCooldownUntil = new Map<string, number>(); // accountId -> epoch ms

export function resetCampaignScheduleWait(campaignId: string): void {
  nextAllowedRunAt.delete(campaignId);
}

export function resetZaloAccountCooldowns(): void {
  accountCooldownUntil.clear();
}

function isWithinVnSchedule(startTime: string, endTime: string, nowMs = Date.now()): boolean {
  const vnNow = new Date(nowMs + 7 * 3600 * 1000);
  const hh = vnNow.getUTCHours();
  const mm = vnNow.getUTCMinutes();
  const curMin = hh * 60 + mm;

  const parseHM = (s: string, fallbackMin: number) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec((s || '').trim());
    if (!m) return fallbackMin;
    const h = Math.max(0, Math.min(23, Number(m[1])));
    const min = Math.max(0, Math.min(59, Number(m[2])));
    return h * 60 + min;
  };
  // Tôn trọng đúng khung giờ chiến dịch đã cấu hình (mặc định 07:00 - 21:00 UTC+7;
  // nếu Giám đốc chủ động mở rộng sang 23:00 hoặc sớm hơn thì chạy đúng theo giờ đã chỉnh).
  const minBound = parseHM(startTime, 7 * 60);
  const maxBound = parseHM(endTime, 21 * 60);
  if (maxBound >= minBound) {
    return curMin >= minBound && curMin <= maxBound;
  }
  // Hỗ trợ khung giờ qua nửa đêm (VD: 22:00 - 02:00)
  return curMin >= minBound || curMin <= maxBound;
}

function accountHasQuota(acc: ZaloAccount, taskType: ZaloCampaign['task_type'], campDailyLimit: number): boolean {
  if (acc.status !== 'active' || !acc.enabled) return false;
  if (taskType === 'friend') {
    return acc.friends_sent_today < Math.min(acc.daily_friend_limit, campDailyLimit);
  }
  if (taskType === 'post' || taskType === 'group') {
    return acc.posts_sent_today < Math.min(acc.daily_group_post_limit, campDailyLimit);
  }
  if (taskType === 'join_group') {
    return acc.sent_today < Math.min(acc.daily_stranger_limit, campDailyLimit);
  }
  return acc.sent_today < Math.min(acc.daily_stranger_limit, campDailyLimit);
}

/**
 * Chiến dịch Tương tác nhóm có thể nhắm tới THÀNH VIÊN của nhóm (target có uid, không có group_id):
 * khi đó mỗi lượt là nhắn tin riêng hoặc gửi lời mời kết bạn cho thành viên đó.
 */
function effectiveTaskType(
  campType: ZaloCampaign['task_type'],
  target?: ZaloCampaignTarget
): ZaloCampaign['task_type'] {
  if (campType === 'group' && target && !target.group_id && target.uid) {
    return target.action === 'friend' ? 'friend' : 'message';
  }
  return campType;
}

/** Lấy msgId Zalo trả về sau khi gửi (zca-js: { message: { msgId }, attachment: [...] }). */
export function extractSentMsgId(res: unknown): string | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = res as any;
  const id = r?.message?.msgId ?? r?.attachment?.[0]?.msgId ?? r?.msgId;
  return id !== undefined && id !== null && String(id) !== '' ? String(id) : null;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shortMessageGapMs(): number {
  return 2000 + Math.floor(Math.random() * 3001); // 2–5 giây tự nhiên giữa các tin ngắn
}

/**
 * Gửi nội dung chiến dịch:
 * - Hỗ trợ tách 1 nội dung dài thành 2–5 tin nhắn ngắn liên tiếp (cách nhau 2–5s tự nhiên như bạn bè).
 * - Chữ + ảnh/tệp gửi qua sendMessage (đính kèm đi cùng tin ngắn cuối); video gửi riêng dạng phát trực tiếp.
 */
async function sendCampaignContent(
  accountId: string,
  threadId: string,
  isGroup: boolean,
  text: string,
  attachments: string[],
  campaignAuth?: {
    subject: ServerVerifiedSubject | null;
    approvalStatus: 'none' | 'approved';
    approvalId?: string | null;
    entityType?: string;
    entityId?: string;
    skipShortMessageDelay?: boolean;
    slotIndex?: number;
    accountDailyLimit?: number;
    campaignId?: string;
    campaignDailyLimit?: number;
    accountCooldownSec?: number;
  },
): Promise<{ firstMsgId: string | null; sentParts: Array<{ text: string; msgId: string | null }> }> {
  const emergencyRes = await readEmergencyStopState();
  if (emergencyRes.state !== 'inactive') {
    throw new Error('Đang bật hoặc không xác minh được Chế độ dừng khẩn cấp — chặn gửi tin nhắn Zalo.');
  }
  // C02: NEVER silently drop missing approved attachments and fall back to text-only!
  const rawAttachments = (Array.isArray(attachments) ? attachments : []).map((r) => String(r || '').trim()).filter(Boolean);
  const resolved: string[] = [];
  for (const ref of rawAttachments) {
    const resolvedPath = resolveMediaRef(ref);
    if (!resolvedPath || !fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
      throw new Error(
        `Chặn gửi Zalo (MEDIA_FILE_UNVERIFIABLE): Tệp đính kèm đã duyệt "${ref}" không tồn tại hoặc không đọc được trên đĩa — tuyệt đối không tự chuyển sang gửi chỉ chữ.`,
      );
    }
    resolved.push(resolvedPath);
  }
  // C02 & D03-2: Fail-closed verification that exact bytes on disk match approved snapshot BEFORE sending Part 1!
  if (resolved.length > 0) {
    if (!campaignAuth?.approvalId) {
      throw new Error('Chặn gửi Zalo (APPROVAL_REQUIRED): Thiếu approvalId để xác minh phiên bản tệp đính kèm.');
    }
    const approvedRec = await resolveStoredApprovalRecord(campaignAuth.approvalId);
    if (!approvedRec || approvedRec.status !== 'approved' || !approvedRec.snapshot) {
      throw new Error(
        'Chặn gửi Zalo (APPROVAL_VERSION_MISMATCH): Thiếu bản ghi phê duyệt hợp lệ để xác minh phiên bản tệp đính kèm.',
      );
    }
    const match = verifyLocalFilesMatchSnapshot(approvedRec.snapshot, resolved);
    if (!match.ok) {
      throw new Error(`Chặn gửi Zalo (APPROVAL_VERSION_MISMATCH): ${match.reason}`);
    }
  }
  const videos = resolved.filter((p) => readMediaMeta(p).kind === 'video');
  const others = resolved.filter((p) => !videos.includes(p));

  const parts = splitZaloMessageParts(text, 5);
  const messageParts = parts.length > 0 ? parts : [text];
  const sentParts: Array<{ text: string; msgId: string | null }> = [];
  let firstMsgId: string | null = null;

  const baseRunKey = campaignAuth?.entityId
    ? `zalo_camp:${campaignAuth.entityId}:slot:${campaignAuth.slotIndex ?? 0}:to:${threadId}`
    : `zalo_send:to:${threadId}`;
  const quotaCfg =
    campaignAuth?.accountDailyLimit !== undefined || campaignAuth?.campaignDailyLimit !== undefined
      ? {
          ...(campaignAuth.accountDailyLimit !== undefined ? { accountDailyLimit: campaignAuth.accountDailyLimit } : {}),
          ...(campaignAuth.campaignId && campaignAuth.campaignDailyLimit !== undefined
            ? { campaignId: campaignAuth.campaignId, campaignDailyLimit: campaignAuth.campaignDailyLimit }
            : {}),
          ...(campaignAuth.accountCooldownSec && campaignAuth.accountCooldownSec > 0
            ? { accountCooldownSec: campaignAuth.accountCooldownSec }
            : {}),
        }
      : undefined;

  const basePolicyContext = {
    entryPoint: 'scheduler' as const,
    subject: campaignAuth?.subject ?? null,
    approvalStatus: campaignAuth?.approvalStatus ?? ('none' as const),
    approvalId: campaignAuth?.approvalId ?? null,
    entityType: campaignAuth?.entityType,
    entityId: campaignAuth?.entityId,
  };

  // Gửi lần lượt các tin nhắn ngắn đầu tiên (chỉ chữ), cách nhau 2–5 giây
  for (let i = 0; i < messageParts.length - 1; i++) {
    if (await isEmergencyStopActive()) {
      throw new Error('Đang bật Chế độ dừng khẩn cấp — dừng gửi các tin nhắn tiếp theo.');
    }
    const partText = messageParts[i];
    const sent = await zaloPersonalService.sendMessage(accountId, threadId, {
      content: partText,
      isGroup,
      filePaths: [],
      policyContext: {
        ...basePolicyContext,
        executionControl: {
          businessRunKey: `${baseRunKey}:part:${i}`,
          workerId: 'zalo-campaign-scheduler',
          quota: i === 0 ? quotaCfg : undefined,
        },
      },
    });
    const partMsgId = extractSentMsgId(sent?.res);
    if (!firstMsgId) firstMsgId = partMsgId;
    sentParts.push({ text: partText, msgId: partMsgId });
    if (!campaignAuth?.skipShortMessageDelay) {
      await sleepMs(shortMessageGapMs());
    }
  }

  // Tin ngắn cuối cùng: gửi kèm ảnh/tệp (nếu có) và video (nếu có)
  const lastText = messageParts[messageParts.length - 1] || '';
  let textSent = false;
  let lastMsgId: string | null = null;
  if (others.length > 0 || videos.length === 0) {
    const sent = await zaloPersonalService.sendMessage(accountId, threadId, {
      content: lastText,
      isGroup,
      filePaths: others,
      policyContext: {
        ...basePolicyContext,
        executionControl: {
          businessRunKey: `${baseRunKey}:part:${messageParts.length - 1}`,
          workerId: 'zalo-campaign-scheduler',
          quota: messageParts.length === 1 ? quotaCfg : undefined,
        },
      },
    });
    lastMsgId = extractSentMsgId(sent?.res);
    if (!firstMsgId) firstMsgId = lastMsgId;
    textSent = true;
  }
  for (let vi = 0; vi < videos.length; vi++) {
    const v = videos[vi];
    const meta = readMediaMeta(v);
    const thumbPath = meta.thumb ? resolveMediaRef(`zalo/${meta.thumb}`) : null;
    const sent = await zaloPersonalService.sendVideoFile(accountId, threadId, {
      videoPath: v,
      thumbPath,
      msg: textSent ? '' : lastText,
      isGroup,
      duration: meta.duration,
      width: meta.width,
      height: meta.height,
      policyContext: {
        ...basePolicyContext,
        executionControl: {
          businessRunKey: `${baseRunKey}:video:${vi}`,
          workerId: 'zalo-campaign-scheduler',
          quota: !textSent && vi === 0 ? quotaCfg : undefined,
        },
      },
    });
    const vMsgId = extractSentMsgId(sent?.res);
    if (!lastMsgId) lastMsgId = vMsgId;
    if (!firstMsgId) firstMsgId = vMsgId;
    textSent = true;
  }
  sentParts.push({ text: lastText, msgId: lastMsgId });

  return { firstMsgId, sentParts };
}

/** Ghi các tin vừa gửi vào hộp thư chung để khách trả lời là nối đúng hội thoại. */
async function recordOutgoingDirect(
  acc: ZaloAccount,
  threadId: string,
  peerName: string,
  target: ZaloCampaignTarget,
  camp: ZaloCampaign,
  sentParts: Array<{ text: string; msgId: string | null }>
): Promise<void> {
  const validParts = sentParts.filter((p) => p.text || p.msgId);
  const lastText = validParts[validParts.length - 1]?.text || '';
  const conv = await zaloRepo.upsertConversation({
    account_id: acc.id,
    peer_id: threadId,
    peer_name: peerName,
    peer_phone: target.phone || null,
    conversation_type: threadId === acc.zalo_id ? 'SELF' : 'DIRECT',
    last_message: lastText,
    last_message_at: new Date().toISOString(),
    campaign_id: camp.id,
    contact_basis: target.basis || camp.target_source || 'Chiến dịch Zalo đã duyệt',
  });
  // Gắn msg_id của Zalo: khi Zalo báo lại tin vừa gửi (selfListen), bản ghi trùng sẽ bị bỏ qua
  for (const part of validParts) {
    await zaloRepo.addChatMessage({
      conversation_id: conv.id,
      msg_id: part.msgId,
      sender_id: acc.zalo_id || null,
      sender_type: 'user',
      sender_name: acc.name,
      is_self: true,
      content: part.text,
    });
  }
  broadcastRealtime('zalo_inbox', 'INSERT', conv.id);
}

function randomDelayMs(minSec: number, maxSec: number): number {
  const lo = Math.max(10, minSec || 25);
  const hi = Math.max(lo, maxSec || lo + 25);
  return (lo + Math.floor(Math.random() * (hi - lo + 1))) * 1000;
}

async function finalizeZaloCampaignTask(campId: string, accounts: ZaloAccount[]): Promise<void> {
  const camp = await zaloRepo.getCampaign(campId);
  if (!camp || !camp.source_task_id) return;
  try {
    const task = await repo.getTask(camp.source_task_id);
    if (!task || task.status === 'COMPLETED') return;
    const total = Array.isArray(camp.targets) ? camp.targets.length : camp.target_count || 0;
    const usedAccs = accounts
      .filter((a) => camp.account_ids.includes(a.id))
      .map((a) => a.name)
      .join(', ');
    const success = camp.success_count || 0;
    const errCount = camp.error_count || 0;
    const replies = camp.reply_count || 0;
    const report = [
      `Báo cáo hoàn thành chiến dịch Zalo **${camp.code}** — ${camp.title}:`,
      `- Tài khoản thực hiện: **${usedAccs || 'Zalo SocGO'}**`,
      camp.target_source ? `- Nhóm / Nguồn mục tiêu: **${camp.target_source}**` : '',
      `- Tiến độ gửi: **${camp.sent_count}/${total}** người nhận (100%)`,
      `- Gửi thành công: **${success}** người`,
      `- Lỗi / không gửi được: **${errCount}** người`,
      `- Số người đã phản hồi (tính tới lúc hoàn tất): **${replies}** người`,
    ]
      .filter(Boolean)
      .join('\n');

    await repo.updateTask(task.id, { status: 'COMPLETED', output_text: report });
    await repo.addTaskLog({
      task_id: task.id,
      actor: 'Zalo Scheduler',
      action: 'CAMPAIGN_COMPLETED',
      note: `Hoàn tất ${camp.code}: ${success}/${total} thành công, ${errCount} lỗi, ${replies} phản hồi → COMPLETED.`,
    });
    broadcastRealtime('tasks', 'UPDATE', task.id);

    if (task.project_id) {
      const pTasks = await repo.listTasks({ projectId: task.project_id });
      const allDone = pTasks.length > 0 && pTasks.every((t) => t.id === task.id || t.status === 'COMPLETED');
      if (allDone) {
        await repo.updateProject(task.project_id, { status: 'done' }).catch(() => {});
      }
      broadcastRealtime('projects', 'UPDATE', task.project_id);
      const ceoMsg = await repo.createCeoMessage({
        project_id: task.project_id,
        sender: 'ceo',
        content: report,
        status: 'done',
      });
      broadcastRealtime('ceo_messages', 'INSERT', ceoMsg.id);
    }
  } catch (err) {
    logWarn('Không chốt được phiếu nguồn khi hoàn tất chiến dịch Zalo', {
      campaignId: campId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function processCampaign(
  camp: ZaloCampaign,
  accounts: ZaloAccount[],
  opts?: { nowMs?: number; skipShortMessageDelay?: boolean },
): Promise<void> {
  // 1. STRICT SAFETY: Campaign MUST have an approved execution snapshot matching schedule, conditions & version (C03)!
  if (!camp.approval_id) {
    logWarn('Chiến dịch Zalo thiếu approval_id -> tự động tạm dừng', { code: camp.code });
    await zaloRepo.updateCampaign(camp.id, { status: 'pending_approval' });
    return;
  }
  const approval = await repo.getApproval(camp.approval_id);
  if (!approval || approval.status !== 'approved') {
    logWarn('Chiến dịch Zalo chưa được Giám đốc duyệt -> không chạy', {
      code: camp.code,
      approvalStatus: approval?.status || 'missing',
    });
    await zaloRepo.updateCampaign(camp.id, { status: 'pending_approval' });
    return;
  }

  try {
    const approvedRec = await resolveStoredApprovalRecord(camp.approval_id);
    if (
      !approvedRec ||
      approvedRec.status !== 'approved' ||
      approvedRec.approval_id !== camp.approval_id ||
      !approvedRec.snapshot ||
      (approvedRec.entity_type && approvedRec.entity_type !== 'zalo_campaign') ||
      (approvedRec.entity_id && approvedRec.entity_id !== camp.id)
    ) {
      logWarn('Chiến dịch Zalo thiếu/lệch bản ghi phê duyệt thực thi -> tạm dừng chờ duyệt lại', {
        code: camp.code,
        approvalId: camp.approval_id,
      });
      await zaloRepo.updateCampaign(camp.id, { status: 'pending_approval' });
      return;
    }
    // D03-1: NEVER skip missing publish_options or missing mandatory schedule/condition keys!
    const currentSchedOpts = computeZaloCampaignScheduleOptions({
      taskType: camp.task_type,
      startTime: camp.start_time,
      endTime: camp.end_time,
      dailyLimit: camp.daily_limit,
      minDelaySec: camp.min_delay_sec,
      maxDelaySec: camp.max_delay_sec,
      distributionMode: camp.distribution_mode,
      approvedVersion: camp.approved_version,
    });
    const approvedOpts = approvedRec.snapshot.publish_options;
    const drifted =
      !approvedOpts ||
      Object.keys(currentSchedOpts).some(
        (k) => approvedOpts[k] === undefined || approvedOpts[k] !== currentSchedOpts[k],
      );
    if (drifted) {
      logWarn('Chiến dịch Zalo thiếu hoặc thay đổi lịch/điều kiện/phiên bản sau duyệt (APPROVAL_VERSION_MISMATCH) -> yêu cầu duyệt lại', {
        code: camp.code,
      });
      await zaloRepo.updateCampaign(camp.id, { status: 'pending_approval' });
      return;
    }
  } catch (err) {
    logWarn('Không xác minh được bản phê duyệt chiến dịch Zalo (fail-closed) -> tạm dừng', {
      code: camp.code,
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  // 2. Check completion
  const targets: ZaloCampaignTarget[] = Array.isArray(camp.targets) ? camp.targets : [];
  if (targets.length === 0 || camp.sent_count >= targets.length) {
    await zaloRepo.updateCampaign(camp.id, { status: 'completed', target_count: targets.length });
    broadcastRealtime('zalo_campaigns', 'UPDATE', camp.id);
    await finalizeZaloCampaignTask(camp.id, accounts);
    return;
  }

  const effectiveNow = opts?.nowMs ?? Date.now();
  // 3. Respect random anti-ban delay between sends
  const waitUntil = nextAllowedRunAt.get(camp.id) || 0;
  if (effectiveNow < waitUntil) return;

  // 4. Respect 07:00 - 21:00 UTC+7 window
  if (!isWithinVnSchedule(camp.start_time, camp.end_time, effectiveNow)) {
    return;
  }

  // 5. Pick next eligible online + enabled account (round-robin, skipping restricted/offline!)
  const pool =
    camp.account_ids.length > 0
      ? accounts.filter((a) => camp.account_ids.includes(a.id))
      : accounts;
  const nextTarget = targets[camp.sent_count];
  const effType = effectiveTaskType(camp.task_type, nextTarget);
  const eligible = pool.filter(
    (a) =>
      accountHasQuota(a, effType, camp.daily_limit) &&
      (accountCooldownUntil.get(a.id) || 0) <= effectiveNow
  );

  if (eligible.length === 0) {
    return;
  }

  const slotIndex = camp.sent_count;
  const target = targets[slotIndex];
  if (!target) return;
  const pinnedAcc = target.account_id ? eligible.find((a) => a.id === target.account_id) : undefined;
  if (target.account_id && !pinnedAcc) {
    // Tài khoản được chỉ định cho lượt này đang offline/hết hạn mức/cooldown -> tạm chờ
    return;
  }
  const chosenAcc = pinnedAcc || eligible[slotIndex % eligible.length];

  // 6. Giữ chỗ lượt gửi NGUYÊN TỬ trước khi gửi: nếu lượt này đã được xử lý (tick song song,
  //    backend khởi động lại giữa chừng...) thì bỏ qua -> không bao giờ gửi trùng 1 người 2 lần.
  const claimed = await zaloRepo.claimCampaignSlot(camp.id, slotIndex);
  if (!claimed) return;
  nextAllowedRunAt.set(camp.id, Date.now() + randomDelayMs(camp.min_delay_sec, camp.max_delay_sec));

  // 7. Người nhận trùng trong danh sách hoặc đã nhận thành công trước đó -> bỏ qua, không gửi lại.
  const normUid = (v?: string) => String(v || '').replace(/^(group_|friend_|peer_)/, '').trim();
  const normPhone = (v?: string) => String(v || '').replace(/[\s.-]/g, '').replace(/^(\+84|84)/, '0').trim();
  const keyOf = (t: ZaloCampaignTarget) => {
    if (t.is_self || t.uid === 'self') return 'self';
    if (t.group_link) return `l:${t.account_id || ''}:${t.group_link.trim().toLowerCase()}`;
    return normUid(t.uid || t.group_id)
      ? `u:${normUid(t.uid || t.group_id)}`
      : normPhone(t.phone)
        ? `p:${normPhone(t.phone)}`
        : '';
  };
  const tKey = keyOf(target);
  const duplicateInList = tKey !== '' && targets.slice(0, slotIndex).some((t) => keyOf(t) === tKey);
  const alreadySent =
    duplicateInList ||
    (await zaloRepo
      .hasSuccessfulCampaignLog(camp.id, normUid(target.uid || target.group_id) || null, normPhone(target.phone) || null)
      .catch(() => false));
  if (alreadySent) {
    await zaloRepo.recordCampaignSendResult(camp.id, {
      ok: null,
      today: getTodayVnDate(),
      totalTargets: targets.length,
    });
    broadcastRealtime('zalo_campaigns', 'UPDATE', camp.id);
    logInfo(`Chiến dịch Zalo ${camp.code}: bỏ qua người nhận trùng ở lượt ${slotIndex + 1}`, {
      target: target.name || target.uid || target.phone,
    });
    return;
  }

  // Choose content (use variant occasionally if provided)
  const rawTemplate =
    camp.variant_content && camp.sent_count % 2 === 1 ? camp.variant_content : camp.message_content;
  let finalMsg = personalizeZaloMessage(rawTemplate, target.name || chosenAcc.name, {
    organizationName: target.name || undefined,
  });

  let sendOk = false;
  let countQuota = true;
  let logStatus: 'success' | 'error' | 'already_friends' | 'pending' = 'error';
  let errorMsg = '';
  let resolvedUid = target.uid || target.group_id || '';
  let resolvedName = target.name || target.group_link || target.phone || resolvedUid || 'Đối tượng Zalo';
  let resolvedAvatar: string | null = null;
  let resolvedGender: number | null = null;

  const taskType = effectiveTaskType(camp.task_type, target);
  try {
    // Ưu tiên tra cứu hồ sơ Zalo THẬT (tên Zalo + giới tính) TRƯỚC khi cá nhân hóa tin nhắn
    if ((taskType === 'message' || taskType === 'friend') && !target.is_self && resolvedUid !== 'self') {
      if (resolvedUid) {
        const friendProf = await zaloRepo.findFriendProfileByUid(resolvedUid).catch(() => null);
        if (friendProf) {
          resolvedGender = friendProf.gender;
          if (friendProf.avatar) resolvedAvatar = friendProf.avatar;
          const profileName = friendProf.displayName || target.name || chosenAcc.name;
          if (friendProf.displayName) resolvedName = friendProf.displayName;
          finalMsg = personalizeZaloMessage(rawTemplate, profileName, {
            gender: resolvedGender,
            organizationName: target.name || undefined,
          });
        }
      } else if (target.phone) {
        const found = await zaloPersonalService.findUserByPhone(chosenAcc.id, target.phone);
        resolvedUid = found.uid;
        resolvedGender = found.gender;
        resolvedAvatar = found.avatar || null;
        const hasRealZaloName = Boolean(found.displayName && found.displayName !== found.phone);
        const profileName = hasRealZaloName ? found.displayName : target.name || found.displayName;
        if (hasRealZaloName) resolvedName = found.displayName;
        finalMsg = personalizeZaloMessage(rawTemplate, profileName, {
          gender: resolvedGender,
          organizationName: target.name || undefined,
        });
      }
    }

    if (taskType === 'join_group') {
      const link = target.group_link || '';
      if (!link) throw new Error('Thiếu liên kết nhóm Zalo (https://zalo.me/g/...).');
      const res = await zaloPersonalService.joinGroupByLink(chosenAcc.id, link, target.name);
      resolvedUid = res.group_id || link;
      resolvedName = res.group_name || resolvedName;
      resolvedAvatar = res.avatar || null;
      sendOk = res.ok;
      if (res.outcome === 'pending_approval') {
        logStatus = 'pending';
        errorMsg = res.note;
      } else if (res.outcome === 'already_member') {
        logStatus = 'success';
        countQuota = false; // Đã ở trong nhóm từ trước -> không tốn hạn mức ngày
        errorMsg = res.note;
      } else {
        logStatus = 'success';
        errorMsg = res.note;
      }
    } else if (taskType === 'friend') {
      const friendTargetId = resolvedUid || target.uid || target.phone || '';
      const campAuth = {
        subject: buildScheduledDelegationSubject({
          serviceId: 'zalo_campaign_scheduler',
          companyId: camp.company_id || config.defaultCompanyId,
          tool: 'zalo',
          delegationRecordId: camp.id,
          allowedSenderAccountIds: camp.account_ids?.length ? camp.account_ids : [chosenAcc.id],
          allowedTargetIds: friendTargetId ? [friendTargetId] : undefined,
          active: camp.status === 'running',
        }),
        // F01: Never infer approved solely from camp.status === 'running'; rely strictly on stored version-bound approval snapshot
        approvalStatus: 'none' as const,
        approvalId: camp.approval_id || null,
        entityType: 'zalo_campaign',
        entityId: camp.id,
      };
      const friendGreeting = splitZaloMessageParts(finalMsg, 5).join(' ') || finalMsg;
      const res = await zaloPersonalService.sendFriendRequest(chosenAcc.id, {
        phone: target.phone,
        userId: resolvedUid || target.uid,
        message: friendGreeting,
        displayName: resolvedName || target.name,
        policyContext: {
          entryPoint: 'scheduler',
          ...campAuth,
          executionControl: {
            businessRunKey: `zalo_camp:${camp.id}:slot:${slotIndex}:fr:${friendTargetId}`,
            workerId: 'zalo-campaign-scheduler',
            quota: {
              accountDailyLimit: chosenAcc.daily_friend_limit,
              campaignId: camp.id,
              campaignDailyLimit: camp.daily_limit,
              ...(camp.min_delay_sec > 0 ? { accountCooldownSec: camp.min_delay_sec } : {}),
            },
          },
        },
      });
      resolvedUid = res.uid || resolvedUid;
      resolvedName = res.displayName || resolvedName;
      if (res.alreadyFriends && resolvedUid) {
        // Đã là bạn (hoặc vừa thành bạn) -> lời mời không được gửi, nên phải nhắn lời chào
        // thành tin nhắn chat thật (hỗ trợ tách 2-3 tin ngắn). Chỉ ghi "thành công" khi Zalo xác nhận đã gửi tin.
        const { sentParts } = await sendCampaignContent(chosenAcc.id, resolvedUid, false, finalMsg, camp.attachments, {
          ...campAuth,
          slotIndex,
          accountDailyLimit: chosenAcc.daily_stranger_limit,
          campaignId: camp.id,
          campaignDailyLimit: camp.daily_limit,
          accountCooldownSec: camp.min_delay_sec > 0 ? camp.min_delay_sec : undefined,
          skipShortMessageDelay: opts?.skipShortMessageDelay,
          subject: buildScheduledDelegationSubject({
            serviceId: 'zalo_campaign_scheduler',
            companyId: camp.company_id || config.defaultCompanyId,
            tool: 'zalo',
            delegationRecordId: camp.id,
            allowedSenderAccountIds: camp.account_ids?.length ? camp.account_ids : [chosenAcc.id],
            allowedTargetIds: [resolvedUid],
            active: camp.status === 'running',
          }),
        });
        await recordOutgoingDirect(chosenAcc, resolvedUid, resolvedName, target, camp, sentParts);
        sendOk = true;
        logStatus = 'success';
        errorMsg =
          res.outcome === 'accepted'
            ? 'Đã thành bạn (người kia mời trước), đã gửi tin nhắn chat.'
            : 'Đã là bạn, đã gửi tin nhắn chat.';
      } else {
        sendOk = res.ok;
        logStatus = 'success';
        errorMsg = 'Đã gửi lời mời kết bạn. Lời chào nằm trong lời mời, người nhận thấy khi mở lời mời.';
      }
    } else if (taskType === 'post' || taskType === 'group') {
      const gid = target.group_id || target.uid;
      if (!gid) throw new Error('Thiếu mã nhóm Zalo (group_id).');
      await sendCampaignContent(chosenAcc.id, gid, true, finalMsg, camp.attachments, {
        subject: buildScheduledDelegationSubject({
          serviceId: 'zalo_campaign_scheduler',
          companyId: camp.company_id || config.defaultCompanyId,
          tool: 'zalo',
          delegationRecordId: camp.id,
          allowedSenderAccountIds: camp.account_ids?.length ? camp.account_ids : [chosenAcc.id],
          allowedTargetIds: [gid],
          active: camp.status === 'running',
        }),
        approvalStatus: 'none' as const,
        approvalId: camp.approval_id || null,
        entityType: 'zalo_campaign',
        entityId: camp.id,
        slotIndex,
        accountDailyLimit: chosenAcc.daily_group_post_limit,
        campaignId: camp.id,
        campaignDailyLimit: camp.daily_limit,
        accountCooldownSec: camp.min_delay_sec > 0 ? camp.min_delay_sec : undefined,
        skipShortMessageDelay: opts?.skipShortMessageDelay,
      });
      sendOk = true;
      logStatus = 'success';
      resolvedUid = gid;
    } else {
      // Direct message (friend / stranger / self-test)
      let threadId = resolvedUid || target.uid || '';
      if (target.is_self || threadId === 'self') {
        threadId = chosenAcc.zalo_id || '';
        resolvedName = target.name || `${chosenAcc.name} (Chính mình)`;
      }
      if (!threadId) throw new Error('Không tìm thấy UID người nhận Zalo.');
      const { sentParts } = await sendCampaignContent(chosenAcc.id, threadId, false, finalMsg, camp.attachments, {
        subject: buildScheduledDelegationSubject({
          serviceId: 'zalo_campaign_scheduler',
          companyId: camp.company_id || config.defaultCompanyId,
          tool: 'zalo',
          delegationRecordId: camp.id,
          allowedSenderAccountIds: camp.account_ids?.length ? camp.account_ids : [chosenAcc.id],
          allowedTargetIds: [threadId],
          active: camp.status === 'running',
        }),
        approvalStatus: 'none' as const,
        approvalId: camp.approval_id || null,
        entityType: 'zalo_campaign',
        entityId: camp.id,
        slotIndex,
        accountDailyLimit: chosenAcc.daily_stranger_limit,
        campaignId: camp.id,
        campaignDailyLimit: camp.daily_limit,
        accountCooldownSec: camp.min_delay_sec > 0 ? camp.min_delay_sec : undefined,
        skipShortMessageDelay: opts?.skipShortMessageDelay,
      });
      sendOk = true;
      logStatus = 'success';
      resolvedUid = threadId;

      await recordOutgoingDirect(chosenAcc, threadId, resolvedName, target, camp, sentParts);
    }
  } catch (err) {
    sendOk = false;
    logStatus = 'error';
    errorMsg = err instanceof Error ? err.message : String(err);
  }

  // Write campaign log
  await zaloRepo.addCampaignLog({
    campaign_id: camp.id,
    account_id: chosenAcc.id,
    sender_name: chosenAcc.name,
    sender_phone: chosenAcc.phone,
    recipient_phone: target.phone || null,
    recipient_zalo_id: resolvedUid || null,
    recipient_name: resolvedName,
    recipient_avatar:
      resolvedAvatar ||
      (resolvedUid
        ? (await zaloRepo.findAvatarsByUids([resolvedUid]).catch(() => new Map<string, string>())).get(resolvedUid) || null
        : null),
    status: logStatus,
    error_msg: errorMsg,
    has_replied: false,
    replied_at: null,
    message_content: taskType === 'join_group' ? target.group_link || finalMsg : finalMsg,
  });

  if (sendOk && countQuota) {
    await zaloRepo.incrementAccountDailyUsage(chosenAcc.id, taskType);
  }

  await zaloRepo.recordCampaignSendResult(camp.id, {
    ok: sendOk,
    today: getTodayVnDate(),
    totalTargets: targets.length,
  });
  const nextSent = slotIndex + 1;

  // Schedule randomized anti-ban cooldowns (đếm lại từ lúc gửi xong)
  nextAllowedRunAt.set(camp.id, Date.now() + randomDelayMs(camp.min_delay_sec, camp.max_delay_sec));
  accountCooldownUntil.set(chosenAcc.id, Date.now() + 15_000);

  broadcastRealtime('zalo_campaigns', 'UPDATE', camp.id);
  broadcastRealtime('zalo_accounts', 'UPDATE', chosenAcc.id);
  if (nextSent >= targets.length) {
    // Vừa gửi xong người nhận cuối cùng → chốt ngay phiếu nguồn, dự án & gửi báo cáo CEO tức thì!
    await finalizeZaloCampaignTask(camp.id, accounts);
  } else if (camp.source_task_id) {
    // Cập nhật realtime tiến độ dự án (vd 1/2 = 50%) ngay sau mỗi lượt gửi
    const srcTask = await repo.getTask(camp.source_task_id).catch(() => null);
    if (srcTask?.project_id) {
      broadcastRealtime('projects', 'UPDATE', srcTask.project_id);
    }
  }
  logInfo(`Chiến dịch Zalo ${camp.code}: đã xử lý ${nextSent}/${targets.length}`, {
    account: chosenAcc.name,
    status: logStatus,
    error: errorMsg || undefined,
  });
}

import { resolveEnvironmentPolicy } from '../sandbox/envPolicy.js';

export function isZaloDryRunMode(): boolean {
  if (!resolveEnvironmentPolicy().allowRealSideEffects) return true;
  return process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true' || process.env.NODE_ENV === 'test';
}

export async function triggerZaloSchedulerTick(opts?: {
  allowSimulatedTick?: boolean;
  nowMs?: number;
  skipShortMessageDelay?: boolean;
}): Promise<void> {
  if (!opts?.allowSimulatedTick && isZaloDryRunMode()) return;
  if (ticking) return;
  ticking = true;
  try {
    const emergencyRes = await readEmergencyStopState();
    if (emergencyRes.state !== 'inactive') return;
    const globalPaused = await zaloRepo.getGlobalPaused();
    if (globalPaused) return;

    const [runningCampaigns, accounts] = await Promise.all([
      zaloRepo.listCampaigns({ status: 'running' }),
      zaloRepo.listAccounts(),
    ]);
    if (runningCampaigns.length === 0) return;

    for (const camp of runningCampaigns) {
      await processCampaign(camp, accounts, {
        nowMs: opts?.nowMs,
        skipShortMessageDelay: opts?.skipShortMessageDelay,
      }).catch((err) => {
        logWarn(`Lỗi xử lý chiến dịch Zalo ${camp.code}`, { err: String(err) });
      });
    }
  } catch (err) {
    logWarn('ZaloScheduler tick lỗi', { err: String(err) });
  } finally {
    ticking = false;
  }
}

export function startZaloScheduler() {
  if (schedulerTimer) return;
  logInfo('Khởi động bộ điều phối chiến dịch Zalo (anti-ban, 07:00-21:00 UTC+7)');

  // Restore saved encrypted sessions on startup, then run scheduler every 10s
  setTimeout(() => {
    void zaloPersonalService.restoreAllActiveSessions().then(() => {
      void triggerZaloSchedulerTick();
    });
  }, 3000);

  schedulerTimer = setInterval(() => {
    void triggerZaloSchedulerTick();
  }, 10_000);
}
