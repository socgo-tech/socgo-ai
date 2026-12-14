export const CONTENT_TOPICS = [
  'Giới thiệu SocGO',
  'Tuyển tài xế & Đối tác',
  'Khuyến mãi & Ưu đãi',
  'Chia sẻ kiến thức',
  'Feedback khách hàng',
  'Tin tức & Hoạt động',
  'Khác',
] as const;

const TOPIC_PREFIX = 'topic:';

export function extractTopicAndHashtags(rawTags?: string[] | null): {
  topic: string;
  hashtags: string[];
} {
  const list = Array.isArray(rawTags) ? rawTags : [];
  let topic = '';
  const hashtags: string[] = [];
  for (const t of list) {
    const clean = String(t || '').trim();
    if (!clean) continue;
    if (clean.startsWith(TOPIC_PREFIX)) {
      if (!topic) topic = clean.slice(TOPIC_PREFIX.length).trim();
    } else {
      hashtags.push(clean);
    }
  }
  return { topic: topic || 'Khác', hashtags };
}

export function mergeTopicAndHashtags(topic: string, rawHashtagsText: string): string[] {
  const cleanTopic = (topic || '').trim();
  const tags = rawHashtagsText
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.startsWith('#') ? s : `#${s}`));
  return [
    ...(cleanTopic && cleanTopic !== 'Khác' ? [`${TOPIC_PREFIX}${cleanTopic}`] : []),
    ...Array.from(new Set(tags)),
  ];
}
