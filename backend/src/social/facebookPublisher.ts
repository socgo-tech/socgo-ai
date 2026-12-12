/**
 * Tự đăng bài lên Facebook Page qua Graph API chính thức.
 * - Kết nối: mã truy cập Page (hoặc mã người dùng -> lấy mã của từng Page quản lý).
 * - Bộ đăng: mỗi 30 giây tìm bài Facebook đã duyệt (scheduled) đến giờ -> đăng -> lưu link/ lỗi.
 * - Cập nhật lượt thích/bình luận/chia sẻ của bài đã đăng mỗi 30 phút.
 * Nhóm Facebook & trang cá nhân: Facebook không cho đăng qua API (từ 4/2024) -> đăng tay.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { decryptSessionData } from '../zalo/crypto.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { socialRepo } from './socialRepo.js';
import type { SocialAccount, SocialPost } from './types.js';
import { isEmergencyStopActive } from '../emergency/emergencyService.js';

const GRAPH = 'https://graph.facebook.com/v21.0';
const GRAPH_VIDEO = 'https://graph-video.facebook.com/v21.0';
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.avi', '.webm']);

export class FacebookApiError extends Error {
  code?: number;
  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
  }
}

/** Dịch lỗi Graph API thường gặp sang tiếng Việt dễ hiểu. */
function explainGraphError(err: { message?: string; code?: number; error_subcode?: number; type?: string }): string {
  const code = err.code;
  if (code === 190) return 'Mã truy cập Page đã hết hạn hoặc bị thu hồi. Vào Kênh Facebook > Fanpage, bấm "Kết nối lại" và dán mã mới.';
  if (code === 10 || code === 200 || code === 3)
    return 'Ứng dụng Facebook chưa có quyền đăng bài cho Page (cần quyền pages_manage_posts, pages_read_engagement).';
  if (code === 368) return 'Facebook tạm chặn đăng bài vì nghi spam. Giảm số bài/ngày và thử lại sau.';
  if (code === 4 || code === 17 || code === 32 || code === 613) return 'Đăng quá nhanh, Facebook giới hạn tạm thời. Hệ thống sẽ thử lại sau.';
  if (code === 100) return `Dữ liệu bài đăng không hợp lệ: ${err.message || ''}`.trim();
  return err.message || 'Facebook báo lỗi không rõ.';
}

async function graphRequest<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(120_000) });
  } catch (err) {
    // Lỗi mạng/timeout: không chắc Facebook đã nhận hay chưa -> báo rõ để người dùng kiểm tra Page rồi bấm Đăng lại
    throw new FacebookApiError(
      `Không kết nối được tới Facebook (${err instanceof Error ? err.message : 'lỗi mạng'}). Kiểm tra Page xem bài đã lên chưa, nếu chưa thì bấm Đăng lại.`,
      -1
    );
  }
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // không phải JSON
  }
  if (!res.ok || json?.error) {
    const e = json?.error || { message: `HTTP ${res.status}` };
    throw new FacebookApiError(explainGraphError(e), e.code);
  }
  return json as T;
}

function getToken(acc: SocialAccount): string {
  const raw = decryptSessionData(acc.encrypted_credentials);
  if (!raw) throw new FacebookApiError('Page chưa có mã truy cập. Bấm "Kết nối Page" để dán mã.', 190);
  try {
    const parsed = JSON.parse(raw) as { token?: string };
    if (parsed.token) return parsed.token;
  } catch {
    // ignore
  }
  throw new FacebookApiError('Mã truy cập Page bị hỏng. Hãy kết nối lại Page.', 190);
}

export interface FacebookPageInfo {
  id: string;
  name: string;
  access_token: string;
  avatar: string | null;
  followers: number;
  link: string;
}

/**
 * Nhận mã người dùng hoặc mã Page -> trả danh sách Page kèm mã Page.
 * Mã người dùng: lấy tất cả Page người đó quản lý (/me/accounts).
 * Mã Page: /me chính là Page.
 */
