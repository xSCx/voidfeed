import type { SignalItem, SourceAdapter, SourceConfig } from '../types.js';
import { fetchJson } from '../utils/http.js';
import {
  cleanSignalText,
  extractXHandle,
  inferTags,
  isXUrl,
  normalizeUrl,
  parseIsoDate,
  stableId,
  truncateText,
} from '../utils/text.js';

interface AlgoliaHit {
  objectID: string;
  title?: string;
  url?: string;
  author?: string;
  points?: number;
  num_comments?: number;
  created_at?: string;
}

interface AlgoliaResponse {
  hits: AlgoliaHit[];
}

const DEFAULT_KEYWORDS = [
  'ai',
  'llm',
  'agent',
  'claude',
  'openai',
  'anthropic',
  'gemini',
  'deepseek',
  'qwen',
  'gpt',
  'grok',
  'mcp',
  'reasoning',
  'benchmark',
  'inference',
  'vllm',
  'mlx',
  'codex',
];

function matchesKeywords(title: string, keywords: string[]): boolean {
  const lower = title.toLowerCase();
  return keywords.some((kw) => {
    const clean = kw.trim().toLowerCase();
    if (!clean) return false;
    if (clean.length <= 3) {
      return new RegExp(`\\b${clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(lower);
    }
    return lower.includes(clean);
  });
}

export function hnScore(points:number, weight = 1.15) {
  return Math.min(100, Math.round((25 + 16 * Math.log10(Math.max(1,points))) * weight));
}

export class HackerNewsAdapter implements SourceAdapter {
  readonly kind = 'hackernews' as const;

  async fetch(config: SourceConfig): Promise<SignalItem[]> {
    const minPoints = config.minPoints ?? 70;
    const limit = config.limit ?? 12;
    const weight = config.weight ?? 1.15;
    const keywords = config.keywords && config.keywords.length > 0 ? config.keywords : DEFAULT_KEYWORDS;

    const cutoffSec = Math.floor(Date.now() / 1000) - 72 * 3600;
    const endpoint =
      `https://hn.algolia.com/api/v1/search_by_date?tags=story` +
      `&numericFilters=points>${minPoints},created_at_i>${cutoffSec}&hitsPerPage=80`;

    const data = await fetchJson<AlgoliaResponse>(endpoint);
    const now = new Date().toISOString();
    const items: SignalItem[] = [];

    for (const hit of data.hits ?? []) {
      const rawTitle = cleanSignalText(hit.title ?? '');
      if (!rawTitle || !matchesKeywords(rawTitle, keywords)) continue;

      const discussionUrl = `https://news.ycombinator.com/item?id=${hit.objectID}`;
      const url = hit.url ? normalizeUrl(hit.url) : discussionUrl;
      const fromX = isXUrl(url);
      const xHandle = fromX ? extractXHandle(url) : undefined;
      const points = hit.points ?? minPoints;
      const comments = hit.num_comments ?? 0;

      const score = hnScore(points,weight);

      items.push({
        id: stableId([config.id, hit.objectID]),
        sourceId: config.id,
        sourceLabel: fromX ? `X · ${config.label}` : config.label,
        title: truncateText(rawTitle, 130),
        summary: `${points} pts · ${comments} comments on Hacker News`,
        author: xHandle ?? (hit.author ? `@${hit.author}` : undefined),
        url,
        discussionUrl,
        publishedAt: parseIsoDate(hit.created_at),
        fetchedAt: now,
        score,
        hot: points >= 300 || (fromX && points >= 150),
        tags: inferTags(rawTitle, fromX ? ['X', 'HN'] : ['HN']),
      });

      if (items.length >= limit) break;
    }

    return items;
  }
}
