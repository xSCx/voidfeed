import { expandEnvPlaceholders } from '../config.js';
import { extractFirstInlineImg, isAcceptableImageUrl } from '../pipeline/media.js';
import type { SignalItem, SourceAdapter, SourceConfig } from '../types.js';
import { fetchText } from '../utils/http.js';
import {
  cleanSignalText,
  extractXHandle,
  inferTags,
  isXUrl,
  normalizeUrl,
  parseIsoDate,
  stableId,
  stripHtml,
  truncateText,
} from '../utils/text.js';
import { parseFeedXml } from '../utils/xml.js';

function stripDecorativeEmoji(text: string): string {
  return text
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();
}

function matchesOptionalKeywords(text: string, keywords?: string[]): boolean {
  if (!keywords || keywords.length === 0) return true;
  const lower = text.toLowerCase();
  return keywords.some((kw) => {
    const clean = kw.trim().toLowerCase();
    if (!clean) return false;
    if (clean.length <= 3) {
      return new RegExp(`\\b${clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(lower);
    }
    return lower.includes(clean);
  });
}

export class RssAdapter implements SourceAdapter {
  readonly kind = 'rss' as const;

  async fetch(config: SourceConfig): Promise<SignalItem[]> {
    if (!config.url) {
      throw new Error(`RSS source "${config.id}" requires a url`);
    }
    const limit = config.limit ?? 8;
    const weight = config.weight ?? 1.0;

    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(config.headers ?? {})) {
      headers[k] = expandEnvPlaceholders(v);
    }

    const xml = await fetchText(config.url, { headers });
    const entries = parseFeedXml(xml);
    const now = new Date().toISOString();
    const items: SignalItem[] = [];

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const title = stripDecorativeEmoji(cleanSignalText(stripHtml(entry.title)));
      const rawSummary = stripDecorativeEmoji(cleanSignalText(stripHtml(entry.summary)));
      if (!title) continue;

      const combined = `${title} ${rawSummary}`;
      if (!matchesOptionalKeywords(combined, config.keywords)) continue;

      const url = entry.link ? normalizeUrl(entry.link) : config.url;
      const fromX = isXUrl(url);
      const author = entry.author
        ? cleanSignalText(stripHtml(entry.author))
        : fromX
          ? extractXHandle(url)
          : undefined;

      // Avoid repeating title verbatim in summary
      let summary: string | undefined;
      if (rawSummary && rawSummary.toLowerCase() !== title.toLowerCase()) {
        const cleanedSummary = rawSummary.startsWith(title)
          ? rawSummary.slice(title.length).replace(/^[\s:—–-]+/, '').trim()
          : rawSummary;
        const firstSentence = /^(.{24,180}?[.!?。！？])(?:\s|$)/.exec(cleanedSummary);
        const candidate = truncateText(firstSentence ? firstSentence[1] : cleanedSummary, 160);
        if (candidate.length >= 16) {
          summary = candidate;
        }
      }

      const rankScore = Math.max(45, 76 - i * 3);
      const imageUrl =
        isAcceptableImageUrl(entry.imageUrl) ?? extractFirstInlineImg(entry.contentHtml, url);

      items.push({
        id: stableId([config.id, url, title]),
        sourceId: config.id,
        sourceLabel: config.label,
        title: truncateText(title, 130),
        summary,
        author: author ? truncateText(author, 36) : undefined,
        url,
        imageUrl,
        publishedAt: parseIsoDate(entry.publishedAt),
        fetchedAt: now,
        score: Math.min(100, Math.round(rankScore * weight)),
        hot: false,
        tags: inferTags(combined, fromX ? ['X'] : []),
      });

      if (items.length >= limit) break;
    }

    return items;
  }
}
