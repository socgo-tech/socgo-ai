import fs from 'node:fs';
import { Zalo, LoginQRCallbackEventType, ThreadType } from 'zca-js';
import { logInfo, logWarn } from '../utils/logger.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { decryptSessionData, encryptSessionData } from './crypto.js';
import { buildAiCskhDraftReply, personalizeZaloMessage } from './personalize.js';
import { zaloRepo } from './zaloRepo.js';
import { config } from '../config.js';
import { readEmergencyStopState, type EmergencyStopState } from '../emergency/emergencyService.js';
import {
  evaluateExecutionPolicy,
  type PolicyEntryPoint,
  type ServerVerifiedSubject,
} from '../policy/policyEngine.js';
import {
  buildExecutionSnapshot,
  computeExecutionSnapshotDigest,
  detectInternalInstructionsInSnapshot,
  isUuidString,
  resolveStoredApprovalRecord,
  verifyExecutionApprovalBinding,
  verifyLocalFilesMatchSnapshot,
  type ApprovalExecutionSnapshot,
  type StoredApprovalRecord,
} from '../policy/approvalBinding.js';
import {
  mergeStrictQuotaRules,
  recheckLiveQuotaLimits,
  runControlledExternalExecution,
  type ExecutionIdempotencyRecord,
  type ExecutionMode,
  type ExecutionQuotaRules,
  type ExecutionSlotLeaseBinding,
} from '../execution/idempotencyEngine.js';
import { AppError } from '../utils/errors.js';
import { decideSideEffect } from '../sandbox/executionGuard.js';
import type { EnvironmentPolicy } from '../sandbox/envPolicy.js';

interface PendingQrState {
  status: 'QR_WAITING' | 'SCANNED' | 'ACTIVE' | 'EXPIRED';
  qrImage: string | null;
  expiresAt: Date;
  recognizedName: string | null;
  avatarUrl: string | null;
}

// Lightweight PNG/JPEG/WebP/GIF image metadata getter (no native sharp binary required)
async function imageMetadataGetter(filePath: string) {
  try {
    const stat = fs.statSync(filePath);
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(Math.min(stat.size || 64, 65536));
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);

    let width = 800;
    let height = 800;

    // PNG: signature 89 50 4E 47, IHDR width/height at offset 16..24
    if (bytesRead >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      width = buf.readUInt32BE(16) || width;
      height = buf.readUInt32BE(20) || height;
    } else if (bytesRead >= 10 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
      // GIF
      width = buf.readUInt16LE(6) || width;
      height = buf.readUInt16LE(8) || height;
    } else if (bytesRead >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      // JPEG: scan SOF0/SOF2 markers
      let i = 2;
      while (i + 9 < bytesRead) {
        if (buf[i] !== 0xff) {
          i++;
          continue;
        }
        const marker = buf[i + 1];
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          height = buf.readUInt16BE(i + 5) || height;
          width = buf.readUInt16BE(i + 7) || width;
          break;
        }
        if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        const segLen = buf.readUInt16BE(i + 2);
        if (segLen < 2) break;
        i += 2 + segLen;
      }
    }

    return { height, width, size: stat.size || 1024 };
  } catch {
    return { height: 800, width: 800, size: 1024 };
  }
}

interface ParsedZaloIncoming {
  messageType: 'text' | 'image' | 'video' | 'file' | 'voice' | 'sticker' | 'link';
  content: string;
  attachmentUrl: string | null;
  attachmentName: string | null;
}

function isVideoUrl(u?: string | null): boolean {
  if (!u || typeof u !== 'string') return false;
  const l = u.trim().toLowerCase();
  return (
    l.includes('video-stal-') ||
    l.includes('video.') ||
    l.includes('.dlmd.me/gr/') ||
    l.includes('zadn.vn/video') ||
    l.includes('/video/') ||
    /\.(mp4|mov|webm|m4v|avi|mkv|3gp)(\?.*)?$/i.test(l)
  );
}

function isDocumentUrl(u?: string | null, name?: string | null): boolean {
  const l = String(u || '').trim().toLowerCase();
  const n = String(name || '').trim().toLowerCase();
  return (
    l.includes('dlfl.vn') ||
    /\.(docx?|xlsx?|csv|pdf|pptx?|zip|rar|7z|tar|gz|txt|json|xml|log|sql|apk|exe|dmg)(\?.*)?$/i.test(l) ||
    /\.(docx?|xlsx?|csv|pdf|pptx?|zip|rar|7z|tar|gz|txt|json|xml|log|sql|apk|exe|dmg)$/i.test(n)
  );
}

function isAudioUrl(u?: string | null): boolean {
  if (!u || typeof u !== 'string') return false;
  return /\.(m4a|mp3|aac|ogg|wav|opus)(\?.*)?$/i.test(u.trim().toLowerCase()) || u.includes('voice');
}

