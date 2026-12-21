import crypto from 'node:crypto';
import { repo } from '../db/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { generateEmailAutoReply } from './emailAiReply.js';
import { emailRepo, getTodayVnDate, normalizeEmailSubject } from './emailRepo.js';
import {
  buildTemplateVariables,
  ensureHtmlBody,
  injectTrackingIntoHtml,
  renderTemplateString,
  resolvePublicTrackingBase,
  sendAccountEmail,
  stripHtmlToText,
  syncAccountInboxReplies,
  type SyncedInboundItem,
} from './emailService.js';
import {
  computeEmailCampaignScheduleOptions,
  deterministicEmailTrackingToken,
} from '../policy/executionSnapshotBuilders.js';
import { resolveStoredApprovalRecord } from '../policy/approvalBinding.js';
import type { EmailAccount, EmailCampaign, EmailCampaignStep } from './types.js';
import { isEmergencyStopActive, readEmergencyStopState } from '../emergency/emergencyService.js';
import { buildScheduledDelegationSubject } from '../policy/policyEngine.js';
import { config } from '../config.js';

let timer: NodeJS.Timeout | null = null;
let ticking = false;
let lastImapSyncAt = 0;
const nextCampaignSendAt = new Map<string, number>();

export function resetEmailCampaignScheduleWait(campaignId: string): void {
  nextCampaignSendAt.delete(campaignId);
}

function isWithinSchedule(startTime: string, endTime: string, nowMs = Date.now()): boolean {
  const vnNow = new Date(nowMs + 7 * 3600 * 1000);
  const curMin = vnNow.getUTCHours() * 60 + vnNow.getUTCMinutes();
  const parseHM = (s: string, fallback: number) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec((s || '').trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : fallback;
  };
  const lo = Math.max(7 * 60, parseHM(startTime, 7 * 60));
  const hi = Math.min(21 * 60, parseHM(endTime, 21 * 60));
  return curMin >= lo && curMin <= hi;
}

function stepMatchesCondition(
  condition: EmailCampaignStep['condition'],
  flags: { has_opened: boolean; has_replied: boolean }
): boolean {
  if (condition === 'all') return true;
  if (condition === 'if_not_replied') return !flags.has_replied;
  if (condition === 'if_not_opened') return !flags.has_opened && !flags.has_replied;
  if (condition === 'if_opened_not_replied') return flags.has_opened && !flags.has_replied;
  return true;
}

function randomDelayMs(minSec: number, maxSec: number): number {
  const lo = Math.max(10, minSec || 30);
  const hi = Math.max(lo, maxSec || lo + 30);
  return (lo + Math.floor(Math.random() * (hi - lo + 1))) * 1000;
}