export async function resolvePagesFromToken(token: string): Promise<FacebookPageInfo[]> {
  const t = encodeURIComponent(token.trim());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const me: any = await graphRequest(`${GRAPH}/me?fields=id,name&access_token=${t}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let accounts: any = null;
  try {
    accounts = await graphRequest(
      `${GRAPH}/me/accounts?fields=id,name,access_token,link,followers_count,fan_count,picture{url}&limit=100&access_token=${t}`
    );
  } catch {
    accounts = null; // mã Page không gọi được /me/accounts
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const list: any[] = Array.isArray(accounts?.data) ? accounts.data : [];
  if (list.length > 0) {
    return list
      .filter((p) => p?.access_token)
      .map((p) => ({
        id: String(p.id),
        name: String(p.name || 'Fanpage'),
        access_token: String(p.access_token),
        avatar: p?.picture?.data?.url || null,
        followers: Number(p.followers_count ?? p.fan_count ?? 0) || 0,
        link: p.link || `https://facebook.com/${p.id}`,
      }));
  }
  // Coi là mã Page
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const page: any = await graphRequest(
    `${GRAPH}/${encodeURIComponent(me.id)}?fields=id,name,link,followers_count,fan_count,picture{url}&access_token=${t}`
  ).catch(() => me);
  return [
    {
      id: String(page.id || me.id),
      name: String(page.name || me.name || 'Fanpage'),
      access_token: token.trim(),
      avatar: page?.picture?.data?.url || null,
      followers: Number(page.followers_count ?? page.fan_count ?? 0) || 0,
      link: page.link || `https://facebook.com/${me.id}`,
    },
  ];
}