function isImageUrl(u?: string | null): boolean {
  if (!u || typeof u !== 'string') return false;
  const l = u.trim().toLowerCase();
  if (!/^https?:\/\//i.test(l)) return false;
  if (l.includes('zaloapp.com/v4') || l === 'www.zaloapp.com') return false;
  return (
    /\.(jpe?g|png|gif|webp|bmp|heic)(\?.*)?$/i.test(l) ||
    l.includes('f-zalo') ||
    l.includes('zdn.vn') ||
    l.includes('zadn.vn') ||
    l.includes('photo')
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseZaloIncomingContent(m: any): ParsedZaloIncoming {
  const data = m?.data || {};
  const msgTypeRaw = String(data.msgType || m?.msgType || '').toLowerCase();
  const rawContent = data.content;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let obj: any = null;
  if (rawContent && typeof rawContent === 'object') {
    obj = rawContent;
  } else if (typeof rawContent === 'string' && rawContent.trim().startsWith('{')) {
    try {
      obj = JSON.parse(rawContent);
    } catch {
      obj = null;
    }
  }

  // Parse nested params JSON (Zalo stores fileName / fileSize / hd in params string!)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let paramsObj: any = null;
  const rawParams = obj?.params || data.params;
  if (typeof rawParams === 'string' && rawParams.trim().startsWith('{')) {
    try {
      paramsObj = JSON.parse(rawParams);
    } catch {
      paramsObj = null;
    }
  } else if (rawParams && typeof rawParams === 'object') {
    paramsObj = rawParams;
  }

  // 1. Sticker
  if (
    msgTypeRaw.includes('sticker') ||
    (obj && ((obj.catId && obj.id) || obj.stickerId || obj.sticker_id))
  ) {
    const stickerUrl = obj?.url || obj?.stickerUrl || obj?.thumb || null;
    return {
      messageType: 'sticker',
      content: '[Nhãn dán]',
      attachmentUrl: typeof stickerUrl === 'string' && /^https?:\/\//i.test(stickerUrl) ? stickerUrl : null,
      attachmentName: null,
    };
  }

  // 2. Voice / Audio
  const primaryHref = String(
    obj?.href || obj?.url || obj?.normalUrl || paramsObj?.href || paramsObj?.url || ''
  ).trim();
  if (msgTypeRaw.includes('voice') || msgTypeRaw.includes('audio') || isAudioUrl(primaryHref)) {
    return {
      messageType: 'voice',
      content: '[Tin nhắn thoại]',
      attachmentUrl: /^https?:\/\//i.test(primaryHref) ? primaryHref : null,
      attachmentName: obj?.title || 'Tin nhắn thoại',
    };
  }

  // 3. Video
  if (msgTypeRaw.includes('video') || isVideoUrl(primaryHref)) {
    const caption = String(obj?.title || obj?.description || obj?.caption || '').trim();
    return {
      messageType: 'video',
      content: caption && !caption.startsWith('http') ? caption : '[Video]',
      attachmentUrl: /^https?:\/\//i.test(primaryHref) ? primaryHref : obj?.thumb || null,
      attachmentName: caption || 'Video Zalo',
    };
  }

  // 4. Document / File
  const fileNameCandidate = String(
    obj?.fileName || obj?.filename || paramsObj?.fileName || obj?.title || obj?.name || ''
  ).trim();
  if (
    msgTypeRaw.includes('file') ||
    obj?.type === 'file' ||
    isDocumentUrl(primaryHref, fileNameCandidate)
  ) {
    return {
      messageType: 'file',
      content: fileNameCandidate || '[Tệp đính kèm]',
      attachmentUrl: /^https?:\/\//i.test(primaryHref) ? primaryHref : null,
      attachmentName: fileNameCandidate || 'Tệp đính kèm',
    };
  }

  // 5. Image / Photo / Album
  const collectedImgs: string[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pickImg = (o: any): string | null => {
    if (!o || typeof o !== 'object') return null;
    const cand =
      o.hd ||
      o.normalUrl ||
      o.url ||
      (typeof o.href === 'string' && !o.href.includes('t-f') ? o.href : null) ||
      o.thumbUrl ||
      o.thumb ||
      o.href;
    if (typeof cand === 'string' && /^https?:\/\//i.test(cand) && !cand.includes('zaloapp.com/v4')) {
      return cand.trim();
    }
    return null;
  };

  if (Array.isArray(obj?.photos)) {
    for (const p of obj.photos) {
      const img = pickImg(p);
      if (img) collectedImgs.push(img);
    }
  }
  if (Array.isArray(data.attachments)) {
    for (const att of data.attachments) {
      const img = pickImg(att);
      if (img) collectedImgs.push(img);
    }
  }
  if (msgTypeRaw.includes('photo') || msgTypeRaw.includes('image') || (obj && isImageUrl(pickImg(obj)))) {
    const img = pickImg(obj) || pickImg(paramsObj);
    if (img) collectedImgs.push(img);
  }

  const uniqueImgs = Array.from(new Set(collectedImgs));
  if (uniqueImgs.length > 0 && !msgTypeRaw.includes('recommended')) {
    const caption = String(obj?.title || obj?.description || obj?.desc || obj?.caption || '').trim();
    const cleanCaption = caption && !caption.startsWith('http') ? caption : '';
    return {
      messageType: 'image',
      content: cleanCaption || '[Hình ảnh]',
      attachmentUrl: uniqueImgs.length === 1 ? uniqueImgs[0] : JSON.stringify(uniqueImgs),
      attachmentName: cleanCaption || null,
    };
  }

  // 6. Link / Shared Card
  if (obj && primaryHref && /^https?:\/\//i.test(primaryHref)) {
    const title = String(obj.title || obj.caption || '').trim();
    const desc = String(obj.description || obj.desc || '').trim();
    const textBody = [title, desc].filter(Boolean).join(' — ') || primaryHref;
    return {
      messageType: 'link',
      content: textBody,
      attachmentUrl: primaryHref,
      attachmentName: title || primaryHref,
    };
  }

  // 7. Plain text or generic fallback
  if (typeof rawContent === 'string' && rawContent.trim()) {
    return {
      messageType: 'text',
      content: rawContent,
      attachmentUrl: null,
      attachmentName: null,
    };
  }

  const fallbackText =
    obj && (obj.title || obj.description || obj.desc || obj.text || obj.msg)
      ? String(obj.title || obj.description || obj.desc || obj.text || obj.msg)
      : '[Đính kèm]';
  return {
    messageType: 'text',
    content: fallbackText,
    attachmentUrl: /^https?:\/\//i.test(primaryHref) ? primaryHref : null,
    attachmentName: null,
  };
}

function isRestrictionError(err: unknown): boolean {
  const e = err as { code?: number; message?: string };
  const code = Number(e?.code || 0);
  const msg = String(e?.message || '').toLowerCase();
  return (
    code === 214 ||
    code === 218 ||
    code === 230 ||
    msg.includes('giới hạn') ||
    msg.includes('hạn chế') ||
    msg.includes('spam') ||
    msg.includes('blocked') ||
    msg.includes('locked') ||
    msg.includes('limit')
  );
}

export interface GroupMembersMeta {
  total_member: number;
  from_info: number;
  from_link: number;
  from_chat: number;
  from_history: number;
  lock_view_member: boolean;
  link_enabled: boolean;
}

class ZaloPersonalService {
  private videoUploadCache = new Map<string, { videoUrl: string; thumbnailUrl: string }>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private activeSessions = new Map<string, any>();
  private pendingQRs = new Map<string, PendingQrState>();
  private listeningAccounts = new Set<string>();
  private userProfileCache = new Map<string, { displayName?: string; avatar?: string | null; fetchedAt: number }>();
  private allGroupMembersCache = new Map<
    string,
    { members: { uid: string; name: string; avatar: string | null; is_admin: boolean }[]; meta: GroupMembersMeta; fetchedAt: number }
  >();
  private groupMembersCache = new Map<
    string,
    { members: { uid: string; name: string; avatar: string | null }[]; fetchedAt: number }
  >();

  private extractProfilesMap(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    res: any
  ): Map<string, { displayName?: string; avatar?: string | null }> {
    const out = new Map<string, { displayName?: string; avatar?: string | null }>();
    const rawMaps = [res?.changed_profiles, res?.unchanged_profiles, res?.data];
    for (const m of rawMaps) {
      if (!m || typeof m !== 'object') continue;
      for (const [key, val] of Object.entries(m)) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const prof = val as any;
        if (!prof || typeof prof !== 'object') continue;
        const displayName = prof.displayName || prof.zaloName || prof.dName || undefined;
        const avatar = prof.avatar || prof.bgavatar || prof.avatar_120 || prof.avatar_25 || null;
        if (!displayName && !avatar) continue;
        const entry = { displayName, avatar };
        const cleanKey = String(key).split('_')[0];
        out.set(String(key), entry);
        if (cleanKey) out.set(cleanKey, entry);
        if (prof.userId) out.set(String(prof.userId), entry);
      }
    }
    return out;
  }

  async resolveUserProfile(
    accountId: string,
    uid: string
  ): Promise<{ displayName?: string; avatar?: string | null }> {
    const cleanUid = String(uid || '').replace(/^(friend_|peer_)/, '').split('_')[0].trim();
    if (!cleanUid || cleanUid === '0') return {};

    const cached = this.userProfileCache.get(cleanUid);
    if (cached && Date.now() - cached.fetchedAt < 30 * 60 * 1000) {
      return { displayName: cached.displayName, avatar: cached.avatar };
    }

    const api = this.getSession(accountId);
    if (!api || typeof api.getUserInfo !== 'function') return {};

    try {
      const uRes = await Promise.race([
        api.getUserInfo(cleanUid),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3500)),
      ]);
      const extracted = this.extractProfilesMap(uRes);
      const found = extracted.get(cleanUid) || extracted.get(`${cleanUid}_0`);
      if (found) {
        this.userProfileCache.set(cleanUid, {
          displayName: found.displayName,
          avatar: found.avatar,
          fetchedAt: Date.now(),
        });
        return found;
      }
      return {};
    } catch {
      return {};
    }
  }

  async resolveMultipleUserProfiles(
    accountId: string,
    uids: string[]
  ): Promise<Map<string, { displayName?: string; avatar?: string | null }>> {
    const result = new Map<string, { displayName?: string; avatar?: string | null }>();
    const unique = Array.from(
      new Set(
        uids
          .map((u) => String(u || '').replace(/^(friend_|peer_)/, '').split('_')[0].trim())
          .filter((u) => u && u !== '0' && /^\d+$/.test(u))
      )
    );
    const toFetch: string[] = [];

    for (const uid of unique) {
      const cached = this.userProfileCache.get(uid);
      if (cached && Date.now() - cached.fetchedAt < 30 * 60 * 1000) {
        result.set(uid, { displayName: cached.displayName, avatar: cached.avatar });
      } else {
        toFetch.push(uid);
      }
    }

    if (toFetch.length === 0) return result;
    const api = this.getSession(accountId);
    if (!api || typeof api.getUserInfo !== 'function') return result;

    // Fetch in small batches (with per-UID fallback) and short timeout so Inbox stays snappy
    const batch = toFetch.slice(0, 15);
    try {
      const res = await Promise.race([
        api.getUserInfo(batch.length === 1 ? batch[0] : batch),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4500)),
      ]);
      const extracted = this.extractProfilesMap(res);
      for (const uid of batch) {
        const found = extracted.get(uid) || extracted.get(`${uid}_0`);
        if (found) {
          this.userProfileCache.set(uid, {
            displayName: found.displayName,
            avatar: found.avatar,
            fetchedAt: Date.now(),
          });
          result.set(uid, found);
        }
      }
    } catch {
      // Batch may fail if one UID is invalid — fall back to top 5 individual lookups
      for (const uid of batch.slice(0, 5)) {
        const single = await this.resolveUserProfile(accountId, uid).catch(
          (): { displayName?: string; avatar?: string | null } => ({})
        );
        if (single.avatar || single.displayName) {
          result.set(uid, single);
        }
      }
    }
    return result;
  }

  // Patch zca-js uploadAttachment so clientFileId/clientId are always present on Windows
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private patchApiUpload(api: any) {
    if (!api || typeof api.uploadAttachment !== 'function' || api.__socgoUploadPatched) return;
    const origUpload = api.uploadAttachment.bind(api);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    api.uploadAttachment = async function (attachments: any, threadId: any, type: any) {
      const results = await origUpload(attachments, threadId, type);
      if (Array.isArray(results)) {
        for (const res of results) {
          if (res) {
            res.clientFileId = res.clientFileId || res.clientId || Date.now().toString();
            res.clientId = res.clientId || res.clientFileId;
            if (!res.fileUrl && res.url) res.fileUrl = res.url;
          }
        }
      }
      return results;
    };
    api.__socgoUploadPatched = true;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getSession(accountId: string): any | null {
    return this.activeSessions.get(accountId) || null;
  }

  deleteSession(accountId: string) {
    const api = this.activeSessions.get(accountId);
    try {
      api?.listener?.stop?.();
    } catch {
      // ignore
    }
    this.activeSessions.delete(accountId);
    this.listeningAccounts.delete(accountId);
  }

  async startQrSession(accountId: string): Promise<{
    id: string;
    status: string;
    qr_image: string | null;
    expires_in: number;
  }> {
    const expiresAt = new Date(Date.now() + 100 * 1000);
    this.pendingQRs.set(accountId, {
      status: 'QR_WAITING',
      qrImage: null,
      expiresAt,
      recognizedName: null,
      avatarUrl: null,
    });

    await zaloRepo
      .updateAccount(accountId, {
        status: 'QR_WAITING',
        qr_expires_at: expiresAt.toISOString(),
      })
      .catch(() => {});

    const zalo = new Zalo({
      selfListen: true,
      checkUpdate: false,
      logging: false,
      imageMetadataGetter,
    });

    zalo
      .loginQR(
        {
          userAgent:
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async (event: any) => {
          try {
            if (event.type === LoginQRCallbackEventType.QRCodeGenerated) {
              const rawImg = String(event.data?.image || '');
              const qrImage = rawImg.startsWith('data:')
                ? rawImg
                : `data:image/png;base64,${rawImg}`;
              this.pendingQRs.set(accountId, {
                status: 'QR_WAITING',
                qrImage,
                expiresAt,
                recognizedName: null,
                avatarUrl: null,
              });
              await zaloRepo
                .updateAccount(accountId, {
                  qr_code_data: qrImage,
                  qr_expires_at: expiresAt.toISOString(),
                  status: 'QR_WAITING',
                })
                .catch(() => {});
              logInfo('Zalo QR đã được tạo từ máy chủ Zalo', { accountId });
            } else if (event.type === LoginQRCallbackEventType.QRCodeScanned) {
              const displayName = event.data?.display_name || event.data?.name || null;
              const avatar = event.data?.avatar || null;
              const prev = this.pendingQRs.get(accountId);
              this.pendingQRs.set(accountId, {
                status: 'SCANNED',
                qrImage: prev?.qrImage || null,
                expiresAt,
                recognizedName: displayName,
                avatarUrl: avatar || prev?.avatarUrl || null,
              });
              if (displayName || avatar) {
                await zaloRepo
                  .updateAccount(accountId, {
                    ...(displayName ? { name: displayName } : {}),
                    ...(avatar ? { avatar } : {}),
                  })
                  .catch(() => {});
              }
              logInfo('Zalo QR đã được quét trên điện thoại', { accountId, displayName });
            } else if (event.type === LoginQRCallbackEventType.QRCodeExpired) {
              this.pendingQRs.delete(accountId);
              await zaloRepo.updateAccount(accountId, { status: 'EXPIRED' }).catch(() => {});
              broadcastRealtime('zalo_accounts', 'UPDATE', accountId);
            }
          } catch (cbErr) {
            logWarn('Lỗi xử lý sự kiện QR Zalo', { accountId, err: String(cbErr) });
          }
        }
      )
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .then(async (api: any) => {
        const scanned = this.pendingQRs.get(accountId);
        let cookieData: unknown = [];
        try {
          if (typeof api.getCookie === 'function') {
            const cj = api.getCookie();
            cookieData = cj?.toJSON ? cj.toJSON().cookies : cj;
          }
        } catch {
          // ignore
        }

        const ctx = typeof api.getContext === 'function' ? api.getContext() : {};
        const plainSession = JSON.stringify({
          cookie: cookieData,
          imei: ctx?.imei || '',
          userAgent:
            ctx?.userAgent ||
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        });
        const encryptedSession = encryptSessionData(plainSession);

        let zaloId: string | null =
          (typeof api.getOwnId === 'function' ? String(api.getOwnId() || '') : '') ||
          (ctx?.uid ? String(ctx.uid) : '') ||
          null;
        let displayName = scanned?.recognizedName || null;
        let avatar = scanned?.avatarUrl || null;
        let phone = '';

        try {
          if (typeof api.fetchAccountInfo === 'function') {
            const info = await api.fetchAccountInfo();
            const profile = info?.profile || info;
            displayName = profile?.displayName || profile?.zaloName || profile?.name || displayName;
            avatar = profile?.avatar || avatar;
            phone = profile?.phoneNumber || profile?.phone || '';
            if (!zaloId && (profile?.userId || profile?.uid)) {
              zaloId = String(profile.userId || profile.uid);
            }
          }
        } catch {
          // ignore
        }

        await zaloRepo.updateAccount(accountId, {
          status: 'active',
          enabled: true,
          session_data: encryptedSession,
          qr_code_data: null,
          qr_expires_at: null,
          restricted_reason: '',
          ...(displayName ? { name: displayName } : {}),
          ...(avatar ? { avatar } : {}),
          ...(phone ? { phone } : {}),
          ...(zaloId ? { zalo_id: zaloId } : {}),
        });

        this.patchApiUpload(api);
        this.activeSessions.set(accountId, api);
        this.pendingQRs.delete(accountId);
        this.setupListener(accountId, api);
        broadcastRealtime('zalo_accounts', 'UPDATE', accountId);
        logInfo('Tài khoản Zalo đăng nhập thành công (session đã mã hóa)', {
          accountId,
          displayName,
          zaloId,
        });

        // Auto-sync friends & groups in background right after login
        this.syncAll(accountId).catch((e) =>
          logWarn('Đồng bộ sau đăng nhập QR lỗi', { accountId, err: String(e) })
        );
      })
      .catch(async (err: unknown) => {
        logWarn('Phiên QR Zalo kết thúc/lỗi', { accountId, err: String(err) });
        this.pendingQRs.delete(accountId);
        const cur = await zaloRepo.getAccount(accountId).catch(() => null);
        if (cur && cur.status === 'QR_WAITING') {
          await zaloRepo.updateAccount(accountId, { status: 'EXPIRED' }).catch(() => {});
          broadcastRealtime('zalo_accounts', 'UPDATE', accountId);
        }
      });

    // Wait up to 4.5s for real QR PNG from Zalo server
    let waited = 0;
    while (waited < 4500) {
      const cur = this.pendingQRs.get(accountId);
      if (cur?.qrImage) break;
      await new Promise((r) => setTimeout(r, 250));
      waited += 250;
    }

    const res = this.pendingQRs.get(accountId);
    return {
      id: accountId,
      status: res?.status || 'QR_WAITING',
      qr_image: res?.qrImage || null,
      expires_in: Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000)),
    };
  }

  async getQrStatus(accountId: string) {
    const acc = await zaloRepo.getAccount(accountId);
    if (!acc) return { hasQR: false, status: 'NOT_FOUND' };

    if (acc.status === 'active') {
      return {
        hasQR: false,
        status: 'ACTIVE',
        accountName: acc.name,
        avatarUrl: acc.avatar,
        groups_count: acc.groups_count,
        friends_count: acc.friends_count,
      };
    }

    const mem = this.pendingQRs.get(accountId);
    const qrImage = mem?.qrImage || acc.qr_code_data || null;
    const expiresAt = mem?.expiresAt || (acc.qr_expires_at ? new Date(acc.qr_expires_at) : null);

    if (expiresAt && expiresAt.getTime() < Date.now()) {
      return { hasQR: false, status: 'EXPIRED', accountName: acc.name };
    }

    return {
      hasQR: Boolean(qrImage),
      qrImage,
      status: mem?.status || 'QR_WAITING',
      accountName: mem?.recognizedName || acc.name,
      avatarUrl: mem?.avatarUrl || acc.avatar,
      recognized_name: mem?.recognizedName || null,
      expires_in: expiresAt ? Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000)) : 60,
    };
  }

  async restoreSession(accountId: string): Promise<boolean> {
    const acc = await zaloRepo.getAccount(accountId);
    if (!acc?.session_data) return false;
    const plain = decryptSessionData(acc.session_data);
    if (!plain) return false;

    try {
      const parsed = JSON.parse(plain) as { cookie?: unknown; imei?: string; userAgent?: string };
      if (!parsed.cookie || !parsed.imei) return false;

      const zalo = new Zalo({
        selfListen: true,
        checkUpdate: false,
        logging: false,
        imageMetadataGetter,
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const api = await (zalo as any).login({
        cookie: parsed.cookie,
        imei: parsed.imei,
        userAgent:
          parsed.userAgent ||
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
      });

      this.patchApiUpload(api);
      this.activeSessions.set(accountId, api);
      const myUid =
        (typeof api.getOwnId === 'function' ? String(api.getOwnId() || '') : '') ||
        (api.getContext?.()?.uid ? String(api.getContext().uid) : '') ||
        acc.zalo_id;

      await zaloRepo.updateAccount(accountId, {
        status: acc.status === 'restricted' ? 'restricted' : 'active',
        ...(myUid ? { zalo_id: myUid } : {}),
      });
      this.setupListener(accountId, api);
      logInfo('Khôi phục phiên Zalo thành công', { accountId, name: acc.name });
      return true;
    } catch (err) {
      logWarn('Không thể khôi phục phiên Zalo', { accountId, err: String(err) });
      this.deleteSession(accountId);
      if (acc.status === 'active') {
        await zaloRepo.updateAccount(accountId, { status: 'disconnected' }).catch(() => {});
      }
      return false;
    }
  }

  async restoreAllActiveSessions(): Promise<void> {
    try {
      const accounts = await zaloRepo.listAccounts();
      const candidates = accounts.filter((a) => a.session_data && a.status !== 'QR_WAITING');
      for (const acc of candidates) {
        await this.restoreSession(acc.id).catch(() => {});
      }
    } catch (err) {
      logWarn('Bỏ qua restoreAllActiveSessions khi khởi động', { err: String(err) });
    }
  }

  async checkConnection(accountId: string) {
    let api = this.getSession(accountId);
    if (!api) {
      const ok = await this.restoreSession(accountId);
      if (!ok) {
        await zaloRepo.updateAccount(accountId, { status: 'disconnected' });
        return { connected: false, status: 'disconnected', message: 'Phiên đăng nhập chưa sẵn sàng hoặc đã hết hạn.' };
      }
      api = this.getSession(accountId);
    }

    try {
      const info = await api.fetchAccountInfo();
      const profile = info?.profile || info;
      const zaloName = profile?.displayName || profile?.zaloName || profile?.name || null;
      const avatar = profile?.avatar || null;
      await zaloRepo.updateAccount(accountId, {
        status: 'active',
        ...(zaloName ? { name: zaloName } : {}),
        ...(avatar ? { avatar } : {}),
      });
      broadcastRealtime('zalo_accounts', 'UPDATE', accountId);
      return { connected: true, status: 'active', message: 'Kết nối Zalo hoạt động tốt.', zaloName };
    } catch (err) {
      this.deleteSession(accountId);
      await zaloRepo.updateAccount(accountId, { status: 'disconnected' });
      broadcastRealtime('zalo_accounts', 'UPDATE', accountId);
      return { connected: false, status: 'disconnected', message: String(err) };
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  setupListener(accountId: string, api: any) {
    if (!api?.listener || this.listeningAccounts.has(accountId)) return;
    this.listeningAccounts.add(accountId);

    try {
      api.listener.on('message', async (msg: Record<string, unknown>) => {
        try {
          if (!msg) return;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const m = msg as any;
          const threadId = String(m.threadId || '');
          if (!threadId) return;

          const isGroup = m.type === ThreadType.Group || m.type === 'group' || m.type === 1;
          const acc = await zaloRepo.getAccount(accountId);
          const ownId =
            (typeof api.getOwnId === 'function' ? String(api.getOwnId() || '') : '') ||
            acc?.zalo_id ||
            '';
          const senderId = String(m.data?.uidFrom || threadId);
          const isSelf = Boolean(
            m.isSelf === true ||
              m.data?.isSelf === true ||
              m.data?.uidFrom === '0' ||
              (ownId && senderId === ownId)
          );

          const parsedIncoming = parseZaloIncomingContent(m);
          const contentText = parsedIncoming.content;

          const senderNameRaw = String(m.data?.dName || m.data?.fromD || '').trim();
          let senderDisplayName = isSelf ? acc?.name || 'Tôi' : senderNameRaw || 'Thành viên Zalo';
          let senderAvatar: string | null = isSelf ? acc?.avatar || null : m.data?.avatar || null;
          let peerName = senderNameRaw;
          let peerAvatar: string | null = null;

          // Resolve sender avatar via friends/cache/Zalo getUserInfo if missing
          if (!isSelf && !senderAvatar && senderId && senderId !== '0') {
            const prof = await this.resolveUserProfile(accountId, senderId);
            if (prof.avatar) senderAvatar = prof.avatar;
            if (prof.displayName && (!senderNameRaw || senderDisplayName === 'Thành viên Zalo')) {
              senderDisplayName = prof.displayName;
            }
          }

          if (threadId === ownId || threadId === '0') {
            peerName = acc?.name ? `${acc.name} (Chính mình)` : 'Cloud của tôi';
            peerAvatar = acc?.avatar || null;
          } else if (isGroup) {
            // For group chats, conversation peer_name & peer_avatar MUST be the Group's info!
            const syncedGroups = await zaloRepo.listGroups(accountId).catch(() => []);
            const matchedGrp = syncedGroups.find((g) => g.group_id === threadId);
            if (matchedGrp?.group_name) {
              peerName = matchedGrp.group_name;
              peerAvatar = matchedGrp.avatar || null;
            } else {
              peerName = `Nhóm Zalo ${threadId.slice(-4)}`;
              if (typeof api.getGroupInfo === 'function') {
                try {
                  const gRes = await api.getGroupInfo(threadId);
                  const gInfo = gRes?.gridInfoMap?.[threadId] || gRes;
                  if (gInfo?.name || gInfo?.groupName) {
                    peerName = String(gInfo.name || gInfo.groupName).trim();
                  }
                  peerAvatar = gInfo?.avt || gInfo?.fullAvt || gInfo?.avatar || null;
                } catch {
                  // ignore
                }
              }
            }
          } else {
            // Direct 1-1 chat: resolve real displayName & avatar of the peer
            peerAvatar = !isSelf ? senderAvatar : null;
            if (!peerAvatar || !peerName || (acc?.name && peerName.toLowerCase() === acc.name.toLowerCase() && !isSelf)) {
              const prof = await this.resolveUserProfile(accountId, threadId);
              if (prof.displayName) {
                peerName = prof.displayName;
                if (!isSelf) senderDisplayName = prof.displayName;
              } else if (!peerName) {
                peerName = `Khách Zalo ${threadId.slice(-4)}`;
              }
              if (prof.avatar) {
                peerAvatar = prof.avatar;
                if (!isSelf && !senderAvatar) senderAvatar = prof.avatar;
              }
            }
          }

          // Mark campaign reply if customer replied
          let linkedCampaignId: string | null = null;
          if (!isSelf || threadId === ownId) {
            linkedCampaignId = await zaloRepo.markCampaignReplyByPeer(threadId).catch(() => null);
          }

          // Rada đi săn (Auto Hunter): phát hiện tin nhắn nhóm khớp từ khóa theo thời gian thực
          if (isGroup && !isSelf && contentText && senderId && senderId !== '0') {
            void import('./zaloRadarService.js')
              .then(({ zaloRadarService }) =>
                zaloRadarService.handleIncomingGroupMessage({
                  accountId,
                  groupId: threadId,
                  groupName: peerName || `Nhóm ${threadId}`,
                  senderUid: senderId,
                  senderName: senderDisplayName,
                  senderAvatar,
                  contentText,
                  timestampIso: new Date().toISOString(),
                })
              )
              .catch(() => undefined);
          }

          const suggested = !isSelf ? buildAiCskhDraftReply(isGroup ? senderDisplayName : peerName, contentText) : undefined;
          const conv = await zaloRepo.upsertConversation({
            account_id: accountId,
            peer_id: threadId,
            peer_name: peerName,
            peer_avatar: peerAvatar,
            conversation_type: threadId === ownId ? 'SELF' : isGroup ? 'GROUP' : 'DIRECT',
            last_message: isGroup && !isSelf ? `${senderDisplayName}: ${contentText}`.slice(0, 500) : contentText.slice(0, 500),
            last_message_at: new Date().toISOString(),
            increment_unread: !isSelf,
            campaign_id: linkedCampaignId,
            ai_suggested_reply: suggested,
          });

          await zaloRepo.addChatMessage({
            conversation_id: conv.id,
            msg_id: m.data?.msgId ? String(m.data.msgId) : null,
            cli_msg_id: m.data?.cliMsgId ? String(m.data.cliMsgId) : null,
            sender_id: senderId,
            sender_type: isSelf ? 'user' : 'customer',
            sender_name: senderDisplayName,
            sender_avatar: senderAvatar,
            is_self: isSelf,
            message_type: parsedIncoming.messageType,
            content: contentText,
            attachment_url: parsedIncoming.attachmentUrl,
            attachment_name: parsedIncoming.attachmentName,
          });

          broadcastRealtime('zalo_inbox', 'INSERT', conv.id);
          if (linkedCampaignId) {
            broadcastRealtime('zalo_campaigns', 'UPDATE', linkedCampaignId);
          }
        } catch (err) {
          logWarn('Lỗi xử lý tin nhắn Zalo đến', { accountId, err: String(err) });
        }
      });

      api.listener.on('closed', () => {
        this.listeningAccounts.delete(accountId);
      });

      if (typeof api.listener.start === 'function') {
        api.listener.start({ retryOnClose: true });
      }
    } catch (err) {
      this.listeningAccounts.delete(accountId);
      logWarn('Không thể khởi chạy Zalo listener', { accountId, err: String(err) });
    }
  }

  async syncFriends(accountId: string) {
    let api = this.getSession(accountId);
    if (!api) {
      await this.restoreSession(accountId);
      api = this.getSession(accountId);
    }
    if (!api || typeof api.getAllFriends !== 'function') {
      throw new Error('Tài khoản Zalo chưa kết nối trực tuyến để đồng bộ bạn bè.');
    }

    const res = await api.getAllFriends();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rawList: any[] = Array.isArray(res) ? res : res && typeof res === 'object' ? Object.values(res) : [];
    const mapped = rawList
      .map((f) => ({
        zalo_user_id: String(f.userId || f.uid || f.id || ''),
        display_name: f.displayName || f.zaloName || f.dName || f.username || null,
        zalo_name: f.zaloName || f.displayName || null,
        avatar: f.avatar || null,
        phone_number: f.phoneNumber || f.phone || null,
        gender: typeof f.gender === 'number' ? f.gender : 2,
        raw_data: f,
      }))
      .filter((f) => Boolean(f.zalo_user_id));

    const total = await zaloRepo.upsertFriends(accountId, mapped);
    broadcastRealtime('zalo_accounts', 'UPDATE', accountId);
    return { total };
  }

  async syncGroups(accountId: string) {
    let api = this.getSession(accountId);
    if (!api) {
      await this.restoreSession(accountId);
      api = this.getSession(accountId);
    }
    if (!api || typeof api.getAllGroups !== 'function') {
      throw new Error('Tài khoản Zalo chưa kết nối trực tuyến để đồng bộ nhóm.');
    }

    const groupsRes = await api.getAllGroups();
    let groupIds: string[] = [];
    if (groupsRes?.gridVerMap) {
      groupIds = Object.keys(groupsRes.gridVerMap);
    } else if (Array.isArray(groupsRes)) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      groupIds = groupsRes.map((g: any) => String(g.id || g.groupId)).filter(Boolean);
    }

    const groupsList: {
      group_id: string;
      group_name: string;
      avatar: string | null;
      total_members: number;
      creator_id: string | null;
    }[] = [];

    const chunkSize = 20;
    for (let i = 0; i < groupIds.length; i += chunkSize) {
      const chunk = groupIds.slice(i, i + chunkSize);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let infoMap: Record<string, any> = {};
      if (typeof api.getGroupInfo === 'function') {
        try {
          const infoRes = await api.getGroupInfo(chunk);
          infoMap = infoRes?.gridInfoMap || {};
        } catch {
          // fallback single below
        }
      }
      for (const gid of chunk) {
        let gInfo = infoMap[gid];
        if (!gInfo && typeof api.getGroupInfo === 'function') {
          try {
            const single = await api.getGroupInfo(gid);
            gInfo = single?.gridInfoMap?.[gid] || single;
          } catch {
            // ignore
          }
        }
        const groupName = String(gInfo?.name || gInfo?.groupName || '').trim() || `Nhóm Zalo ${gid.slice(-4)}`;
        groupsList.push({
          group_id: gid,
          group_name: groupName,
          avatar: gInfo?.avt || gInfo?.fullAvt || gInfo?.avatar || null,
          total_members: Number(gInfo?.totalMember || gInfo?.memberNum || 0),
          creator_id: gInfo?.creatorId || gInfo?.ownerId || null,
        });
      }
    }

    const total = await zaloRepo.upsertGroups(accountId, groupsList);
    broadcastRealtime('zalo_accounts', 'UPDATE', accountId);
    return { total };
  }

  async syncAll(accountId: string) {
    const [friends, groups] = await Promise.all([
      this.syncFriends(accountId).catch(() => ({ total: 0 })),
      this.syncGroups(accountId).catch(() => ({ total: 0 })),
    ]);
    return { friends_count: friends.total, groups_count: groups.total };
  }

  async findUserByPhone(accountId: string, phoneNumber: string) {
    let api = this.getSession(accountId);
    if (!api) {
      await this.restoreSession(accountId);
      api = this.getSession(accountId);
    }
    if (!api || typeof api.findUser !== 'function') {
      throw new Error('Tài khoản Zalo chưa kết nối.');
    }
    const cleanPhone = String(phoneNumber || '')
      .trim()
      .replace(/\s+/g, '')
      .replace(/^(\+84|84)/, '0');
    const result = await api.findUser(cleanPhone);
    if (!result) throw new Error(`Không tìm thấy Zalo cho SĐT ${cleanPhone}`);
    return {
      uid: String(result.uid || result.userId || result.id || ''),
      displayName: result.display_name || result.zalo_name || result.displayName || cleanPhone,
      avatar: result.avatar || null,
      gender: typeof result.gender === 'number' ? result.gender : 2,
      phone: cleanPhone,
    };
  }

  async handlePossibleRestriction(accountId: string, err: unknown) {
    if (isRestrictionError(err)) {
      const reason = err instanceof Error ? err.message : String(err);
      const acc = await zaloRepo.getAccount(accountId).catch(() => null);
      await zaloRepo
        .updateAccount(accountId, {
          status: 'restricted',
          enabled: false,
          health_score: Math.min(acc?.health_score ?? 95, 42),
          restricted_reason: reason.slice(0, 300),
        })
        .catch(() => {});
      broadcastRealtime('zalo_accounts', 'UPDATE', accountId);
      logWarn('Tự động tạm dừng tài khoản Zalo do phát hiện hạn chế/lỗi từ Zalo', {
        accountId,
        reason,
      });
    }
  }

  /**
   * Lấy TOÀN BỘ thành viên nhóm (dùng cho chiến dịch kết bạn từ nhóm).
   * Khác getGroupMembers (chỉ lấy tối đa ~60 người cho @tag): ở đây phân giải tên theo từng lô.
   */
  async getAllGroupMembers(
    accountId: string,
    groupId: string,
    opts?: { force?: boolean; extraUids?: { uid: string; name: string; avatar: string | null }[] }
  ): Promise<{ members: { uid: string; name: string; avatar: string | null; is_admin: boolean }[]; meta: GroupMembersMeta }> {
    const cleanGid = String(groupId || '').replace(/^group_/, '').trim();
    if (!cleanGid) return { members: [], meta: { total_member: 0, from_info: 0, from_link: 0, from_chat: 0, from_history: 0, lock_view_member: false, link_enabled: false } };
    const cacheKey = `${accountId}:${cleanGid}`;
    const cached = this.allGroupMembersCache.get(cacheKey);
    if (!opts?.force && cached && Date.now() - cached.fetchedAt < 30 * 60 * 1000) {
      return { members: cached.members, meta: cached.meta };
    }

    let api = this.getSession(accountId);
    if (!api) {
      await this.restoreSession(accountId).catch(() => {});
      api = this.getSession(accountId);
    }
    if (!api) throw new Error('Tài khoản Zalo chưa kết nối hoặc phiên đã hết hạn.');
    if (typeof api.getGroupInfo !== 'function') throw new Error('Phiên bản Zalo hiện tại chưa hỗ trợ lấy thành viên nhóm.');

    const withTimeout = <T,>(p: Promise<T>, ms: number) =>
      Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const gRes: any = await withTimeout(api.getGroupInfo(cleanGid), 15_000);
    const gInfo = gRes?.gridInfoMap?.[cleanGid] || gRes;
    const map = new Map<string, { uid: string; name: string; avatar: string | null; is_admin: boolean }>();
    const admins = new Set<string>(
      [...(Array.isArray(gInfo?.adminIds) ? gInfo.adminIds : []), gInfo?.creatorId]
        .filter(Boolean)
        .map((x: unknown) => String(x).split('_')[0])
    );
    const add = (uidRaw: unknown, name = '', avatar: string | null = null) => {
      const uid = String(uidRaw || '').split('_')[0].trim();
      if (!uid || uid === '0' || !/^\d+$/.test(uid)) return;
      const cur = map.get(uid);
      if (!cur) map.set(uid, { uid, name, avatar, is_admin: admins.has(uid) });
      else {
        if (!cur.name && name) cur.name = name;
        if (!cur.avatar && avatar) cur.avatar = avatar;
      }
    };
    if (Array.isArray(gInfo?.currentMems)) {
      for (const cm of gInfo.currentMems) {
        add(cm?.id || cm?.uid || cm?.userId, String(cm?.dName || cm?.zaloName || cm?.displayName || '').trim(), cm?.avatar || null);
      }
    }
    for (const item of [
      ...(Array.isArray(gInfo?.memVerList) ? gInfo.memVerList : []),
      ...(Array.isArray(gInfo?.memberIds) ? gInfo.memberIds : []),
      ...(Array.isArray(gInfo?.adminIds) ? gInfo.adminIds : []),
    ]) {
      add(item);
    }
    const fromInfo = map.size;
    const totalMember = Number(gInfo?.totalMember) || 0;
    const lockViewMember = Number(gInfo?.setting?.lockViewMember) === 1;

    // Nhóm đông / nhóm cộng đồng: getGroupInfo chỉ trả 1 phần thành viên.
    // Thử lấy thêm qua link nhóm (nếu nhóm đang bật link), lật từng trang.
    let fromLink = 0;
    let linkEnabled = false;
    if (
      totalMember > map.size &&
      typeof api.getGroupLinkDetail === 'function' &&
      typeof api.getGroupLinkInfo === 'function'
    ) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const detail: any = await withTimeout(api.getGroupLinkDetail(cleanGid), 10_000);
        const link = detail?.enabled === 1 && detail?.link ? String(detail.link) : '';
        linkEnabled = Boolean(link);
        if (link) {
          const before = map.size;
          for (let page = 1; page <= 200; page++) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const info: any = await withTimeout(api.getGroupLinkInfo({ link, memberPage: page }), 15_000);
            const mems = Array.isArray(info?.currentMems) ? info.currentMems : [];
            for (const cm of mems) {
              add(cm?.id, String(cm?.dName || cm?.zaloName || '').trim(), cm?.avatar || null);
            }
            if (!info?.hasMoreMember || mems.length === 0) break;
            await new Promise((r) => setTimeout(r, 350));
          }
          fromLink = map.size - before;
        }
      } catch (err) {
        logWarn(`[ZaloPersonal] Không lấy thêm thành viên qua link nhóm ${cleanGid}: ${(err as Error).message}`);
      }
    }

    // Nhóm khóa danh sách thành viên (chỉ trưởng/phó xem được): Zalo không trả danh sách,
    // nhưng vẫn cho đọc lịch sử tin nhắn -> gom những người đã từng nhắn trong nhóm.
    let fromHistory = 0;
    if (totalMember > map.size && typeof api.getCloudMessage === 'function') {
      const before = map.size;
      try {
        let cursor: string | undefined;
        let isOld: number | boolean = false;
        for (let page = 0; page < 60; page++) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const res: any = await withTimeout(api.getCloudMessage(cleanGid, cursor, { isOld }), 15_000);
          const msgs = Array.isArray(res?.groupMsgs) ? res.groupMsgs : [];
          for (const m of msgs) {
            const d = m?.data || m;
            if (m?.isSelf) continue;
            add(d?.uidFrom, String(d?.dName || '').trim(), null);
            if (Array.isArray(d?.mentions)) for (const mt of d.mentions) if (mt?.uid && mt.uid !== '-1') add(mt.uid);
          }
          if (!res?.hasMore || (msgs.length === 0 && res?.isFiltered) || !res?.lastMsgId || res.lastMsgId === cursor) break;
          cursor = String(res.lastMsgId);
          isOld = res.isOld ?? false;
          if (map.size >= totalMember) break;
          await new Promise((r) => setTimeout(r, 300));
        }
      } catch (err) {
        logWarn(`[ZaloPersonal] Không đọc được lịch sử nhóm ${cleanGid}: ${(err as Error).message}`);
      }
      fromHistory = map.size - before;
    }

    // Bổ sung người từng nhắn trong nhóm (lưu ở Hộp thư)
    let fromChat = 0;
    for (const u of opts?.extraUids || []) {
      const had = map.has(u.uid);
      add(u.uid, u.name, u.avatar);
      if (!had && map.has(u.uid)) fromChat++;
    }

    // Phân giải tên + avatar theo lô 50 người (tối đa 5000 thành viên)
    const unresolved = Array.from(map.values())
      .filter((m) => !m.name || !m.avatar)
      .map((m) => m.uid)
      .slice(0, 5000);
    if (unresolved.length > 0 && typeof api.getGroupMembersInfo === 'function') {
      for (let i = 0; i < unresolved.length; i += 50) {
        const chunk = unresolved.slice(i, i + 50);
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const mRes: any = await withTimeout(api.getGroupMembersInfo(chunk), 10_000);
          const profObj = mRes?.profiles || mRes?.data || mRes;
          if (profObj && typeof profObj === 'object') {
            for (const [k, v] of Object.entries(profObj)) {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const p = v as any;
              if (!p || typeof p !== 'object') continue;
              add(p.id || p.userId || p.uid || k, String(p.displayName || p.zaloName || p.dName || '').trim(), p.avatar || null);
            }
          }
        } catch {
          // bỏ qua lô lỗi, vẫn giữ UID
        }
        if (i + 50 < unresolved.length) await new Promise((r) => setTimeout(r, 300));
      }
    }

    const members = Array.from(map.values())
      .map((m) => ({ ...m, name: m.name || `Thành viên ${m.uid.slice(-4)}` }))
      .sort((a, b) => Number(b.is_admin) - Number(a.is_admin) || a.name.localeCompare(b.name, 'vi'));
    const meta: GroupMembersMeta = {
      total_member: totalMember,
      from_info: fromInfo,
      from_link: fromLink,
      from_chat: fromChat,
      from_history: fromHistory,
      lock_view_member: lockViewMember,
      link_enabled: linkEnabled,
    };
    logInfo(
      `[ZaloPersonal] Thành viên nhóm ${cleanGid}: tổng ${totalMember}, lấy được ${members.length} (info ${fromInfo}, link ${fromLink}, chat ${fromChat}, lockView ${lockViewMember})`
    );
    this.allGroupMembersCache.set(cacheKey, { members, meta, fetchedAt: Date.now() });
    return { members, meta };
  }

  /** Nhóm nào khóa xem thành viên (chỉ trưởng/phó xem được) — gọi getGroupInfo theo lô. */
  async getGroupsMemberVisibility(
    accountId: string,
    groupIds: string[]
  ): Promise<Record<string, { locked: boolean; total: number; visible: number }>> {
    const api = this.getSession(accountId);
    const out: Record<string, { locked: boolean; total: number; visible: number }> = {};
    if (!api || typeof api.getGroupInfo !== 'function') return out;
    const ids = groupIds.map((g) => String(g).replace(/^group_/, '')).filter(Boolean);
    for (let i = 0; i < ids.length; i += 20) {
      const chunk = ids.slice(i, i + 20);
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const res: any = await Promise.race([
          api.getGroupInfo(chunk),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 15_000)),
        ]);
        for (const gid of chunk) {
          const g = res?.gridInfoMap?.[gid];
          if (!g) continue;
          const visible = new Set(
            [...(g.memVerList || []), ...(g.memberIds || [])].map((x: unknown) => String(x).split('_')[0])
          ).size;
          out[gid] = { locked: Number(g?.setting?.lockViewMember) === 1, total: Number(g.totalMember) || 0, visible };
        }
      } catch {
        // bỏ qua lô lỗi
      }
    }
    return out;
  }

  async getGroupMembers(
    accountId: string,
    groupId: string
  ): Promise<{ uid: string; name: string; avatar: string | null }[]> {
    const cleanGid = String(groupId || '').trim();
    if (!cleanGid) return [];

    const cacheKey = `${accountId}:${cleanGid}`;
    const cached = this.groupMembersCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < 10 * 60 * 1000) {
      return cached.members;
    }

    let api = this.getSession(accountId);
    if (!api) {
      await this.restoreSession(accountId).catch(() => {});
      api = this.getSession(accountId);
    }
    if (!api) return [];

    const membersMap = new Map<string, { uid: string; name: string; avatar: string | null }>();
    const uidSet = new Set<string>();

    try {
      if (typeof api.getGroupInfo === 'function') {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const gRes: any = await Promise.race([
          api.getGroupInfo(cleanGid),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
        ]);
        const gInfo = gRes?.gridInfoMap?.[cleanGid] || gRes;

        if (Array.isArray(gInfo?.currentMems)) {
          for (const cm of gInfo.currentMems) {
            const uid = String(cm?.id || cm?.uid || cm?.userId || '').split('_')[0].trim();
            if (!uid || uid === '0') continue;
            uidSet.add(uid);
            const name = String(cm?.dName || cm?.zaloName || cm?.displayName || '').trim();
            const avatar = cm?.avatar || null;
            if (name) membersMap.set(uid, { uid, name, avatar });
          }
        }
        const rawList = [
          ...(Array.isArray(gInfo?.memVerList) ? gInfo.memVerList : []),
          ...(Array.isArray(gInfo?.memberIds) ? gInfo.memberIds : []),
          ...(Array.isArray(gInfo?.adminIds) ? gInfo.adminIds : []),
        ];
        for (const item of rawList) {
          const uid = String(item || '').split('_')[0].trim();
          if (uid && uid !== '0' && /^\d+$/.test(uid)) uidSet.add(uid);
        }
      }
    } catch {
      // ignore timeout
    }

    const unresolvedUids = Array.from(uidSet).filter((uid) => !membersMap.has(uid)).slice(0, 60);
    if (unresolvedUids.length > 0) {
      let resolved = false;
      if (typeof api.getGroupMembersInfo === 'function') {
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const mRes: any = await Promise.race([
            api.getGroupMembersInfo(unresolvedUids),
            new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
          ]);
          const profObj = mRes?.profiles || mRes?.data || mRes;
          if (profObj && typeof profObj === 'object') {
            for (const [k, v] of Object.entries(profObj)) {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const p = v as any;
              if (!p || typeof p !== 'object') continue;
              const uid = String(p.id || p.userId || p.uid || k).split('_')[0].trim();
              const name = String(p.displayName || p.zaloName || p.dName || '').trim();
              const avatar = p.avatar || p.bgavatar || null;
              if (uid && name) {
                membersMap.set(uid, { uid, name, avatar });
                this.userProfileCache.set(uid, { displayName: name, avatar, fetchedAt: Date.now() });
                resolved = true;
              }
            }
          }
        } catch {
          // fallback below
        }
      }

      if (!resolved) {
        const profiles = await this.resolveMultipleUserProfiles(accountId, unresolvedUids.slice(0, 20)).catch(
          () => new Map()
        );
        for (const [uid, prof] of profiles.entries()) {
          if (prof.displayName) {
            membersMap.set(uid, { uid, name: prof.displayName, avatar: prof.avatar || null });
          }
        }
      }
    }

    const members = Array.from(membersMap.values()).sort((a, b) => a.name.localeCompare(b.name, 'vi'));
    this.groupMembersCache.set(cacheKey, { members, fetchedAt: Date.now() });
    return members;
  }

  /**
   * Step 06/48: Final Backend Policy Engine + Step 05 Sandbox guard BEFORE any zca-js SDK call.
   * 1. Requester/delegation subject MUST come from verified caller (route req.user or campaign/approval delegation).
   *    Never fabricate a subject from sender account alone.
   * 2. Sender account ownership & active status verified INDEPENDENTLY from requester permissions.
   * 3. Approval defaults to 'none' (NEVER default 'approved'); exemption decided strictly by server policy.
   */
  private async readLiveZaloPausedFailClosed(): Promise<boolean> {
    const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
    try {
      return await zaloRepo.getGlobalPaused();
    } catch (err) {
      if (!config.databaseUrl && isTestEnv && /DATABASE_URL/i.test(String(err))) {
        return false;
      }
      throw new AppError(
        `Chặn thao tác Zalo (PAUSE_STATE_UNVERIFIED): Không xác minh được trạng thái tạm dừng kênh Zalo (${err instanceof Error ? err.message : String(err)}).`,
        503,
        'PAUSE_STATE_UNVERIFIED',
      );
    }
  }

  private async enforceZaloSdkPolicy(params: {
    action: 'zalo.direct_message' | 'zalo.group_message' | 'zalo.friend_request' | 'zalo.campaign_send';
    accountId: string;
    targetId: string;
    entryPoint?: PolicyEntryPoint;
    subject?: ServerVerifiedSubject | null;
    approvalStatus?: 'none' | 'pending' | 'approved' | 'rejected' | 'changes_requested';
    approvalId?: string | null;
    requiresApproval?: boolean;
    entityType?: string;
    entityId?: string;
    contentText?: string;
    mediaRefs?: string[];
    scheduledAt?: string | null;
    approvedRecordOverride?: StoredApprovalRecord | null;
    enforceVersionBinding?: boolean;
    emergencyStopStateOverride?: EmergencyStopState;
    /** Optional server-verified account fixture for isolated tests (never populated from client body) */
    verifiedAccountOverride?: {
      id: string;
      company_id: string;
      status: string;
      daily_stranger_limit?: number;
      daily_friend_limit?: number;
      daily_group_post_limit?: number;
    } | null;
    policyOverride?: EnvironmentPolicy;
    livePermissionLookup?: () => { revoked?: boolean; allowedTools?: string[]; emergencyStopActive?: boolean };
  }): Promise<{
    simulated: boolean;
    traceId: string;
    snapshot: ReturnType<typeof buildExecutionSnapshot>;
    accountActionKey: 'friend' | 'group' | 'stranger';
    accountActionDailyLimit?: number;
    companyId: string;
  }> {
    const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
    const [acc, emergencyRes, zaloGlobalPaused] = await Promise.all([
      isTestEnv && params.verifiedAccountOverride !== undefined
        ? Promise.resolve(params.verifiedAccountOverride)
        : zaloRepo.getAccount(params.accountId),
      isTestEnv && params.emergencyStopStateOverride !== undefined
        ? Promise.resolve({ state: params.emergencyStopStateOverride })
        : readEmergencyStopState(),
      this.readLiveZaloPausedFailClosed(),
    ]);

    const emergencyState: EmergencyStopState = emergencyRes.state;
    const ownerCompanyId = String((acc as { company_id?: string } | null)?.company_id || '').trim();
    const accStatus = String(acc?.status || '').toLowerCase();
    const accountVerified = Boolean(acc && acc.id && ownerCompanyId);
    const accountActive =
      accountVerified && !['paused', 'locked', 'expired', 'disabled', 'banned'].includes(accStatus);

    // Independent verification of sender account ownership & active status
    if (!accountVerified) {
      throw new Error(
        'Chặn thao tác Zalo theo chính sách Backend (ACCOUNT_OUT_OF_SCOPE): Không xác minh được tài khoản Zalo gửi từ dữ liệu máy chủ.',
      );
    }
    if (!accountActive) {
      throw new Error(
        `Chặn thao tác Zalo theo chính sách Backend (PERMISSION_REVOKED): Tài khoản Zalo đang ở trạng thái ${accStatus || 'không hoạt động'}.`,
      );
    }
    if (zaloGlobalPaused) {
      throw new Error(
        'Chặn thao tác Zalo (CHANNEL_PAUSED): Kênh Zalo đang ở trạng thái tạm dừng toàn cục (zalo_global_paused).',
      );
    }

    const subject: ServerVerifiedSubject | null = params.subject ?? null;
    // F01 + F05 + R01: ALWAYS construct full snapshot (never gated behind opt-in flag)
    const currentSnapshot = buildExecutionSnapshot({
      action: params.action,
      channel: 'zalo',
      entityType: params.entityType,
      entityId: params.entityId,
      senderAccountId: params.accountId,
      targetIds: [params.targetId],
      contentText: params.contentText || '',
      mediaRefs: params.mediaRefs || [],
      scheduledAt: params.scheduledAt ?? null,
    });

    // F01 item 8: Check leaked internal instructions across ALL Zalo flows (including Director manual send)
    const leakCheck = detectInternalInstructionsInSnapshot(currentSnapshot);
    if (!leakCheck.clean) {
      throw new Error(
        `Chặn thao tác Zalo (INTERNAL_INSTRUCTIONS_LEAKED): Nội dung chứa chỉ dẫn nội bộ (${leakCheck.matchedSignals.join(', ')}).`,
      );
    }

    // F06: Authoritative DB lookup when DATABASE_URL is configured (fail-closed on DB error)
    let resolvedApprovedRecord: StoredApprovalRecord | null = null;
    try {
      resolvedApprovedRecord = await resolveStoredApprovalRecord(
        params.approvalId,
        params.approvedRecordOverride,
      );
    } catch (dbErr) {
      throw new Error(
        `Chặn thao tác Zalo (POLICY_LOOKUP_ERROR): Không đọc được bản ghi phê duyệt từ cơ sở dữ liệu (${dbErr instanceof Error ? dbErr.message : String(dbErr)}).`,
      );
    }

    const policy = evaluateExecutionPolicy({
      entryPoint: params.entryPoint ?? 'scheduler',
      action: params.action,
      subject,
      resource: {
        companyId: config.defaultCompanyId,
        resourceOwnerCompanyId: ownerCompanyId,
        senderAccountId: params.accountId,
        targetId: params.targetId,
        serverAutonomy: 'red',
      },
      approval: {
        requiresApproval: params.requiresApproval,
        approvalStatus: params.approvalStatus ?? 'none',
        approvalId: params.approvalId ?? null,
        currentSnapshot,
        approvedRecordOverride: resolvedApprovedRecord,
        expectedEntityType: params.entityType,
        expectedEntityId: params.entityId,
      },
      emergencyStopState: emergencyState,
      policyOverride: params.policyOverride,
      livePermissionLookup: params.livePermissionLookup,
    });

    if (policy.decision === 'DENY') {
      throw new Error(`Chặn thao tác Zalo theo chính sách Backend (${policy.reason_code}): ${policy.message}`);
    }
    if (policy.decision === 'REQUIRE_APPROVAL') {
      throw new Error(`Thao tác Zalo đang chờ phê duyệt (${policy.reason_code}): ${policy.message}`);
    }

    const guard = decideSideEffect({
      channel: 'zalo',
      action: params.action,
      targetId: params.targetId,
      traceId: policy.trace_id,
      emergencyStop: emergencyState !== 'inactive',
      hasPermission: true,
      hasSimulatedAdapter: true,
      policyOverride: params.policyOverride,
    });
    if (guard.decision === 'BLOCKED') {
      throw new Error(`Chặn thao tác Zalo theo chính sách môi trường (${guard.reason}).`);
    }
    const accLimits = acc as {
      daily_stranger_limit?: number;
      daily_friend_limit?: number;
      daily_group_post_limit?: number;
    };
    const accountActionKey: 'friend' | 'group' | 'stranger' =
      params.action === 'zalo.friend_request'
        ? 'friend'
        : params.action === 'zalo.group_message'
          ? 'group'
          : 'stranger';
    const accountActionDailyLimit =
      accountActionKey === 'friend'
        ? accLimits.daily_friend_limit
        : accountActionKey === 'group'
          ? accLimits.daily_group_post_limit
          : accLimits.daily_stranger_limit;
    return {
      simulated: guard.decision === 'SIMULATED',
      traceId: guard.trace_id,
      snapshot: currentSnapshot,
      accountActionKey,
      accountActionDailyLimit:
        typeof accountActionDailyLimit === 'number' && Number.isFinite(accountActionDailyLimit)
          ? accountActionDailyLimit
          : undefined,
      companyId: ownerCompanyId,
    };
  }

  private async reverifyZaloLiveBeforeSend(params: {
    accountId: string;
    companyId: string;
    approvalId?: string | null;
    currentSnapshot: ApprovalExecutionSnapshot;
    accountActionKey: 'friend' | 'group' | 'stranger';
    entityType?: string;
    entityId?: string;
    hasApprovedOverride?: boolean;
    hasVerifiedAccountOverride?: boolean;
    callerQuota?: ExecutionQuotaRules;
    slotRecord?: ExecutionIdempotencyRecord;
    slotAuth?: ExecutionSlotLeaseBinding;
  }): Promise<{ ok: true } | { ok: false; code: string; message: string; statusCode?: number }> {
    const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
    if (await this.readLiveZaloPausedFailClosed()) {
      return { ok: false, code: 'CHANNEL_PAUSED', message: 'Kênh Zalo vừa tạm dừng toàn cục.', statusCode: 409 };
    }
    if (!isTestEnv || (!params.hasVerifiedAccountOverride && isUuidString(params.accountId))) {
      const liveAcc = await zaloRepo.getAccount(params.accountId);
      const st = String(liveAcc?.status || '').toLowerCase();
      if (
        !liveAcc ||
        (liveAcc as { company_id?: string }).company_id !== params.companyId ||
        liveAcc.enabled === false ||
        ['paused', 'locked', 'expired', 'disabled', 'banned', 'restricted'].includes(st)
      ) {
        return {
          ok: false,
          code: 'ACCOUNT_PAUSED',
          message: `Tài khoản Zalo đã tạm dừng hoặc bị vô hiệu hóa (${st || 'missing'}) ngay trước lúc gửi.`,
          statusCode: 403,
        };
      }
      // H06: Enforce ANY mid-flight positive per-action limit drop (10 -> 1 when used=2), 0, invalid number, or budget/campaign drift!
      const liveLimits = liveAcc as {
        daily_stranger_limit?: number;
        daily_friend_limit?: number;
        daily_group_post_limit?: number;
      };
      const liveActionLimit =
        params.accountActionKey === 'friend'
          ? liveLimits.daily_friend_limit
          : params.accountActionKey === 'group'
            ? liveLimits.daily_group_post_limit
            : liveLimits.daily_stranger_limit;
      const liveQuota = mergeStrictQuotaRules(
        typeof liveActionLimit === 'number'
          ? { accountActionKey: params.accountActionKey, accountActionDailyLimit: liveActionLimit }
          : undefined,
        params.callerQuota,
      );
      const qCheck = await recheckLiveQuotaLimits({
        companyId: params.companyId,
        channel: 'zalo',
        senderAccountId: params.accountId,
        executionMode: params.slotAuth?.executionMode ?? (params.slotRecord?.execution_mode === 'simulated' ? 'simulated' : 'real'),
        liveQuota,
        idempotencyId: params.slotAuth?.idempotencyId ?? params.slotRecord?.id,
        idempotencyKey: params.slotAuth?.idempotencyKey ?? params.slotRecord?.idempotency_key,
        attemptNo: params.slotAuth?.attemptNo ?? params.slotRecord?.attempt_no,
        executionGeneration: params.slotAuth?.executionGeneration ?? params.slotRecord?.execution_generation,
        executionToken: params.slotAuth?.executionToken,
        workerId: params.slotAuth?.workerId ?? params.slotRecord?.worker_id,
        startedAtIso: params.slotAuth?.startedAtIso ?? (params.slotRecord?.started_at || undefined),
        dayWindowOverride: params.slotAuth?.quotaWindowKey ?? (params.slotRecord?.quota_window_key || undefined),
        nowMs: params.callerQuota?.nowMs,
      });
      if (!qCheck.ok) return qCheck;
    } else if (params.callerQuota) {
      const qCheck = await recheckLiveQuotaLimits({
        companyId: params.companyId,
        channel: 'zalo',
        senderAccountId: params.accountId,
        executionMode: params.slotAuth?.executionMode ?? (params.slotRecord?.execution_mode === 'simulated' ? 'simulated' : 'real'),
        liveQuota: params.callerQuota,
        idempotencyId: params.slotAuth?.idempotencyId ?? params.slotRecord?.id,
        idempotencyKey: params.slotAuth?.idempotencyKey ?? params.slotRecord?.idempotency_key,
        attemptNo: params.slotAuth?.attemptNo ?? params.slotRecord?.attempt_no,
        executionGeneration: params.slotAuth?.executionGeneration ?? params.slotRecord?.execution_generation,
        executionToken: params.slotAuth?.executionToken,
        workerId: params.slotAuth?.workerId ?? params.slotRecord?.worker_id,
        startedAtIso: params.slotAuth?.startedAtIso ?? (params.slotRecord?.started_at || undefined),
        dayWindowOverride: params.slotAuth?.quotaWindowKey ?? (params.slotRecord?.quota_window_key || undefined),
        nowMs: params.callerQuota?.nowMs,
      });
      if (!qCheck.ok) return qCheck;
    }
    // G04: Reuse canonical Parent/Child approval verifier (supports standalone AND campaign batch child digests!)
    if (params.approvalId && !params.hasApprovedOverride) {
      const liveAppr = await resolveStoredApprovalRecord(params.approvalId);
      const bind = verifyExecutionApprovalBinding({
        approvalId: params.approvalId,
        companyId: params.companyId,
        currentSnapshot: params.currentSnapshot,
        approvedRecordOverride: liveAppr,
        expectedEntityType: params.entityType,
        expectedEntityId: params.entityId,
      });
      if (!bind.ok) {
        return {
          ok: false,
          code: bind.reason_code,
          message: `Phê duyệt Zalo không còn hợp lệ ngay trước lúc gửi (${bind.reason_code}): ${bind.message}`,
          statusCode: 403,
        };
      }
    }
    return { ok: true };
  }

  async sendMessage(
    accountId: string,
    threadId: string,
    opts: {
      content: string;
      isGroup?: boolean;
      filePaths?: string[];
      mentions?: { pos: number; uid: string; len: number }[];
      policyContext?: {
        entryPoint?: PolicyEntryPoint;
        subject?: ServerVerifiedSubject | null;
        approvalStatus?: 'none' | 'pending' | 'approved' | 'rejected' | 'changes_requested';
        approvalId?: string | null;
        requiresApproval?: boolean;
        entityType?: string;
        entityId?: string;
        scheduledAt?: string | null;
        approvedRecordOverride?: StoredApprovalRecord | null;
        enforceVersionBinding?: boolean;
        emergencyStopStateOverride?: EmergencyStopState;
        verifiedAccountOverride?: { id: string; company_id: string; status: string } | null;
        policyOverride?: EnvironmentPolicy;
        livePermissionLookup?: () => { revoked?: boolean; allowedTools?: string[]; emergencyStopActive?: boolean };
        executionControl?: {
          businessRunKey?: string;
          workerId?: string;
          leaseTtlMs?: number;
          taskId?: string | null;
          quota?: ExecutionQuotaRules;
          retryGrantId?: string;
          retryGrantToken?: string;
          allowAuthorizedRetry?: boolean;
          expectedIdempotencyId?: string;
          expectedIdempotencyKey?: string;
          expectedSourceAttemptNo?: number;
          executionModeOverride?: ExecutionMode;
          adapterOverride?: () => Promise<unknown>;
        };
      };
    }
  ) {
    const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
    const action = opts.isGroup ? 'zalo.group_message' : 'zalo.direct_message';
    const gate = await this.enforceZaloSdkPolicy({
      action,
      accountId,
      targetId: threadId,
      contentText: opts.content || '',
      mediaRefs: opts.filePaths || [],
      ...opts.policyContext,
    });
    const execCtrl = opts.policyContext?.executionControl;
    if (gate.simulated && !execCtrl?.adapterOverride && !execCtrl?.retryGrantId) {
      return { ok: true, simulated: true, res: { msgId: `sim_zalo_msg_${gate.traceId}` } };
    }

    const approvalDigest = computeExecutionSnapshotDigest(gate.snapshot);
    const companyId = gate.companyId || config.defaultCompanyId;
    const businessRunKey =
      execCtrl?.businessRunKey ||
      (opts.policyContext?.entityId
        ? `${opts.policyContext.entityType || 'zalo'}:${opts.policyContext.entityId}:to:${threadId}`
        : `zalo_msg:${threadId}:${approvalDigest.slice(0, 16)}`);
    const effectiveQuota = mergeStrictQuotaRules(
      gate.accountActionDailyLimit !== undefined
        ? {
            accountActionKey: gate.accountActionKey,
            accountActionDailyLimit: gate.accountActionDailyLimit,
          }
        : undefined,
      execCtrl?.quota,
    );
    const effectiveExecMode: ExecutionMode | undefined =
      execCtrl?.executionModeOverride ??
      (gate.simulated && !execCtrl?.adapterOverride ? 'simulated' : undefined);

    return runControlledExternalExecution<{ ok: true; res: unknown }>({
      companyId,
      action,
      channel: 'zalo',
      senderAccountId: accountId,
      targetId: threadId,
      taskId: execCtrl?.taskId ?? null,
      approvalId: opts.policyContext?.approvalId ?? null,
      approvalDigest,
      entityType: opts.policyContext?.entityType || 'zalo_message',
      entityId: opts.policyContext?.entityId || '',
      businessRunKey,
      workerId: execCtrl?.workerId || 'zalo-service',
      leaseTtlMs: execCtrl?.leaseTtlMs,
      quota: effectiveQuota,
      retryGrantId: execCtrl?.retryGrantId,
      retryGrantToken: execCtrl?.retryGrantToken,
      allowAuthorizedRetry: execCtrl?.allowAuthorizedRetry,
      expectedIdempotencyId: execCtrl?.expectedIdempotencyId,
      expectedIdempotencyKey: execCtrl?.expectedIdempotencyKey,
      expectedSourceAttemptNo: execCtrl?.expectedSourceAttemptNo,
      executionModeOverride: effectiveExecMode,
      retryContext: {
        threadId,
        content: opts.content || '',
        isGroup: Boolean(opts.isGroup),
        filePaths: opts.filePaths || [],
        action,
      },
      emergencyStopStateOverride: isTestEnv ? opts.policyContext?.emergencyStopStateOverride : undefined,
      reverifyBeforeSend: (slotRec, slotAuth) =>
        this.reverifyZaloLiveBeforeSend({
          accountId,
          companyId,
          approvalId: opts.policyContext?.approvalId,
          currentSnapshot: gate.snapshot,
          accountActionKey: gate.accountActionKey,
          entityType: opts.policyContext?.entityType,
          entityId: opts.policyContext?.entityId,
          hasApprovedOverride: Boolean(opts.policyContext?.approvedRecordOverride),
          hasVerifiedAccountOverride: opts.policyContext?.verifiedAccountOverride !== undefined,
          callerQuota: execCtrl?.quota,
          slotRecord: slotRec,
          slotAuth,
        }),
      fromCachedResult: (cached) => ({ ok: true as const, res: cached.res ?? cached }),
      toSuccessMeta: (out) => {
        const msgId =
          out.res && typeof out.res === 'object' && 'msgId' in out.res
            ? String((out.res as { msgId?: unknown }).msgId || '')
            : '';
        return { externalId: msgId, payload: { ok: true, res: out.res ?? {} } };
      },
      execute: async () => {
        if (gate.simulated && !execCtrl?.adapterOverride) {
          return { ok: true as const, res: { msgId: `sim_zalo_msg_${gate.traceId}` } };
        }
        if (execCtrl?.adapterOverride) {
          const res = await execCtrl.adapterOverride();
          return { ok: true as const, res };
        }
        let api = this.getSession(accountId);
        if (!api) {
          await this.restoreSession(accountId);
          api = this.getSession(accountId);
        }
        if (!api) throw new Error('Tài khoản Zalo chưa kết nối hoặc phiên đã hết hạn.');

        const cleanThreadId = String(threadId).replace(/^(group_|friend_|peer_)/, '').trim();
        const tType = opts.isGroup ? ThreadType.Group : ThreadType.User;
        const payload: {
          msg: string;
          attachments?: string[];
          mentions?: { pos: number; uid: string; len: number }[];
        } = {
          msg: opts.content || '',
        };
        const validFiles = (opts.filePaths || []).filter((fp) => fp && fs.existsSync(fp));
        if (validFiles.length > 0) {
          // R05: Verify exact file bytes right before passing attachments to Zalo SDK
          const fileCheck = verifyLocalFilesMatchSnapshot(gate.snapshot, validFiles);
          if (!fileCheck.ok) {
            throw new Error(`Chặn gửi tệp Zalo (APPROVAL_VERSION_MISMATCH): ${fileCheck.reason}`);
          }
          payload.attachments = validFiles;
        }
        if (opts.isGroup && Array.isArray(opts.mentions) && opts.mentions.length > 0 && payload.msg.length > 0) {
          const validMentions = opts.mentions.filter(
            (m) => m.uid && m.pos >= 0 && m.len > 0 && m.pos + m.len <= payload.msg.length
          );
          if (validMentions.length > 0) {
            payload.mentions = validMentions;
          }
        }

        try {
          const res = await Promise.race([
            api.sendMessage(payload, cleanThreadId, tType),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Quá thời gian gửi tin Zalo (35s)')), 35_000)),
          ]);
          return { ok: true as const, res };
        } catch (err) {
          await this.handlePossibleRestriction(accountId, err);
          throw err;
        }
      },
    });
  }

  /**
   * Gửi video dạng phát trực tiếp trong Zalo (không phải tệp tải về):
   * tải video + ảnh bìa lên máy chủ Zalo rồi gọi sendVideo. Kết quả tải lên được nhớ theo tài khoản.
   */
  async sendVideoFile(
    accountId: string,
    threadId: string,
    opts: {
      videoPath: string;
      thumbPath?: string | null;
      msg?: string;
      isGroup?: boolean;
      duration?: number;
      width?: number;
      height?: number;
      policyContext?: {
        entryPoint?: PolicyEntryPoint;
        subject?: ServerVerifiedSubject | null;
        approvalStatus?: 'none' | 'pending' | 'approved' | 'rejected' | 'changes_requested';
        approvalId?: string | null;
        requiresApproval?: boolean;
        entityType?: string;
        entityId?: string;
        scheduledAt?: string | null;
        approvedRecordOverride?: StoredApprovalRecord | null;
        enforceVersionBinding?: boolean;
        emergencyStopStateOverride?: EmergencyStopState;
        verifiedAccountOverride?: { id: string; company_id: string; status: string } | null;
        policyOverride?: EnvironmentPolicy;
        livePermissionLookup?: () => { revoked?: boolean; allowedTools?: string[]; emergencyStopActive?: boolean };
        executionControl?: {
          businessRunKey?: string;
          workerId?: string;
          leaseTtlMs?: number;
          taskId?: string | null;
          quota?: ExecutionQuotaRules;
          retryGrantId?: string;
          retryGrantToken?: string;
          allowAuthorizedRetry?: boolean;
          adapterOverride?: () => Promise<unknown>;
        };
      };
    }
  ) {
    const action = opts.isGroup ? 'zalo.group_message' : 'zalo.direct_message';
    const gate = await this.enforceZaloSdkPolicy({
      action,
      accountId,
      targetId: threadId,
      contentText: opts.msg || '',
      mediaRefs: [opts.videoPath, ...(opts.thumbPath ? [opts.thumbPath] : [])],
      ...opts.policyContext,
    });
    const execCtrl = opts.policyContext?.executionControl;
    if (gate.simulated && !execCtrl?.adapterOverride && !execCtrl?.retryGrantId) {
      return { ok: true, simulated: true, res: { msgId: `sim_zalo_vid_${gate.traceId}` } };
    }
    const vidFileCheck = verifyLocalFilesMatchSnapshot(
      gate.snapshot,
      [opts.videoPath, ...(opts.thumbPath ? [opts.thumbPath] : [])],
    );
    if (!vidFileCheck.ok) {
      throw new Error(`Chặn gửi video Zalo (APPROVAL_VERSION_MISMATCH): ${vidFileCheck.reason}`);
    }

    const approvalDigest = computeExecutionSnapshotDigest(gate.snapshot);
    const companyId = gate.companyId || config.defaultCompanyId;
    const businessRunKey =
      execCtrl?.businessRunKey ||
      (opts.policyContext?.entityId
        ? `${opts.policyContext.entityType || 'zalo_vid'}:${opts.policyContext.entityId}:to:${threadId}`
        : `zalo_vid:${threadId}:${approvalDigest.slice(0, 16)}`);
    const effectiveQuota = mergeStrictQuotaRules(
      gate.accountActionDailyLimit !== undefined
        ? {
            accountActionKey: gate.accountActionKey,
            accountActionDailyLimit: gate.accountActionDailyLimit,
          }
        : undefined,
      execCtrl?.quota,
    );
    const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';

    return runControlledExternalExecution<{ ok: true; res: unknown }>({
      companyId,
      action,
      channel: 'zalo',
      senderAccountId: accountId,
      targetId: threadId,
      taskId: execCtrl?.taskId ?? null,
      approvalId: opts.policyContext?.approvalId ?? null,
      approvalDigest,
      entityType: opts.policyContext?.entityType || 'zalo_video',
      entityId: opts.policyContext?.entityId || '',
      businessRunKey,
      workerId: execCtrl?.workerId || 'zalo-service',
      leaseTtlMs: execCtrl?.leaseTtlMs,
      quota: effectiveQuota,
      retryGrantId: execCtrl?.retryGrantId,
      retryGrantToken: execCtrl?.retryGrantToken,
      allowAuthorizedRetry: execCtrl?.allowAuthorizedRetry,
      executionModeOverride: gate.simulated && !execCtrl?.adapterOverride ? 'simulated' : undefined,
      emergencyStopStateOverride: isTestEnv ? opts.policyContext?.emergencyStopStateOverride : undefined,
      reverifyBeforeSend: (slotRec, slotAuth) =>
        this.reverifyZaloLiveBeforeSend({
          accountId,
          companyId,
          approvalId: opts.policyContext?.approvalId,
          currentSnapshot: gate.snapshot,
          accountActionKey: gate.accountActionKey,
          entityType: opts.policyContext?.entityType,
          entityId: opts.policyContext?.entityId,
          hasApprovedOverride: Boolean(opts.policyContext?.approvedRecordOverride),
          hasVerifiedAccountOverride: opts.policyContext?.verifiedAccountOverride !== undefined,
          callerQuota: execCtrl?.quota,
          slotRecord: slotRec,
          slotAuth,
        }),
      fromCachedResult: (cached) => ({ ok: true as const, res: cached.res ?? cached }),
      toSuccessMeta: (out) => ({ payload: { ok: true, res: out.res ?? {} } }),
      execute: async ({ markOutboundCrossed, verifyDispatchFence }) => {
        if (gate.simulated && !execCtrl?.adapterOverride) {
          return { ok: true as const, res: { msgId: `sim_zalo_vid_${gate.traceId}` } };
        }
        if (execCtrl?.adapterOverride) {
          const res = await execCtrl.adapterOverride();
          return { ok: true as const, res };
        }
        let api = this.getSession(accountId);
        if (!api) {
          await this.restoreSession(accountId);
          api = this.getSession(accountId);
        }
        if (!api) throw new Error('Tài khoản Zalo chưa kết nối hoặc phiên đã hết hạn.');
        if (typeof api.uploadAttachment !== 'function' || typeof api.sendVideo !== 'function') {
          throw new Error('Phiên bản Zalo hiện tại chưa hỗ trợ gửi video.');
        }
        const cleanThreadId = String(threadId).replace(/^(group_|friend_|peer_)/, '').trim();
        const tType = opts.isGroup ? ThreadType.Group : ThreadType.User;

        const cacheKey = `${accountId}|${opts.videoPath}`;
        let cached = this.videoUploadCache.get(cacheKey);
        if (!cached) {
          // H04: Full live final fence before stage 1 upload, then mark outbound crossed!
          await verifyDispatchFence();
          markOutboundCrossed();
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const up: any[] = await api.uploadAttachment([opts.videoPath], cleanThreadId, tType);
          const videoUrl = up?.find((u) => u?.fileType === 'video')?.fileUrl || up?.[0]?.fileUrl;
          if (!videoUrl) throw new Error('Tải video lên Zalo thất bại.');
          let thumbnailUrl = '';
          if (opts.thumbPath && fs.existsSync(opts.thumbPath)) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const th: any[] = await api.uploadAttachment([opts.thumbPath], cleanThreadId, tType);
            thumbnailUrl = th?.[0]?.hdUrl || th?.[0]?.normalUrl || th?.[0]?.thumbUrl || '';
          }
          cached = { videoUrl, thumbnailUrl: thumbnailUrl || videoUrl };
          this.videoUploadCache.set(cacheKey, cached);
        }

        // B08.3 (G04): Re-fence multi-stage boundary right before final sendVideo dispatch!
        // Because `uploadAttachment` already crossed the outbound boundary, pass `priorOutboundStepSent: true`
        // so any fence trip holds `unknown_result` (NEVER marks failed_no_side_effect or refunds quota!).
        await verifyDispatchFence({ priorOutboundStepSent: true });

        try {
          const res = await Promise.race([
            api.sendVideo(
              {
                msg: opts.msg || undefined,
                videoUrl: cached.videoUrl,
                thumbnailUrl: cached.thumbnailUrl,
                duration: opts.duration || undefined,
                width: opts.width || undefined,
                height: opts.height || undefined,
              },
              cleanThreadId,
              tType
            ),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Quá thời gian gửi video Zalo (60s)')), 60_000)),
          ]);
          return { ok: true as const, res };
        } catch (err) {
          this.videoUploadCache.delete(cacheKey);
          await this.handlePossibleRestriction(accountId, err);
          throw err;
        }
      },
    });
  }

  async sendFriendRequest(
    accountId: string,
    params: {
      phone?: string;
      userId?: string;
      message: string;
      displayName?: string;
      policyContext?: {
        entryPoint?: PolicyEntryPoint;
        subject?: ServerVerifiedSubject | null;
        approvalStatus?: 'none' | 'pending' | 'approved' | 'rejected' | 'changes_requested';
        approvalId?: string | null;
        requiresApproval?: boolean;
        entityType?: string;
        entityId?: string;
        scheduledAt?: string | null;
        approvedRecordOverride?: StoredApprovalRecord | null;
        enforceVersionBinding?: boolean;
        emergencyStopStateOverride?: EmergencyStopState;
        verifiedAccountOverride?: { id: string; company_id: string; status: string } | null;
        policyOverride?: EnvironmentPolicy;
        livePermissionLookup?: () => { revoked?: boolean; allowedTools?: string[]; emergencyStopActive?: boolean };
        executionControl?: {
          businessRunKey?: string;
          workerId?: string;
          leaseTtlMs?: number;
          taskId?: string | null;
          quota?: ExecutionQuotaRules;
          retryGrantId?: string;
          retryGrantToken?: string;
          allowAuthorizedRetry?: boolean;
          adapterOverride?: () => Promise<unknown>;
        };
      };
    }
  ) {
    const targetId = params.userId || params.phone || '';
    const gate = await this.enforceZaloSdkPolicy({
      action: 'zalo.friend_request',
      accountId,
      targetId,
      contentText: params.message || '',
      mediaRefs: [],
      ...params.policyContext,
    });
    const execCtrl = params.policyContext?.executionControl;
    if (gate.simulated && !execCtrl?.adapterOverride && !execCtrl?.retryGrantId) {
      return {
        ok: true,
        outcome: 'sent' as const,
        alreadyFriends: false,
        uid: params.userId || `sim_uid_${gate.traceId}`,
        displayName: params.displayName || 'Simulated Contact',
        simulated: true,
        res: { traceId: gate.traceId },
      };
    }

    const approvalDigest = computeExecutionSnapshotDigest(gate.snapshot);
    const companyId = gate.companyId || config.defaultCompanyId;
    const businessRunKey =
      execCtrl?.businessRunKey ||
      (params.policyContext?.entityId
        ? `${params.policyContext.entityType || 'zalo_fr'}:${params.policyContext.entityId}:to:${targetId}`
        : `zalo_fr:${targetId}`);
    const effectiveQuota = mergeStrictQuotaRules(
      gate.accountActionDailyLimit !== undefined
        ? {
            accountActionKey: gate.accountActionKey,
            accountActionDailyLimit: gate.accountActionDailyLimit,
          }
        : undefined,
      execCtrl?.quota,
    );
    const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';

    type Outcome = 'sent' | 'already_friends' | 'accepted';
    type FriendReqOut = {
      ok: boolean;
      outcome: Outcome;
      alreadyFriends: boolean;
      uid: string;
      displayName: string;
      res?: unknown;
    };

    return runControlledExternalExecution<FriendReqOut>({
      companyId,
      action: 'zalo.friend_request',
      channel: 'zalo',
      senderAccountId: accountId,
      targetId,
      taskId: execCtrl?.taskId ?? null,
      approvalId: params.policyContext?.approvalId ?? null,
      approvalDigest,
      entityType: params.policyContext?.entityType || 'zalo_friend_request',
      entityId: params.policyContext?.entityId || '',
      businessRunKey,
      workerId: execCtrl?.workerId || 'zalo-service',
      leaseTtlMs: execCtrl?.leaseTtlMs,
      quota: effectiveQuota,
      retryGrantId: execCtrl?.retryGrantId,
      retryGrantToken: execCtrl?.retryGrantToken,
      allowAuthorizedRetry: execCtrl?.allowAuthorizedRetry,
      executionModeOverride: gate.simulated && !execCtrl?.adapterOverride ? 'simulated' : undefined,
      retryContext: {
        userId: params.userId || '',
        phone: params.phone || '',
        message: params.message || '',
        displayName: params.displayName || '',
        action: 'zalo.friend_request',
      },
      emergencyStopStateOverride: isTestEnv ? params.policyContext?.emergencyStopStateOverride : undefined,
      reverifyBeforeSend: (slotRec, slotAuth) =>
        this.reverifyZaloLiveBeforeSend({
          accountId,
          companyId,
          approvalId: params.policyContext?.approvalId,
          currentSnapshot: gate.snapshot,
          accountActionKey: gate.accountActionKey,
          entityType: params.policyContext?.entityType,
          entityId: params.policyContext?.entityId,
          hasApprovedOverride: Boolean(params.policyContext?.approvedRecordOverride),
          hasVerifiedAccountOverride: params.policyContext?.verifiedAccountOverride !== undefined,
          callerQuota: execCtrl?.quota,
          slotRecord: slotRec,
          slotAuth,
        }),
      fromCachedResult: (cached) => ({
        ok: true,
        outcome: (cached.outcome as Outcome) || 'sent',
        alreadyFriends: Boolean(cached.alreadyFriends),
        uid: String(cached.uid || targetId),
        displayName: String(cached.displayName || params.displayName || ''),
        res: cached.res,
      }),
      toSuccessMeta: (o) => ({
        externalId: o.uid,
        payload: o as unknown as Record<string, unknown>,
      }),
      execute: async () => {
        if (gate.simulated && !execCtrl?.adapterOverride) {
          return {
            ok: true,
            outcome: 'sent' as const,
            alreadyFriends: false,
            uid: params.userId || `sim_uid_${gate.traceId}`,
            displayName: params.displayName || 'Simulated Contact',
            res: { traceId: gate.traceId },
          };
        }
        if (execCtrl?.adapterOverride) {
          const res = await execCtrl.adapterOverride();
          return {
            ok: true,
            outcome: 'sent' as const,
            alreadyFriends: false,
            uid: params.userId || targetId,
            displayName: params.displayName || '',
            res,
          };
        }
        let api = this.getSession(accountId);
        if (!api) {
          await this.restoreSession(accountId);
          api = this.getSession(accountId);
        }
        if (!api) throw new Error('Tài khoản Zalo chưa kết nối hoặc phiên đã hết hạn.');

        let uid = params.userId || '';
        let resolvedName = params.displayName || '';
        if (!uid && params.phone) {
          const found = await this.findUserByPhone(accountId, params.phone);
          uid = found.uid;
          resolvedName = resolvedName || found.displayName;
        }
        if (!uid) throw new Error('Không xác định được UID Zalo người nhận.');

        const msg = personalizeZaloMessage(params.message || 'Chào {ten}, mình kết nối Zalo nhé!', resolvedName).slice(
          0,
          150
        );

        const out = (outcome: Outcome, res?: unknown): FriendReqOut => ({
          ok: true,
          outcome,
          alreadyFriends: outcome !== 'sent',
          uid,
          displayName: resolvedName,
          res,
        });
        try {
          const res = await api.sendFriendRequest(msg, String(uid));
          return out('sent', res);
        } catch (err: unknown) {
          const e = err as { code?: number; message?: string };
          if (e?.code === 225) return out('already_friends');
          if (e?.code === 222) return out('accepted');
          if (e?.code === 215) {
            throw new Error('Người nhận đã chặn hoặc không nhận lời mời kết bạn (Zalo mã 215).');
          }
          await this.handlePossibleRestriction(accountId, err);
          if (e?.code) {
            throw new Error(`Zalo từ chối lời mời kết bạn (mã ${e.code}): ${e.message || 'không rõ lý do'}`);
          }
          throw err;
        }
      },
    });
  }

  private static runWithTimeout<T>(promise: Promise<T>, ms: number, label = 'Zalo API'): Promise<T> {
    return Promise.race([
      promise,
      new Promise<T>((_, reject) =>
        setTimeout(() => reject(new Error(`Quá thời gian ${label} (${Math.round(ms / 1000)}s)`)), ms)
      ),
    ]);
  }

  /** Chuẩn hóa đường link tham gia nhóm Zalo (https://zalo.me/g/...) */
  static normalizeGroupLink(raw: string): string {
    const m = String(raw || '')
      .trim()
      .match(/https?:\/\/(?:www\.)?zalo\.me\/g\/[a-zA-Z0-9_-]+/i);
    if (!m) return '';
    return m[0].replace(/^http:\/\//i, 'https://');
  }

  /** Kiểm tra nhanh danh sách link nhóm Zalo bằng getGroupLinkInfo (trả tên nhóm, số TV, hợp lệ/lỗi). */
  async previewGroupLinks(accountId: string | null, rawLinks: string[]) {
    let targetAccountId = accountId || '';
    if (!targetAccountId) {
      const accounts = await zaloRepo.listAccounts();
      const online = accounts.find((a) => a.status === 'active' && a.enabled) || accounts.find((a) => a.enabled);
      targetAccountId = online?.id || '';
    }
    if (!targetAccountId) {
      throw new Error('Cần ít nhất 1 tài khoản Zalo đang hoạt động để kiểm tra liên kết nhóm.');
    }
    let api = this.getSession(targetAccountId);
    if (!api) {
      await this.restoreSession(targetAccountId);
      api = this.getSession(targetAccountId);
    }
    if (!api) throw new Error('Tài khoản Zalo chưa kết nối hoặc phiên đã hết hạn.');

    const uniqueLinks: string[] = [];
    const seen = new Set<string>();
    for (const raw of rawLinks) {
      const clean = ZaloPersonalService.normalizeGroupLink(raw);
      if (clean && !seen.has(clean.toLowerCase())) {
        seen.add(clean.toLowerCase());
        uniqueLinks.push(clean);
      }
      if (uniqueLinks.length >= 30) break;
    }

    const existingGroups = await zaloRepo.listGroups(targetAccountId).catch(() => []);
    const existingIds = new Set(existingGroups.map((g) => String(g.group_id)));

    const results: Array<{
      link: string;
      valid: boolean;
      group_id: string | null;
      name: string;
      total_member: number;
      avatar: string | null;
      already_member: boolean;
      error?: string;
    }> = [];

    for (const link of uniqueLinks) {
      try {
        if (typeof api.getGroupLinkInfo !== 'function') {
          results.push({
            link,
            valid: true,
            group_id: null,
            name: link.replace(/^https?:\/\/(?:www\.)?zalo\.me\/g\//i, 'Nhóm '),
            total_member: 0,
            avatar: null,
            already_member: false,
          });
          continue;
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const info: any = await ZaloPersonalService.runWithTimeout(
          api.getGroupLinkInfo({ link, memberPage: 1 }),
          10_000,
          'kiểm tra link nhóm'
        );
        const gid = info?.groupId ? String(info.groupId) : null;
        const name = String(info?.name || '').trim() || link.replace(/^https?:\/\/(?:www\.)?zalo\.me\/g\//i, 'Nhóm ');
        const total = Number(info?.totalMember) || 0;
        const avatar = info?.avt ? String(info.avt) : info?.fullAvt ? String(info.fullAvt) : null;
        results.push({
          link,
          valid: true,
          group_id: gid,
          name,
          total_member: total,
          avatar,
          already_member: Boolean(gid && existingIds.has(gid)),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        results.push({
          link,
          valid: false,
          group_id: null,
          name: link.replace(/^https?:\/\/(?:www\.)?zalo\.me\/g\//i, 'Nhóm '),
          total_member: 0,
          avatar: null,
          already_member: false,
          error: msg.slice(0, 160),
        });
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    return results;
  }

  /** Lấy link mời nhóm (nếu đang bật) từ các nhóm mà 1 tài khoản Zalo đang tham gia. */
  async fetchGroupInviteLinks(accountId: string, groupIds: string[]) {
    let api = this.getSession(accountId);
    if (!api) {
      await this.restoreSession(accountId);
      api = this.getSession(accountId);
    }
    if (!api) throw new Error('Tài khoản Zalo chưa kết nối hoặc phiên đã hết hạn.');
    if (typeof api.getGroupLinkDetail !== 'function') {
      throw new Error('Phiên Zalo hiện tại chưa hỗ trợ đọc link mời nhóm.');
    }

    const out: Array<{ group_id: string; link: string | null; enabled: boolean; error?: string }> = [];
    for (const gid of groupIds.slice(0, 30)) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const detail: any = await ZaloPersonalService.runWithTimeout(
          api.getGroupLinkDetail(String(gid)),
          8_000,
          'lấy link mời nhóm'
        );
        const enabled = Number(detail?.enabled) === 1;
        const link = enabled && detail?.link ? ZaloPersonalService.normalizeGroupLink(String(detail.link)) : null;
        out.push({ group_id: String(gid), link, enabled });
      } catch (err) {
        out.push({
          group_id: String(gid),
          link: null,
          enabled: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    return out;
  }

  /** Tham gia nhóm Zalo qua đường link https://zalo.me/g/... */
  async joinGroupByLink(
    accountId: string,
    rawLink: string,
    fallbackName?: string
  ): Promise<{
    ok: boolean;
    outcome: 'joined' | 'pending_approval' | 'already_member';
    group_id: string | null;
    group_name: string;
    total_members: number;
    avatar: string | null;
    note: string;
  }> {
    const cleanLink = ZaloPersonalService.normalizeGroupLink(rawLink);
    if (!cleanLink) {
      throw new Error('Liên kết nhóm Zalo không hợp lệ (cần dạng https://zalo.me/g/...).');
    }

    let api = this.getSession(accountId);
    if (!api) {
      await this.restoreSession(accountId);
      api = this.getSession(accountId);
    }
    if (!api) throw new Error('Tài khoản Zalo chưa kết nối hoặc phiên đã hết hạn.');
    if (typeof api.joinGroupLink !== 'function') {
      throw new Error('Phiên Zalo hiện tại chưa hỗ trợ hàm tham gia nhóm qua link.');
    }

    // 1. Soi thông tin nhóm trước (nếu được) để lấy groupId + tên + ảnh + chống tham gia trùng
    let groupId: string | null = null;
    let groupName = (fallbackName || '').trim() || cleanLink.replace(/^https?:\/\/(?:www\.)?zalo\.me\/g\//i, 'Nhóm ');
    let totalMembers = 0;
    let avatar: string | null = null;

    if (typeof api.getGroupLinkInfo === 'function') {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const info: any = await ZaloPersonalService.runWithTimeout(
          api.getGroupLinkInfo({ link: cleanLink, memberPage: 1 }),
          10_000,
          'đọc thông tin nhóm'
        );
        if (info?.groupId) groupId = String(info.groupId);
        if (info?.name) groupName = String(info.name).trim() || groupName;
        totalMembers = Number(info?.totalMember) || 0;
        avatar = info?.avt ? String(info.avt) : info?.fullAvt ? String(info.fullAvt) : null;
      } catch {
        // Bỏ qua lỗi soi trước; bước joinGroupLink bên dưới sẽ trả kết quả chính xác
      }
    }

    // Kiểm tra xem tài khoản đã có trong nhóm này chưa
    if (groupId) {
      const existing = await zaloRepo.listGroups(accountId).catch(() => []);
      if (existing.some((g) => String(g.group_id) === groupId)) {
        return {
          ok: true,
          outcome: 'already_member',
          group_id: groupId,
          group_name: groupName,
          total_members: totalMembers,
          avatar,
          note: 'Tài khoản đã là thành viên của nhóm này từ trước.',
        };
      }
    }

    // 2. Gửi lệnh tham gia nhóm qua link
    try {
      await ZaloPersonalService.runWithTimeout(api.joinGroupLink(cleanLink), 20_000, 'tham gia nhóm');
      if (groupId) {
        await zaloRepo
          .upsertGroups(accountId, [
            {
              group_id: groupId,
              group_name: groupName,
              avatar,
              total_members: totalMembers,
            },
          ])
          .catch(() => undefined);
      }
      return {
        ok: true,
        outcome: 'joined',
        group_id: groupId,
        group_name: groupName,
        total_members: totalMembers,
        avatar,
        note: 'Đã tham gia nhóm thành công và đồng bộ vào danh sách nhóm.',
      };
    } catch (err: unknown) {
      const e = err as { code?: number; message?: string };
      const msg = String(e?.message || err || '');
      const msgLower = msg.toLowerCase();

      // Đã là thành viên (Zalo mã 178 / 1012 hoặc message tương ứng)
      if (
        e?.code === 178 ||
        msgLower.includes('already') ||
        msgLower.includes('đã tham gia') ||
        msgLower.includes('đã là thành viên')
      ) {
        if (groupId) {
          await zaloRepo
            .upsertGroups(accountId, [
              {
                group_id: groupId,
                group_name: groupName,
                avatar,
                total_members: totalMembers,
              },
            ])
            .catch(() => undefined);
        }
        return {
          ok: true,
          outcome: 'already_member',
          group_id: groupId,
          group_name: groupName,
          total_members: totalMembers,
          avatar,
          note: 'Tài khoản đã ở trong nhóm này từ trước.',
        };
      }

      // Nhóm yêu cầu trưởng/phó nhóm phê duyệt (Zalo mã 240 / 1022 / pending approval)
      if (
        e?.code === 240 ||
        e?.code === 1022 ||
        msgLower.includes('duyệt') ||
        msgLower.includes('approval') ||
        msgLower.includes('pending') ||
        msgLower.includes('request')
      ) {
        return {
          ok: true,
          outcome: 'pending_approval',
          group_id: groupId,
          group_name: groupName,
          total_members: totalMembers,
          avatar,
          note: 'Đã gửi yêu cầu tham gia — đang chờ trưởng/phó nhóm duyệt.',
        };
      }

      await this.handlePossibleRestriction(accountId, err);
      if (e?.code) {
        throw new Error(`Zalo từ chối tham gia nhóm (mã ${e.code}): ${msg || 'link hết hạn hoặc nhóm đã khóa link'}`);
      }
      throw err;
    }
  }
}

export const zaloPersonalService = new ZaloPersonalService();