export async function handleAutoReplyForInbound(
  inbound: SyncedInboundItem,
  account: EmailAccount
): Promise<void> {
  if (await isEmergencyStopActive()) return;
  if (inbound.isBounce) {
    await emailRepo.updateThread(inbound.threadId, {
      ai_intent: 'Email lỗi / Không tồn tại (Bounce)',
      ai_reply_status: 'skipped_bounce',
    });
    return;
  }
  if (inbound.isAutoSystemMessage) {
    await emailRepo.updateThread(inbound.threadId, {
      ai_intent: 'Thư trả lời tự động hệ thống',
      ai_reply_status: 'skipped_auto',
    });
    return;
  }

  if (!account.auto_reply_enabled) return;

  const camp = inbound.campaignId ? await emailRepo.getCampaign(inbound.campaignId) : null;
  if (camp && !camp.auto_reply_enabled) {
    await emailRepo.updateThread(inbound.threadId, { ai_reply_status: 'manual_only' });
    return;
  }

  const thread = await emailRepo.getThread(inbound.threadId);
  if (!thread) return;
  const messages = await emailRepo.listThreadMessages(thread.id);

  // Avoid double auto-replying if the very latest message is already outbound/ai_auto
  const lastMsg = messages[messages.length - 1];
  if (!lastMsg || lastMsg.direction !== 'inbound') return;

  const aiRes = await generateEmailAutoReply({
    thread,
    messages,
    campaign: camp,
    accountDisplayName: account.display_name || 'SocGO AI',
  });

  if (!aiRes.shouldAutoReply || !aiRes.replyText) {
    await emailRepo.updateThread(thread.id, {
      ai_intent: aiRes.intent,
      ai_reply_status: 'skipped_declined',
    });
    if (aiRes.intent.toLowerCase().includes('hủy')) {
      await emailRepo.markContactUnsubscribedByEmail(inbound.fromEmail);
    }
    broadcastRealtime('email_inbox', 'UPDATE', thread.id);
    return;
  }

  const settings = await emailRepo.getEmailSettings();
  const baseUrl = resolvePublicTrackingBase(settings.email_tracking_base_url);
  const trackingToken = crypto.randomBytes(16).toString('hex');
  const replySubject = inbound.subject.toLowerCase().startsWith('re:')
    ? inbound.subject
    : `Re: ${normalizeEmailSubject(inbound.subject)}`;

  const finalHtml = injectTrackingIntoHtml({
    html: aiRes.replyHtml,
    signatureHtml: account.signature_html,
    trackingToken,
    trackingBaseUrl: baseUrl,
    trackOpens: true,
    trackClicks: true,
    includeUnsubscribe: false,
  });

  try {
    const sent = await sendAccountEmail({
      account,
      to: inbound.fromEmail,
      subject: replySubject,
      html: finalHtml,
      text: aiRes.replyText,
      inReplyTo: inbound.messageId,
      references: [inbound.messageId],
      policyContext: {
        entryPoint: 'auto_reply',
        action: 'email.auto_reply',
        subject:
          buildScheduledDelegationSubject({
            serviceId: 'email_auto_reply',
            companyId: account.company_id || config.defaultCompanyId,
            tool: 'email',
            delegationRecordId: thread.id,
            allowedSenderAccountIds: [account.id],
            allowedTargetIds: [inbound.fromEmail],
            active: true,
          }) ?? undefined,
        executionControl: {
          businessRunKey: `email_auto_reply:${thread.id}:msg:${inbound.messageId || inbound.fromEmail}`,
          workerId: 'email-auto-reply',
          quota: {
            accountDailyLimit:
              typeof account.daily_limit === 'number' && Number.isFinite(account.daily_limit)
                ? account.daily_limit
                : 0,
          },
        },
      },
    });

    await emailRepo.incrementAccountSent(account.id);

    await emailRepo.createCampaignLog({
      campaign_id: camp?.id || null,
      step_order: 0,
      account_id: account.id,
      sender_email: account.email,
      recipient_email: inbound.fromEmail,
      recipient_name: inbound.fromName,
      subject: replySubject,
      message_id: sent.messageId,
      tracking_token: trackingToken,
      status: 'sent',
      error_msg: '',
    });

    await emailRepo.addThreadMessage({
      thread_id: thread.id,
      direction: 'ai_auto',
      sender_email: account.email,
      sender_name: `${account.display_name} (AI Tự động)`,
      recipient_email: inbound.fromEmail,
      subject: replySubject,
      body_html: finalHtml,
      body_text: aiRes.replyText,
      message_id: sent.messageId,
      in_reply_to: inbound.messageId,
      tracking_token: trackingToken,
    });

    await emailRepo.updateThread(thread.id, {
      last_message_id: sent.messageId,
      last_snippet: aiRes.replyText.slice(0, 140),
      last_message_at: new Date().toISOString(),
      ai_intent: aiRes.intent,
      ai_auto_replied: true,
      ai_reply_status: 'sent',
      unread_count: 0,
    });

    broadcastRealtime('email_inbox', 'INSERT', thread.id);
    logInfo(`AI tự động trả lời email ${inbound.fromEmail} từ ${account.email}`, {
      intent: aiRes.intent,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await emailRepo.updateThread(thread.id, {
      ai_intent: aiRes.intent,
      ai_reply_status: `error: ${errMsg.slice(0, 120)}`,
    });
    logWarn(`AI auto-reply email thất bại tới ${inbound.fromEmail}`, { error: errMsg });
  }
}

async function processRunningCampaign(
  camp: EmailCampaign,
  accounts: EmailAccount[],
  trackingBaseUrl: string,
  unsubscribedSet: Set<string>,
  nowMs = Date.now(),
): Promise<void> {
  // 1. Strict CEO approval + schedule/conditions/version binding check (C03)
  if (!camp.approval_id) {
    await emailRepo.updateCampaign(camp.id, { status: 'pending_approval' });
    return;
  }
  const approval = await repo.getApproval(camp.approval_id);
  if (!approval || approval.status !== 'approved') {
    await emailRepo.updateCampaign(camp.id, { status: 'pending_approval' });
    return;
  }

  const steps = [...(camp.steps || [])].sort((a, b) => a.step_order - b.step_order);
  try {
    const approvedRec = await resolveStoredApprovalRecord(camp.approval_id);
    if (
      !approvedRec ||
      approvedRec.status !== 'approved' ||
      approvedRec.approval_id !== camp.approval_id ||
      !approvedRec.snapshot ||
      (approvedRec.entity_type && approvedRec.entity_type !== 'email_campaign') ||
      (approvedRec.entity_id && approvedRec.entity_id !== camp.id)
    ) {
      logWarn('Chiến dịch Email thiếu/lệch bản ghi phê duyệt thực thi -> tạm dừng chờ duyệt lại', {
        code: camp.code,
        approvalId: camp.approval_id,
      });
      await emailRepo.updateCampaign(camp.id, { status: 'pending_approval' });
      return;
    }
    // D03-1: NEVER skip missing publish_options or missing mandatory schedule/condition keys!
    const currentSchedOpts = computeEmailCampaignScheduleOptions({
      startTime: camp.start_time,
      endTime: camp.end_time,
      dailyLimit: camp.daily_limit,
      trackOpens: camp.track_opens,
      trackClicks: camp.track_clicks,
      stopOnReply: camp.stop_on_reply,
      steps,
    });
    const approvedOpts = approvedRec.snapshot.publish_options;
    const drifted =
      !approvedOpts ||
      Object.keys(currentSchedOpts).some(
        (k) => approvedOpts[k] === undefined || approvedOpts[k] !== currentSchedOpts[k],
      );
    if (drifted) {
      logWarn('Chiến dịch Email thiếu hoặc thay đổi lịch/điều kiện bắt buộc sau khi duyệt (APPROVAL_VERSION_MISMATCH) -> yêu cầu duyệt lại', {
        code: camp.code,
      });
      await emailRepo.updateCampaign(camp.id, { status: 'pending_approval' });
      return;
    }
  } catch (err) {
    logWarn('Không xác minh được bản phê duyệt chiến dịch Email (fail-closed) -> tạm dừng', {
      code: camp.code,
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  // 2. Respect schedule & delay between emails
  if (!isWithinSchedule(camp.start_time, camp.end_time, nowMs)) return;
  if (nowMs < (nextCampaignSendAt.get(camp.id) || 0)) return;

  if (steps.length === 0) {
    await emailRepo.updateCampaign(camp.id, { status: 'completed' });
    return;
  }

  const enrollments = await emailRepo.listEnrollments(camp.id);
  const activeEnrollments = enrollments.filter((e) => e.status === 'active');

  if (activeEnrollments.length === 0) {
    if (enrollments.length > 0 && camp.status === 'running') {
      await emailRepo.updateCampaign(camp.id, { status: 'completed' });
      broadcastRealtime('email_campaigns', 'UPDATE', camp.id);

      // Chốt phiếu công việc nguồn ([SG-xxx]) & gửi báo cáo kết quả thực tế vào chat AI CEO
      const codeMatch = /^\[(SG-\d+)\]/i.exec(camp.title || '');
      if (codeMatch) {
        try {
          const allTasks = await repo.listTasks();
          const task = allTasks.find((t) => t.code.toUpperCase() === codeMatch[1].toUpperCase());
          if (task && task.status !== 'COMPLETED') {
            const total = enrollments.length;
            const sent = camp.sent_count || 0;
            const opened = enrollments.filter((e) => e.has_opened).length;
            const replied = enrollments.filter((e) => e.has_replied).length;
            const errCount = Math.max(0, total - sent);
            const report = [
              `Báo cáo hoàn thành chiến dịch Email **${camp.code}** — ${camp.title}:`,
              `- Tiến độ gửi: **${sent}/${total}** người nhận (100%)`,
              `- Đã mở email: **${opened}** người`,
              `- Đã phản hồi: **${replied}** người`,
              `- Lỗi / không gửi được: **${errCount}** người`,
            ].join('\n');

            await repo.updateTask(task.id, { status: 'COMPLETED', output_text: report });
            await repo.addTaskLog({
              task_id: task.id,
              actor: 'Email Scheduler',
              action: 'CAMPAIGN_COMPLETED',
              note: `Hoàn tất ${camp.code}: gửi ${sent}/${total}, mở ${opened}, phản hồi ${replied} → COMPLETED.`,
            });
            broadcastRealtime('tasks', 'UPDATE', task.id);

            if (task.project_id) {
              const pTasks = await repo.listTasks({ projectId: task.project_id });
              const allDone = pTasks.length > 0 && pTasks.every((t) => t.id === task.id || t.status === 'COMPLETED');
              if (allDone) {
                await repo.updateProject(task.project_id, { status: 'done' }).catch(() => {});
                broadcastRealtime('projects', 'UPDATE', task.project_id);
              }
              const ceoMsg = await repo.createCeoMessage({
                project_id: task.project_id,
                sender: 'ceo',
                content: report,
                status: 'done',
              });
              broadcastRealtime('ceo_messages', 'INSERT', ceoMsg.id);
            }
          }
        } catch (err) {
          logWarn('Không chốt được phiếu nguồn khi hoàn tất chiến dịch Email', {
            campaignId: camp.id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
    return;
  }

  // Find due enrollments whose next_send_at <= nowMs
  const due = activeEnrollments.filter((e) => new Date(e.next_send_at).getTime() <= nowMs);
  if (due.length === 0) return;

  // Find eligible accounts
  const pool =
    camp.account_ids.length > 0
      ? accounts.filter((a) => camp.account_ids.includes(a.id))
      : accounts;
  const eligibleAccs = pool.filter(
    (a) =>
      a.status === 'active' &&
      a.enabled &&
      Boolean(a.encrypted_credentials) &&
      a.sent_today < Math.min(a.daily_limit, camp.daily_limit)
  );
  if (eligibleAccs.length === 0) return;

  const chosenAcc = eligibleAccs[camp.sent_count % eligibleAccs.length];

  // Process first eligible enrollment in this tick (staggered anti-spam!)
  for (const enr of due) {
    if (unsubscribedSet.has(enr.contact_email.toLowerCase())) {
      await emailRepo.updateEnrollment(enr.id, { status: 'unsubscribed' });
      continue;
    }

    const nextStepOrder = enr.current_step + 1;
    const step = steps.find((s) => s.step_order === nextStepOrder);
    if (!step) {
      await emailRepo.updateEnrollment(enr.id, { status: 'completed' });
      continue;
    }

    // Check branch condition for follow-up steps
    if (
      !stepMatchesCondition(step.condition, {
        has_opened: enr.has_opened,
        has_replied: enr.has_replied,
      })
    ) {
      if (enr.has_replied && camp.stop_on_reply) {
        await emailRepo.updateEnrollment(enr.id, { status: 'replied' });
      } else {
        const followingStep = steps.find((s) => s.step_order === nextStepOrder + 1);
        if (!followingStep) {
          await emailRepo.updateEnrollment(enr.id, {
            current_step: nextStepOrder,
            status: 'completed',
          });
        } else {
          const nextAt = new Date(
            Date.now() +
              ((followingStep.delay_days || 0) * 86400 + (followingStep.delay_hours || 0) * 3600) *
                1000
          ).toISOString();
          await emailRepo.updateEnrollment(enr.id, {
            current_step: nextStepOrder,
            next_send_at: nextAt,
          });
        }
      }
      continue;
    }

    // Render personalized email
    const vars = buildTemplateVariables({
      email: enr.contact_email,
      name: enr.contact_name,
      customVars: enr.custom_vars,
    });

    const rawSubj =
      step.variant_subject && camp.sent_count % 2 === 1 ? step.variant_subject : step.subject;
    const finalSubject = renderTemplateString(rawSubj, vars) || 'Thông tin từ SocGO';
    const renderedBodyHtml = ensureHtmlBody(renderTemplateString(step.body_html, vars));
    const plainText = stripHtmlToText(renderedBodyHtml);
    // R01: Deterministic per-(campaign, step, recipient) tracking token matching buildEmailCampaignApprovalSnapshot!
    const trackingToken = deterministicEmailTrackingToken(camp.id, step.step_order, enr.contact_email);

    const finalHtml = injectTrackingIntoHtml({
      html: renderedBodyHtml,
      signatureHtml: chosenAcc.signature_html,
      trackingToken,
      trackingBaseUrl,
      trackOpens: camp.track_opens,
      trackClicks: camp.track_clicks,
      includeUnsubscribe: true,
    });

    try {
      const sent = await sendAccountEmail({
        account: chosenAcc,
        to: enr.contact_email,
        subject: finalSubject,
        text: plainText,
        html: finalHtml,
        policyContext: {
          entryPoint: 'scheduler',
          action: 'email.campaign_send',
          entityType: 'email_campaign',
          entityId: camp.id,
          subject:
            buildScheduledDelegationSubject({
              serviceId: 'email_campaign_scheduler',
              companyId: camp.company_id || config.defaultCompanyId,
              tool: 'email',
              delegationRecordId: camp.id,
              allowedSenderAccountIds: camp.account_ids?.length ? camp.account_ids : [chosenAcc.id],
              allowedTargetIds: [enr.contact_email],
              active: camp.status === 'running',
            }) ?? undefined,
          // F01/R01: Never infer approved solely from camp.status === 'running'; rely strictly on stored version-bound approval snapshot
          approvalStatus: 'none',
          approvalId: camp.approval_id || null,
          executionControl: {
            businessRunKey: `email_camp:${camp.id}:step:${step.step_order}:to:${enr.contact_email.toLowerCase()}`,
            workerId: 'email-campaign-scheduler',
            quota: {
              accountDailyLimit: chosenAcc.daily_limit,
              campaignId: camp.id,
              campaignDailyLimit: camp.daily_limit,
              ...(camp.min_delay_sec > 0 ? { accountCooldownSec: camp.min_delay_sec } : {}),
            },
          },
        },
      });

      await emailRepo.incrementAccountSent(chosenAcc.id);

      await emailRepo.createCampaignLog({
        campaign_id: camp.id,
        step_order: step.step_order,
        account_id: chosenAcc.id,
        sender_email: chosenAcc.email,
        recipient_email: enr.contact_email,
        recipient_name: enr.contact_name,
        subject: finalSubject,
        message_id: sent.messageId,
        tracking_token: trackingToken,
        status: 'sent',
        error_msg: '',
      });

      // Upsert into Unified Email Inbox thread
      const thr = await emailRepo.upsertThread({
        account_id: chosenAcc.id,
        campaign_id: camp.id,
        contact_email: enr.contact_email,
        contact_name: enr.contact_name,
        subject: finalSubject,
        last_message_id: sent.messageId,
        last_snippet: `Bước ${step.step_order}: ${finalSubject}`,
        last_message_at: new Date().toISOString(),
        unread_delta: 0,
      });

      await emailRepo.addThreadMessage({
        thread_id: thr.id,
        direction: 'outbound',
        sender_email: chosenAcc.email,
        sender_name: chosenAcc.display_name,
        recipient_email: enr.contact_email,
        subject: finalSubject,
        body_html: finalHtml,
        body_text: renderedBodyHtml.replace(/<[^>]+>/g, ' ').trim(),
        message_id: sent.messageId,
        tracking_token: trackingToken,
      });

      // Schedule next step or mark completed
      const followingStep = steps.find((s) => s.step_order === step.step_order + 1);
      if (followingStep) {
        const delayMs =
          ((followingStep.delay_days || 0) * 86400 + (followingStep.delay_hours || 0) * 3600) *
          1000;
        await emailRepo.updateEnrollment(enr.id, {
          current_step: step.step_order,
          last_sent_at: new Date().toISOString(),
          next_send_at: new Date(Date.now() + Math.max(60_000, delayMs)).toISOString(),
        });
      } else {
        await emailRepo.updateEnrollment(enr.id, {
          current_step: step.step_order,
          last_sent_at: new Date().toISOString(),
          status: 'completed',
        });
      }

      const today = getTodayVnDate();
      const baseToday = camp.last_run_date === today ? camp.sent_today : 0;
      await emailRepo.updateCampaign(camp.id, {
        sent_count: camp.sent_count + 1,
        sent_today: baseToday + 1,
        last_run_at: new Date().toISOString(),
        last_run_date: today,
      });

      nextCampaignSendAt.set(camp.id, Date.now() + randomDelayMs(camp.min_delay_sec, camp.max_delay_sec));
      broadcastRealtime('email_campaigns', 'UPDATE', camp.id);
      broadcastRealtime('email_inbox', 'INSERT', thr.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logWarn(`Gửi email chiến dịch ${camp.code} thất bại tới ${enr.contact_email}`, { error: msg });
      await emailRepo.createCampaignLog({
        campaign_id: camp.id,
        step_order: step.step_order,
        account_id: chosenAcc.id,
        sender_email: chosenAcc.email,
        recipient_email: enr.contact_email,
        recipient_name: enr.contact_name,
        subject: finalSubject,
        message_id: null,
        tracking_token: null,
        status: 'failed',
        error_msg: msg.slice(0, 280),
      });

      if (msg.toLowerCase().includes('auth') || msg.toLowerCase().includes('invalid login')) {
        await emailRepo.updateAccount(chosenAcc.id, {
          status: 'error',
          last_error: msg.slice(0, 250),
        });
      }
      nextCampaignSendAt.set(camp.id, Date.now() + 60_000);
    }

    // Send 1 email per tick per campaign for natural spacing
    break;
  }
}

import { resolveEnvironmentPolicy } from '../sandbox/envPolicy.js';

export function isEmailDryRunMode(): boolean {
  if (!resolveEnvironmentPolicy().allowRealSideEffects) return true;
  return process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true' || process.env.NODE_ENV === 'test';
}

export async function triggerEmailSchedulerTick(opts?: {
  allowSimulatedTick?: boolean;
  nowMs?: number;
  skipImapSync?: boolean;
}): Promise<void> {
  if (!opts?.allowSimulatedTick && isEmailDryRunMode()) return;
  if (ticking) return;
  ticking = true;
  try {
    const emergencyRes = await readEmergencyStopState();
    if (emergencyRes.state !== 'inactive') return;
    const settings = await emailRepo.getEmailSettings();
    if (settings.email_global_paused) return;

    const [accounts, campaigns, contacts] = await Promise.all([
      emailRepo.listAccounts(),
      emailRepo.listCampaigns(),
      emailRepo.listContacts(),
    ]);

    const trackingBaseUrl = resolvePublicTrackingBase(settings.email_tracking_base_url);
    const unsubscribedSet = new Set(
      contacts.filter((c) => c.is_unsubscribed).map((c) => c.email.toLowerCase())
    );

    const effectiveNow = opts?.nowMs ?? Date.now();

    // 1. Sync IMAP replies every 45s & trigger 100% Auto-Reply
    if (!opts?.skipImapSync && Date.now() - lastImapSyncAt >= 45_000) {
      lastImapSyncAt = Date.now();
      for (const acc of accounts) {
        if (acc.status === 'active' && acc.enabled && acc.encrypted_credentials) {
          const syncRes = await syncAccountInboxReplies(acc);
          for (const inbound of syncRes.newInbound) {
            await handleAutoReplyForInbound(inbound, acc);
          }
        }
      }
    }

    // 2. Process running drip campaigns
    const running = campaigns.filter((c) => c.status === 'running');
    for (const camp of running) {
      await processRunningCampaign(camp, accounts, trackingBaseUrl, unsubscribedSet, effectiveNow);
    }
  } catch (err) {
    logWarn('Lỗi vòng lặp Email Scheduler', {
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    ticking = false;
  }
}

export function startEmailScheduler(): void {
  if (timer) return;
  logInfo('Khởi động bộ điều phối Kênh Email đa tài khoản (SMTP + IMAP Sync + AI Auto-Reply)');
  timer = setInterval(() => {
    void triggerEmailSchedulerTick();
  }, 15_000);
  setTimeout(() => void triggerEmailSchedulerTick(), 4000);
}
