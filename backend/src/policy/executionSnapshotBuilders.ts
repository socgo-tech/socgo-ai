/**
 * SOCGO AI CEO 2.0 — Step 07.2/48 (R01 & R05):
 * Shared Canonical Execution Snapshot Builders
 *
 * Used identically across Router -> Approval -> Scheduler -> Adapter -> Browser Worker so that:
 * - Multi-recipient, multi-account, multi-step Email campaigns generate a Parent snapshot + exact
 *   child payloads for EVERY (step x account x recipient) combination.
 * - Multi-recipient, multi-account, multi-part Zalo campaigns generate a Parent snapshot + exact
 *   child payloads for EVERY (account x target x personalized part / media / friend request).
 * - Multi-platform Social posts (Facebook API Page, Facebook Browser groups, YouTube, TikTok)
 *   generate a Parent snapshot + exact child payloads for EVERY platform and EVERY Browser group URL.
 * - Every valid execution matches its pre-approved child digest 100% bit-for-bit, while ANY mutation
 *   to content, HTML, recipients, accounts, schedule, or file bytes fails with APPROVAL_VERSION_MISMATCH.
 */
import crypto from 'node:crypto';
import { config } from '../config.js';
import {
  buildChildExecutionPayload,
  buildExecutionSnapshot,
  type ApprovalExecutionSnapshot,
  type ChildExecutionPayload,
} from './approvalBinding.js';
import {
  buildTemplateVariables,
  ensureHtmlBody,
  injectTrackingIntoHtml,
  renderTemplateString,
  stripHtmlToText,
} from '../email/emailService.js';
import type { EmailAccount, EmailCampaignStep } from '../email/types.js';
import { personalizeZaloMessage, splitZaloMessageParts } from '../zalo/personalize.js';
import { readMediaMeta, resolveMediaRef } from '../zalo/campaignMedia.js';
import type { ZaloAccount, ZaloCampaign, ZaloCampaignTarget } from '../zalo/types.js';
import type { SocialAccount, SocialPost, SocialTarget } from '../social/types.js';

// =============================================================================
// 1. EMAIL SHARED BUILDERS (Router + Scheduler + Adapter)
// =============================================================================