/** Đổi đường dẫn media trong app -> tệp trên đĩa (hoặc giữ nguyên URL công khai). */
export function resolveMedia(ref: string): { file?: string; url?: string } {
  const r = String(ref || '').trim();
  if (/^https?:\/\//i.test(r)) return { url: r };
  const clean = r.split('?')[0];
  const candidates: string[] = [];
  const m1 = /^\/?api\/social-media\/(.+)$/.exec(clean);
  if (m1) candidates.push(path.join(config.uploadsDir, 'social', m1[1]));
  const m2 = /^\/?api\/zalo-media\/(.+)$/.exec(clean);
  if (m2) candidates.push(path.join(config.uploadsDir, 'zalo', m2[1]));
  const m3 = /^\/?(?:api\/)?uploads\/(.+)$/.exec(clean);
  if (m3) candidates.push(path.join(config.uploadsDir, m3[1]));
  candidates.push(path.resolve(config.repoRootDir, clean.replace(/^\/+/, '')));
  const roots = [path.resolve(config.uploadsDir), path.resolve(config.repoRootDir)];
  for (const c of candidates) {
    const abs = path.resolve(c);
    if (!roots.some((root) => abs.startsWith(root + path.sep))) continue;
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return { file: abs };
  }
  return {};
}

function fileBlob(file: string): Blob {
  return new Blob([fs.readFileSync(file)]);
}

export function buildMessage(post: SocialPost): string {
  const tags = (post.hashtags || [])
    .map((h) => h.trim())
    .filter(Boolean)
    .map((h) => (h.startsWith('#') ? h : `#${h.replace(/\s+/g, '')}`));
  const caption = (post.caption || '').trim() || post.title;
  const missing = tags.filter((t) => !caption.includes(t));
  return missing.length ? `${caption}\n\n${missing.join(' ')}` : caption;
}

/** Đăng 1 bài lên Page. Trả về id bài + link. */
export async function publishToPage(acc: SocialAccount, post: SocialPost): Promise<{ id: string; url: string }> {
  const token = getToken(acc);
  const pageId = acc.platform_account_id;
  if (!pageId) throw new FacebookApiError('Page chưa có ID. Hãy kết nối lại Page.');
  const message = buildMessage(post);
  const media = (post.media_urls || []).map((m) => ({ ref: m, ...resolveMedia(m) }));
  const missing = media.filter((m) => !m.file && !m.url);
  if (missing.length > 0) throw new FacebookApiError(`Không tìm thấy tệp đính kèm: ${missing.map((m) => m.ref).join(', ')}`);
  const isVideo = (m: { ref: string }) => VIDEO_EXT.has(path.extname(m.ref.split('?')[0]).toLowerCase());
  const videos = media.filter(isVideo);
  const images = media.filter((m) => !isVideo(m));

  // Video (hoặc Reel): đăng video đầu tiên kèm mô tả
  if (videos.length > 0) {
    const v = videos[0];
    const fd = new FormData();
    fd.set('access_token', token);
    fd.set('description', message);
    if (post.title) fd.set('title', post.title.slice(0, 250));
    if (v.file) fd.set('source', fileBlob(v.file), path.basename(v.file));
    else fd.set('file_url', v.url as string);
    const out = await graphRequest<{ id: string }>(`${GRAPH_VIDEO}/${pageId}/videos`, { method: 'POST', body: fd });
    return { id: out.id, url: `https://www.facebook.com/${pageId}/videos/${out.id}` };
  }

  // 1 ảnh: đăng ảnh kèm chú thích
  if (images.length === 1) {
    const img = images[0];
    const fd = new FormData();
    fd.set('access_token', token);
    fd.set('caption', message);
    if (img.file) fd.set('source', fileBlob(img.file), path.basename(img.file));
    else fd.set('url', img.url as string);
    const out = await graphRequest<{ id: string; post_id?: string }>(`${GRAPH}/${pageId}/photos`, { method: 'POST', body: fd });
    const pid = out.post_id || out.id;
    return { id: pid, url: `https://www.facebook.com/${pid}` };
  }

  // Nhiều ảnh: tải từng ảnh (chưa công khai) rồi gộp vào 1 bài
  const attached: string[] = [];
  for (const img of images.slice(0, 10)) {
    const fd = new FormData();
    fd.set('access_token', token);
    fd.set('published', 'false');
    if (img.file) fd.set('source', fileBlob(img.file), path.basename(img.file));
    else fd.set('url', img.url as string);
    const out = await graphRequest<{ id: string }>(`${GRAPH}/${pageId}/photos`, { method: 'POST', body: fd });
    attached.push(out.id);
  }
  const body = new URLSearchParams({ access_token: token, message });
  attached.forEach((id, i) => body.set(`attached_media[${i}]`, JSON.stringify({ media_fbid: id })));
  const out = await graphRequest<{ id: string }>(`${GRAPH}/${pageId}/feed`, { method: 'POST', body });
  return { id: out.id, url: `https://www.facebook.com/${out.id}` };
}

let ticking = false;
let lastStatsAt = 0;

function isAutoPage(acc: SocialAccount | undefined): acc is SocialAccount {
  return Boolean(
    acc &&
      acc.platform === 'facebook' &&
      acc.account_type === 'page' &&
      acc.connection_mode === 'api_token' &&
      acc.encrypted_credentials &&
      acc.enabled
  );
}

async function publishDuePosts(): Promise<void> {
  if (await isEmergencyStopActive()) return;
  const [posts, accounts] = await Promise.all([socialRepo.listPosts('facebook'), socialRepo.listAccounts('facebook')]);
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const now = Date.now();
  const today = new Date(now + 7 * 3600_000).toISOString().slice(0, 10);
  const due = posts
    .filter((p) => p.status === 'scheduled' && (!p.scheduled_at || new Date(p.scheduled_at).getTime() <= now))
    .filter((p) => isAutoPage(p.account_id ? accMap.get(p.account_id) : undefined))
    .sort((a, b) => new Date(a.scheduled_at || a.created_at).getTime() - new Date(b.scheduled_at || b.created_at).getTime());

  for (const post of due.slice(0, 3)) {
    const acc = accMap.get(post.account_id as string) as SocialAccount;
    const postedToday = acc.last_posted_date === today ? acc.posted_today : 0;
    if (postedToday >= acc.daily_post_limit) continue; // hết hạn mức hôm nay -> để mai
    await socialRepo.updatePost(post.id, { status: 'publishing', error_msg: '' });
    broadcastRealtime('social_posts', 'UPDATE', post.id);
    try {
      const out = await publishToPage(acc, post);
      await socialRepo.updatePost(post.id, {
        status: 'published',
        published_at: new Date().toISOString(),
        published_url: out.url,
        error_msg: '',
      });
      const updatedAcc = await socialRepo.updateAccount(acc.id, {
        posted_today: postedToday + 1,
        last_posted_date: today,
        status: 'active',
      });
      accMap.set(acc.id, updatedAcc);
      logInfo(`Đã đăng bài ${post.code} lên Page ${acc.name}`, { url: out.url });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code = err instanceof FacebookApiError ? err.code : undefined;
      const retryLater = code === 4 || code === 17 || code === 32 || code === 613;
      await socialRepo.updatePost(post.id, {
        status: retryLater ? 'scheduled' : 'failed',
        error_msg: msg,
        ...(retryLater ? { scheduled_at: new Date(Date.now() + 15 * 60_000).toISOString() } : {}),
      });
      if (code === 190) await socialRepo.updateAccount(acc.id, { status: 'needs_auth' }).catch(() => undefined);
      logWarn(`Đăng bài ${post.code} lên Page ${acc.name} thất bại`, { err: msg });
    }
    broadcastRealtime('social_posts', 'UPDATE', post.id);
    broadcastRealtime('social_accounts', 'UPDATE', acc.id);
  }
}

/** Cập nhật lượt thích / bình luận / chia sẻ của 30 bài gần nhất đã đăng. */
async function refreshStats(): Promise<void> {
  const [posts, accounts] = await Promise.all([socialRepo.listPosts('facebook'), socialRepo.listAccounts('facebook')]);
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const published = posts
    .filter((p) => p.status === 'published' && p.published_url && p.account_id)
    .slice(0, 30);
  for (const p of published) {
    const acc = accMap.get(p.account_id as string);
    if (!isAutoPage(acc)) continue;
    const m = /facebook\.com\/(?:[^/]+\/videos\/)?([\d_]+)/.exec(p.published_url);
    if (!m) continue;
    try {
      const token = getToken(acc);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d: any = await graphRequest(
        `${GRAPH}/${m[1]}?fields=likes.summary(true).limit(0),comments.summary(true).limit(0),shares&access_token=${encodeURIComponent(token)}`
      );
      await socialRepo.updatePost(p.id, {
        likes_count: Number(d?.likes?.summary?.total_count) || 0,
        comments_count: Number(d?.comments?.summary?.total_count) || 0,
        shares_count: Number(d?.shares?.count) || 0,
      });
    } catch {
      // bỏ qua: bài video có thể không hỗ trợ trường shares
    }
  }
  broadcastRealtime('social_posts', 'UPDATE');
}

export function startFacebookPublisher(): void {
  const tick = async () => {
    if (ticking) return;
    ticking = true;
    try {
      await publishDuePosts();
      if (Date.now() - lastStatsAt > 30 * 60_000) {
        lastStatsAt = Date.now();
        await refreshStats();
      }
    } catch (err) {
      logWarn('Bộ tự đăng Facebook lỗi', { err: String(err) });
    } finally {
      ticking = false;
    }
  };
  setInterval(() => void tick(), 30_000);
  setTimeout(() => void tick(), 15_000);
  logInfo('Bộ tự đăng Facebook Page đã chạy (30 giây/lần).');
}
