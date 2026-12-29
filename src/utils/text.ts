import crypto from 'node:crypto';

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  middot: '·',
  bull: '•',
};

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#([0-9]+);/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&([a-zA-Z]+);/g, (match, name: string) => NAMED_ENTITIES[name] ?? match);
}

export function stripHtml(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanSignalText(text: string): string {
  return decodeHtmlEntities(text)
    .replace(/https?:\/\/t\.co\/\S+/gi, '')
    .replace(/\s+#[a-zA-Z0-9_]+(?=\s|$)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const sliced = text.slice(0, maxLen - 1);
  const lastBoundary = Math.max(sliced.lastIndexOf(' '), sliced.lastIndexOf('，'), sliced.lastIndexOf('。'));
  if (lastBoundary > maxLen * 0.65) {
    return `${sliced.slice(0, lastBoundary).trimEnd()}…`;
  }
  return `${sliced.trimEnd()}…`;
}

export function normalizeUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
    // Changelog sections are distinct releases sharing the same page.
    if (!['developers.openai.com', 'api-docs.deepseek.com'].includes(u.hostname)) u.hash = '';
    for (const key of [...u.searchParams.keys()]) {
      if (key.startsWith('utm_') || key === 'ref' || key === 's' || key === 't') {
        u.searchParams.delete(key);
      }
    }
    const host = u.hostname.replace(/^www\./, '').replace(/^twitter\.com$/, 'x.com');
    u.hostname = host;
    return u.toString().replace(/\/$/, '');
  } catch {
    return rawUrl.trim();
  }
}

export function isXUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'x.com' || host === 'www.x.com' || host === 'twitter.com' || host === 'www.twitter.com';
  } catch {
    return false;
  }
}

export function extractXHandle(rawUrl: string): string | undefined {
  try {
    const u = new URL(rawUrl);
    if (!isXUrl(rawUrl)) return undefined;
    const seg = u.pathname.split('/').filter(Boolean)[0];
    if (!seg || ['i', 'home', 'explore', 'search', 'intent', 'hashtag'].includes(seg.toLowerCase())) {
      return undefined;
    }
    return `@${seg}`;
  } catch {
    return undefined;
  }
}

export function stableId(parts: string[]): string {
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 14);
}

export function tokenizeForSimilarity(text: string): Set<string> {
  const stop = new Set([
    'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'by', 'is', 'are',
    'was', 'be', 'from', 'at', 'as', 'that', 'this', 'its', 'it', 'new', 'how', 'why', 'what',
    'about', 'into', 'over', 'via', 'using', 'more', 'your', 'our', 'their', 'can', 'will',
  ]);
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !stop.has(t));
  return new Set(tokens);
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const item of a) {
    if (b.has(item)) inter++;
  }
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

export function inferTags(text: string, baseTags: string[] = []): string[] {
  const tags = new Set(baseTags.map((t) => t.toUpperCase()));
  const lower = text.toLowerCase();

  if (/\b(agent|agentic|mcp|claude code|codex|tool use|harness|computer use)\b/.test(lower)) {
    tags.add('AGENT');
  }
  if (/\b(opus|sonnet|gpt-?\d|gemini|deepseek|qwen|llama|grok|o[134]|release|weights|open-?weight|benchmark)\b/.test(lower)) {
    tags.add('MODEL');
  }
  if (/\b(arxiv|paper|preprint|dataset|training|rlhf|distill|reasoning|attention)\b/.test(lower)) {
    tags.add('PAPER');
  }
  if (/\b(open-?source|github|repo|sdk|cli|framework|library|mlx|vllm|cuda)\b/.test(lower)) {
    tags.add('OSS');
  }
  if (/\b(safety|alignment|policy|governance|eval|evals|cyber|security)\b/.test(lower)) {
    tags.add('SAFETY');
  }

  return [...tags].slice(0, 3);
}

export function parseIsoDate(raw?: string): string {
  if (!raw) return new Date().toISOString();
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return new Date().toISOString();
  return new Date(parsed).toISOString();
}