export function deterministicEmailTrackingToken(
  campaignId: string,
  stepOrder: number,
  recipientEmail: string,
): string {
  const key = config.jwtSecret || 'socgo-deterministic-email-tracking-v1';
  return crypto
    .createHmac('sha256', key)
    .update(`${campaignId}:${stepOrder}:${String(recipientEmail || '').trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 32);
}

export function buildEmailChildExecutionSnapshot(params: {
  action: 'email.manual_send' | 'email.campaign_send' | 'email.auto_reply';
  accountId: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  mediaRefs?: string[];
  scheduledAt?: string | null;
  entityType?: string;
  entityId?: string;
  allowedMediaRoots?: string[];
}): ApprovalExecutionSnapshot {
  return buildExecutionSnapshot({
    action: params.action,
    channel: 'email',
    entityType: params.entityType,
    entityId: params.entityId,
    senderAccountId: params.accountId,
    targetIds: [params.to],
    emailSubject: params.subject,
    emailText: params.text,
    emailHtml: params.html,
    mediaRefs: params.mediaRefs || [],
    scheduledAt: params.scheduledAt ?? null,
    allowedMediaRoots: params.allowedMediaRoots,
  });
}

export function computeEmailCampaignScheduleOptions(params: {
  startTime?: string;
  endTime?: string;
  dailyLimit?: number;
  trackOpens?: boolean;
  trackClicks?: boolean;
  stopOnReply?: boolean;
  steps?: Pick<EmailCampaignStep, 'step_order' | 'delay_days' | 'delay_hours' | 'condition'>[];
}): Record<string, string | number | boolean | null> {
  const stepsSchedule = [...(params.steps || [])]
    .sort((a, b) => (a.step_order ?? 0) - (b.step_order ?? 0))
    .map((s) => `${s.step_order}:${s.delay_days ?? 0}d:${s.delay_hours ?? 0}h:${s.condition || 'all'}`)
    .join(';');
  return {
    start_time: String(params.startTime || '07:00').trim(),
    end_time: String(params.endTime || '21:00').trim(),
    daily_limit: Number(params.dailyLimit ?? 50),
    track_opens: Boolean(params.trackOpens ?? true),
    track_clicks: Boolean(params.trackClicks ?? true),
    stop_on_reply: Boolean(params.stopOnReply ?? true),
    steps_schedule: stepsSchedule,
  };
}

export function buildEmailCampaignApprovalSnapshot(params: {
  campaignId: string;
  accounts: Pick<EmailAccount, 'id' | 'email' | 'signature_html'>[];
  steps: (Pick<EmailCampaignStep, 'step_order' | 'subject' | 'variant_subject' | 'body_html'> &
    Partial<Pick<EmailCampaignStep, 'delay_days' | 'delay_hours' | 'condition'>>)[];
  targets: Array<{
    email: string;
    name?: string;
    company?: string;
    phone?: string;
    custom_vars?: Record<string, string>;
  }>;
  trackOpens: boolean;
  trackClicks: boolean;
  trackingBaseUrl: string;
  startTime?: string;
  endTime?: string;
  dailyLimit?: number;
  stopOnReply?: boolean;
  scheduledAt?: string | null;
  allowedMediaRoots?: string[];
}): ApprovalExecutionSnapshot {
  const childPayloads: ChildExecutionPayload[] = [];
  const accountIds = params.accounts.map((a) => a.id);
  const allRecipients = params.targets.map((t) => t.email);

  for (const step of params.steps) {
    const subjectsToCover = [step.subject];
    if (step.variant_subject && step.variant_subject.trim() && step.variant_subject !== step.subject) {
      subjectsToCover.push(step.variant_subject);
    }

    for (const acc of params.accounts) {
      for (const target of params.targets) {
        const customVars = {
          ...(target.custom_vars || {}),
          ...(target.company ? { company: target.company } : {}),
          ...(target.phone ? { phone: target.phone } : {}),
        };
        const vars = buildTemplateVariables({
          email: target.email,
          name: target.name,
          customVars,
        });
        const renderedBodyHtml = ensureHtmlBody(renderTemplateString(step.body_html, vars));
        const plainText = stripHtmlToText(renderedBodyHtml);
        const trackingToken = deterministicEmailTrackingToken(
          params.campaignId,
          step.step_order,
          target.email,
        );
        const finalHtml = injectTrackingIntoHtml({
          html: renderedBodyHtml,
          signatureHtml: acc.signature_html,
          trackingToken,
          trackingBaseUrl: params.trackingBaseUrl,
          trackOpens: params.trackOpens,
          trackClicks: params.trackClicks,
          includeUnsubscribe: true,
        });

        for (let sIdx = 0; sIdx < subjectsToCover.length; sIdx++) {
          const finalSubject = renderTemplateString(subjectsToCover[sIdx], vars) || 'Thông tin từ SocGO';
          const childId = `email:step${step.step_order}:v${sIdx}:${acc.id}:${target.email.toLowerCase()}`;
          childPayloads.push(
            buildChildExecutionPayload(childId, {
              action: 'email.campaign_send',
              channel: 'email',
              entityType: 'email_campaign',
              entityId: params.campaignId,
              senderAccountId: acc.id,
              targetIds: [target.email],
              emailSubject: finalSubject,
              emailText: plainText,
              emailHtml: finalHtml,
              mediaRefs: [],
              scheduledAt: params.scheduledAt ?? null,
              allowedMediaRoots: params.allowedMediaRoots,
            }),
          );
        }
      }
    }
  }

  const combinedSubjects = params.steps.map((s) => `[Bước ${s.step_order}] ${s.subject}`).join(' | ');
  const combinedHtml = params.steps
    .map((s) => `<!-- Step ${s.step_order}: ${s.subject} -->\n${s.body_html}`)
    .join('\n<hr/>\n');
  const combinedText = params.steps
    .map((s) => `[Bước ${s.step_order}] ${s.subject}\n${stripHtmlToText(s.body_html)}`)
    .join('\n\n---\n\n');

  const scheduleOptions = computeEmailCampaignScheduleOptions({
    startTime: params.startTime,
    endTime: params.endTime,
    dailyLimit: params.dailyLimit,
    trackOpens: params.trackOpens,
    trackClicks: params.trackClicks,
    stopOnReply: params.stopOnReply,
    steps: params.steps.map((s) => ({
      step_order: s.step_order,
      delay_days: s.delay_days ?? 0,
      delay_hours: s.delay_hours ?? 0,
      condition: s.condition ?? 'all',
    })),
  });

  return buildExecutionSnapshot({
    action: 'email.campaign_send',
    channel: 'email',
    entityType: 'email_campaign',
    entityId: params.campaignId,
    senderAccountId: accountIds[0] || 'email_pool',
    allowedSenderAccountIds: accountIds,
    targetIds: allRecipients,
    emailSubject: combinedSubjects,
    emailText: combinedText,
    emailHtml: combinedHtml,
    publishOptions: scheduleOptions,
    mediaRefs: [],
    scheduledAt: params.scheduledAt ?? null,
    allowedMediaRoots: params.allowedMediaRoots,
    childPayloads,
  });
}

// =============================================================================
// 2. ZALO SHARED BUILDERS (Router + Scheduler + Adapter)
// =============================================================================

export function buildZaloChildExecutionSnapshot(params: {
  action: 'zalo.direct_message' | 'zalo.group_message' | 'zalo.campaign_send' | 'zalo.friend_request';
  accountId: string;
  targetId: string;
  contentText: string;
  mediaRefs?: string[];
  scheduledAt?: string | null;
  entityType?: string;
  entityId?: string;
  allowedMediaRoots?: string[];
}): ApprovalExecutionSnapshot {
  return buildExecutionSnapshot({
    action: params.action,
    channel: 'zalo',
    entityType: params.entityType,
    entityId: params.entityId,
    senderAccountId: params.accountId,
    targetIds: [params.targetId],
    contentText: params.contentText,
    mediaRefs: params.mediaRefs || [],
    scheduledAt: params.scheduledAt ?? null,
    allowedMediaRoots: params.allowedMediaRoots,
  });
}

export function computeZaloCampaignScheduleOptions(params: {
  taskType: ZaloCampaign['task_type'];
  startTime?: string;
  endTime?: string;
  scheduleWindow?: string | null;
  dailyLimit?: number;
  minDelaySec?: number;
  maxDelaySec?: number;
  distributionMode?: string;
  approvedVersion?: number;
}): Record<string, string | number | boolean | null> {
  let start = String(params.startTime || '').trim();
  let end = String(params.endTime || '').trim();
  if ((!start || !end) && params.scheduleWindow) {
    const [s, e] = String(params.scheduleWindow).split('-');
    if (!start && s) start = s.trim();
    if (!end && e) end = e.trim();
  }
  return {
    task_type: params.taskType,
    start_time: start || '07:00',
    end_time: end || '21:00',
    daily_limit: Number(params.dailyLimit ?? 30),
    min_delay_sec: Number(params.minDelaySec ?? 25),
    max_delay_sec: Number(params.maxDelaySec ?? 60),
    distribution_mode: String(params.distributionMode || 'rotate').trim(),
    approved_version: Number(params.approvedVersion ?? 1),
  };
}

export function buildZaloCampaignApprovalSnapshot(params: {
  campaignId: string;
  taskType: ZaloCampaign['task_type'];
  accounts: Pick<ZaloAccount, 'id' | 'zalo_id' | 'name'>[];
  targets: ZaloCampaignTarget[];
  messageContent: string;
  variantContent?: string;
  attachments?: string[];
  scheduleWindow?: string | null;
  startTime?: string;
  endTime?: string;
  dailyLimit?: number;
  minDelaySec?: number;
  maxDelaySec?: number;
  distributionMode?: string;
  approvedVersion?: number;
  allowedMediaRoots?: string[];
}): ApprovalExecutionSnapshot {
  const rawAttachments = Array.isArray(params.attachments) ? params.attachments : [];
  const resolvedPaths = rawAttachments
    .map((ref) => resolveMediaRef(ref) || ref)
    .filter((p): p is string => Boolean(p));
  const videos = resolvedPaths.filter((p) => {
    try {
      return readMediaMeta(p).kind === 'video';
    } catch {
      return /\.(mp4|mov|m4v|webm|mkv)$/i.test(p);
    }
  });
  const otherFiles = resolvedPaths.filter((p) => !videos.includes(p));

  const templates = [params.messageContent];
  if (params.variantContent && params.variantContent.trim() && params.variantContent !== params.messageContent) {
    templates.push(params.variantContent);
  }

  const childPayloads: ChildExecutionPayload[] = [];
  const accountIds = params.accounts.map((a) => a.id);
  const allTargetIds: string[] = [];

  for (const acc of params.accounts) {
    for (let tIdx = 0; tIdx < params.targets.length; tIdx++) {
      const target = params.targets[tIdx];
      const isGroupTask = params.taskType === 'post' || (params.taskType === 'group' && Boolean(target.group_id));
      const effectiveType =
        params.taskType === 'group' && !target.group_id && target.uid
          ? target.action === 'friend'
            ? 'friend'
            : 'message'
          : params.taskType;

      let targetId = isGroupTask
        ? target.group_id || target.uid || ''
        : target.is_self || target.uid === 'self'
        ? acc.zalo_id || 'self'
        : target.uid || target.phone || target.group_link || '';
      if (!targetId) targetId = `target_${tIdx}`;
      allTargetIds.push(targetId);

      for (let tplIdx = 0; tplIdx < templates.length; tplIdx++) {
        const rendered = personalizeZaloMessage(templates[tplIdx], target.name || '', {
          gender: target.gender,
          organizationName: target.name || undefined,
        });
        const parts = splitZaloMessageParts(rendered, 5);
        const messageParts = parts.length > 0 ? parts : [rendered];

        if (effectiveType === 'friend') {
          const greeting = messageParts.join(' ') || rendered;
          childPayloads.push(
            buildChildExecutionPayload(`zalo:friend:v${tplIdx}:${acc.id}:${targetId}`, {
              action: 'zalo.friend_request',
              channel: 'zalo',
              entityType: 'zalo_campaign',
              entityId: params.campaignId,
              senderAccountId: acc.id,
              targetIds: [targetId],
              contentText: greeting,
              mediaRefs: [],
              scheduledAt: null,
              allowedMediaRoots: params.allowedMediaRoots,
            }),
          );
        }

        // Direct or Group message parts (also covers alreadyFriends fallback for friend campaigns!)
        const msgAction: 'zalo.direct_message' | 'zalo.group_message' = isGroupTask
          ? 'zalo.group_message'
          : 'zalo.direct_message';

        for (let pIdx = 0; pIdx < messageParts.length - 1; pIdx++) {
          childPayloads.push(
            buildChildExecutionPayload(`zalo:msg:v${tplIdx}:p${pIdx}:${acc.id}:${targetId}`, {
              action: msgAction,
              channel: 'zalo',
              entityType: 'zalo_campaign',
              entityId: params.campaignId,
              senderAccountId: acc.id,
              targetIds: [targetId],
              contentText: messageParts[pIdx],
              mediaRefs: [],
              scheduledAt: null,
              allowedMediaRoots: params.allowedMediaRoots,
            }),
          );
        }

        const lastText = messageParts[messageParts.length - 1] || '';
        const textSentWithOthers = otherFiles.length > 0 || videos.length === 0;
        if (textSentWithOthers) {
          childPayloads.push(
            buildChildExecutionPayload(`zalo:msg:v${tplIdx}:last:${acc.id}:${targetId}`, {
              action: msgAction,
              channel: 'zalo',
              entityType: 'zalo_campaign',
              entityId: params.campaignId,
              senderAccountId: acc.id,
              targetIds: [targetId],
              contentText: lastText,
              mediaRefs: otherFiles,
              scheduledAt: null,
              allowedMediaRoots: params.allowedMediaRoots,
            }),
          );
        }
        for (let vIdx = 0; vIdx < videos.length; vIdx++) {
          const v = videos[vIdx];
          let thumbPath: string | null = null;
          try {
            const meta = readMediaMeta(v);
            thumbPath = meta.thumb ? resolveMediaRef(`zalo/${meta.thumb}`) : null;
          } catch {
            thumbPath = null;
          }
          childPayloads.push(
            buildChildExecutionPayload(`zalo:vid:v${tplIdx}:${vIdx}:${acc.id}:${targetId}`, {
              action: msgAction,
              channel: 'zalo',
              entityType: 'zalo_campaign',
              entityId: params.campaignId,
              senderAccountId: acc.id,
              targetIds: [targetId],
              contentText: textSentWithOthers ? '' : lastText,
              mediaRefs: [v, ...(thumbPath ? [thumbPath] : [])],
              scheduledAt: null,
              allowedMediaRoots: params.allowedMediaRoots,
            }),
          );
        }
      }
    }
  }

  const parentAction =
    params.taskType === 'friend'
      ? 'zalo.friend_request'
      : params.taskType === 'post' || params.taskType === 'group'
      ? 'zalo.group_message'
      : 'zalo.campaign_send';

  const scheduleOptions = computeZaloCampaignScheduleOptions({
    taskType: params.taskType,
    startTime: params.startTime,
    endTime: params.endTime,
    scheduleWindow: params.scheduleWindow,
    dailyLimit: params.dailyLimit,
    minDelaySec: params.minDelaySec,
    maxDelaySec: params.maxDelaySec,
    distributionMode: params.distributionMode,
    approvedVersion: params.approvedVersion,
  });

  return buildExecutionSnapshot({
    action: parentAction,
    channel: 'zalo',
    entityType: 'zalo_campaign',
    entityId: params.campaignId,
    senderAccountId: accountIds[0] || 'zalo_pool',
    allowedSenderAccountIds: accountIds,
    targetIds: allTargetIds,
    contentText: params.messageContent,
    publishOptions: scheduleOptions,
    mediaRefs: resolvedPaths,
    scheduledAt: params.scheduleWindow ?? `${scheduleOptions.start_time}-${scheduleOptions.end_time}`,
    allowedMediaRoots: params.allowedMediaRoots,
    childPayloads,
  });
}

// =============================================================================
// 3. SOCIAL & BROWSER SHARED BUILDERS (SocialRouter + Publishers + BrowserJobs)
// =============================================================================

export function formatBrowserPostText(post: Pick<SocialPost, 'title' | 'caption' | 'hashtags'>): string {
  const tags = (post.hashtags || [])
    .map((h) => h.trim())
    .filter(Boolean)
    .map((h) => (h.startsWith('#') ? h : `#${h.replace(/\s+/g, '')}`));
  const body = (post.caption || '').trim() || post.title;
  const missingTags = tags.filter((t) => !body.includes(t));
  return missingTags.length ? `${body}\n\n${missingTags.join(' ')}` : body;
}

export function normalizeMediaRefForBrowserWorker(ref: string): string | null {
  const clean = String(ref || '').split('?')[0].trim();
  let m = /^\/?api\/social-media\/([^/]+)$/.exec(clean);
  if (m) return `/uploads/social/${m[1]}`;
  m = /^\/?api\/zalo-media\/([^/]+)$/.exec(clean);
  if (m) return `/uploads/zalo/${m[1]}`;
  if (/^\/uploads\/[^.]/.test(clean) && !clean.includes('..')) return clean;
  return null;
}

export function isSocialBrowserAccount(acc: Pick<SocialAccount, 'platform' | 'account_type' | 'connection_mode' | 'encrypted_credentials' | 'enabled'> | undefined | null): boolean {
  if (!acc || acc.platform !== 'facebook' || !acc.enabled) return false;
  const autoPage =
    acc.account_type === 'page' &&
    acc.connection_mode === 'api_token' &&
    Boolean(acc.encrypted_credentials);
  return !autoPage;
}

export function buildFacebookPostExecutionSnapshot(params: {
  accountId: string;
  pageId: string;
  post: Pick<SocialPost, 'id' | 'title' | 'caption' | 'hashtags' | 'content_type' | 'privacy' | 'media_urls' | 'scheduled_at'>;
  allowedMediaRoots?: string[];
}): ApprovalExecutionSnapshot {
  return buildExecutionSnapshot({
    action: 'facebook.publish_page',
    channel: 'facebook',
    entityType: 'social_post',
    entityId: params.post.id,
    senderAccountId: params.accountId,
    targetIds: [params.pageId],
    title: params.post.title || '',
    caption: params.post.caption || '',
    hashtags: params.post.hashtags || [],
    publishOptions: {
      content_type: params.post.content_type || 'post',
      privacy: params.post.privacy || 'public',
    },
    mediaRefs: params.post.media_urls || [],
    scheduledAt: params.post.scheduled_at || null,
    allowedMediaRoots: params.allowedMediaRoots,
  });
}

export function buildVideoPostExecutionSnapshot(params: {
  platform: 'youtube' | 'tiktok';
  accountId: string;
  channelId: string;
  post: Pick<SocialPost, 'id' | 'title' | 'caption' | 'hashtags' | 'content_type' | 'privacy' | 'media_urls' | 'scheduled_at'>;
  allowedMediaRoots?: string[];
}): ApprovalExecutionSnapshot {
  return buildExecutionSnapshot({
    action: params.platform === 'youtube' ? 'youtube.upload_video' : 'tiktok.upload_video',
    channel: params.platform,
    entityType: 'social_post',
    entityId: params.post.id,
    senderAccountId: params.accountId,
    targetIds: [params.channelId],
    title: params.post.title || '',
    caption: params.post.caption || '',
    hashtags: params.post.hashtags || [],
    publishOptions: {
      content_type: params.post.content_type || 'short',
      privacy: params.post.privacy || 'public',
    },
    mediaRefs: params.post.media_urls || [],
    scheduledAt: params.post.scheduled_at || null,
    allowedMediaRoots: params.allowedMediaRoots,
  });
}

export function buildBrowserJobExecutionSnapshot(params: {
  accountId: string;
  targetUrl: string;
  post: Pick<SocialPost, 'id' | 'title' | 'caption' | 'hashtags' | 'media_urls' | 'scheduled_at'>;
  allowedMediaRoots?: string[];
}): ApprovalExecutionSnapshot {
  const liveText = formatBrowserPostText(params.post);
  const liveMedia = (params.post.media_urls || [])
    .map(normalizeMediaRefForBrowserWorker)
    .filter((x): x is string => Boolean(x));
  return buildExecutionSnapshot({
    action: 'facebook.browser_post',
    channel: 'browser',
    entityType: 'social_post',
    entityId: params.post.id,
    senderAccountId: params.accountId,
    targetIds: [params.targetUrl],
    contentText: liveText,
    mediaRefs: liveMedia,
    scheduledAt: params.post.scheduled_at || null,
    allowedMediaRoots: params.allowedMediaRoots,
  });
}

/**
 * R01: Builds ONE Parent approval snapshot covering ALL platforms in a multi-platform Social post batch:
 * - Facebook API Page -> child with `facebook.publish_page` / `facebook`
 * - Facebook Browser Account -> 1 child per target group URL (or account profile_url) with `facebook.browser_post` / `browser`
 * - YouTube -> child with `youtube.upload_video` / `youtube`
 * - TikTok -> child with `tiktok.upload_video` / `tiktok`
 */
export function buildSocialBatchApprovalSnapshot(params: {
  posts: SocialPost[];
  accountsById: Map<string, SocialAccount>;
  targetsById: Map<string, SocialTarget>;
  allowedMediaRoots?: string[];
}): ApprovalExecutionSnapshot {
  const childPayloads: ChildExecutionPayload[] = [];
  const allSenderAccounts: string[] = [];
  const allTargetIds: string[] = [];

  for (const post of params.posts) {
    const acc = post.account_id ? params.accountsById.get(post.account_id) : undefined;
    const accId = acc?.id || post.account_id || 'unassigned';
    allSenderAccounts.push(accId);

    if (post.platform === 'facebook' && isSocialBrowserAccount(acc)) {
      const targetUrls: string[] = [];
      for (const tid of post.target_ids || []) {
        const t = params.targetsById.get(tid);
        if (t?.target_url) targetUrls.push(t.target_url);
      }
      if (targetUrls.length === 0 && acc?.profile_url) {
        targetUrls.push(acc.profile_url);
      }
      for (let i = 0; i < targetUrls.length; i++) {
        const url = targetUrls[i];
        allTargetIds.push(url);
        const liveText = formatBrowserPostText(post);
        const liveMedia = (post.media_urls || [])
          .map(normalizeMediaRefForBrowserWorker)
          .filter((x): x is string => Boolean(x));
        childPayloads.push(
          buildChildExecutionPayload(`browser:${post.id}:${i}:${accId}`, {
            action: 'facebook.browser_post',
            channel: 'browser',
            entityType: 'social_post',
            entityId: post.id,
            senderAccountId: accId,
            targetIds: [url],
            contentText: liveText,
            mediaRefs: liveMedia,
            scheduledAt: post.scheduled_at || null,
            allowedMediaRoots: params.allowedMediaRoots,
          }),
        );
      }
    } else if (post.platform === 'facebook') {
      const pageId = String(acc?.platform_account_id || accId).trim();
      allTargetIds.push(pageId);
      childPayloads.push(
        buildChildExecutionPayload(`facebook:${post.id}:${accId}`, {
          action: 'facebook.publish_page',
          channel: 'facebook',
          entityType: 'social_post',
          entityId: post.id,
          senderAccountId: accId,
          targetIds: [pageId],
          title: post.title || '',
          caption: post.caption || '',
          hashtags: post.hashtags || [],
          publishOptions: {
            content_type: post.content_type || 'post',
            privacy: post.privacy || 'public',
          },
          mediaRefs: post.media_urls || [],
          scheduledAt: post.scheduled_at || null,
          allowedMediaRoots: params.allowedMediaRoots,
        }),
      );
    } else {
      const platform = post.platform === 'youtube' ? 'youtube' : 'tiktok';
      const channelId = String(acc?.platform_account_id || accId).trim();
      allTargetIds.push(channelId);
      childPayloads.push(
        buildChildExecutionPayload(`${platform}:${post.id}:${accId}`, {
          action: platform === 'youtube' ? 'youtube.upload_video' : 'tiktok.upload_video',
          channel: platform,
          entityType: 'social_post',
          entityId: post.id,
          senderAccountId: accId,
          targetIds: [channelId],
          title: post.title || '',
          caption: post.caption || '',
          hashtags: post.hashtags || [],
          publishOptions: {
            content_type: post.content_type || 'short',
            privacy: post.privacy || 'public',
          },
          mediaRefs: post.media_urls || [],
          scheduledAt: post.scheduled_at || null,
          allowedMediaRoots: params.allowedMediaRoots,
        }),
      );
    }
  }

  const primary = params.posts[0];
  const primaryChild = childPayloads[0];
  return buildExecutionSnapshot({
    action: primaryChild?.action || 'facebook.publish_page',
    channel: primaryChild?.channel || 'facebook',
    entityType: params.posts.length === 1 ? 'social_post' : 'social_post_batch',
    entityId: primary?.id || '',
    senderAccountId: allSenderAccounts[0] || 'unassigned',
    allowedSenderAccountIds: allSenderAccounts,
    targetIds: allTargetIds,
    title: primary?.title || '',
    caption: primary?.caption || '',
    hashtags: primary?.hashtags || [],
    publishOptions: primary
      ? { content_type: primary.content_type || 'post', privacy: primary.privacy || 'public' }
      : undefined,
    mediaRefs: primary?.media_urls || [],
    scheduledAt: primary?.scheduled_at || null,
    allowedMediaRoots: params.allowedMediaRoots,
    childPayloads,
  });
}
