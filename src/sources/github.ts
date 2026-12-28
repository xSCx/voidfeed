import type { SignalItem, SourceAdapter, SourceConfig } from '../types.js';
import { fetchText } from '../utils/http.js';
import {
  cleanSignalText,
  inferTags,
  stableId,
  stripHtml,
  truncateText,
} from '../utils/text.js';

export interface TrendingRepo {
  fullName: string;
  description: string;
  language?: string;
  totalStars?: number;
  starsToday: number;
  url: string;
}

const DEFAULT_AI_KEYWORDS = [
  'ai',
  'llm',
  'agent',
  'mcp',
  'claude',
  'openai',
  'gemini',
  'deepseek',
  'qwen',
  'whisper',
  'rag',
  'model',
  'diffusion',
  'inference',
  'prompt',
  'skill',
  'browser',
  'neural',
  'ml',
];

function stripEmoji(text: string): string {
  return text
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseGitHubTrendingHtml(html: string): TrendingRepo[] {
  const repos: TrendingRepo[] = [];
  const articleRegex = /<article\s+class="Box-row">([\s\S]*?)<\/article>/gi;
  let match: RegExpExecArray | null;

  while ((match = articleRegex.exec(html)) !== null) {
    const row = match[1];
    const linkMatch = /<h2[^>]*>[\s\S]*?<a[^>]*href="\/([^"/?#]+\/[^"/?#]+)"[^>]*>/i.exec(row);
    if (!linkMatch) continue;

    const fullName = linkMatch[1].trim();
    const descMatch = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(row);
    const description = descMatch ? stripEmoji(cleanSignalText(stripHtml(descMatch[1]))) : '';

    const langMatch = /itemprop="programmingLanguage"[^>]*>([^<]+)</i.exec(row);
    const language = langMatch ? cleanSignalText(langMatch[1]) : undefined;

    const totalStarsMatch = /href="\/[^"]+\/stargazers"[^>]*>[\s\S]*?<\/svg>\s*([\d,]+)/i.exec(row);
    const totalStars = totalStarsMatch
      ? Number.parseInt(totalStarsMatch[1].replace(/,/g, ''), 10)
      : undefined;

    const todayMatch = /([\d,]+)\s+stars\s+(?:today|this week|this month)/i.exec(row);
    const starsToday = todayMatch ? Number.parseInt(todayMatch[1].replace(/,/g, ''), 10) : 0;

    repos.push({
      fullName,
      description,
      language,
      totalStars: Number.isFinite(totalStars) ? totalStars : undefined,
      starsToday: Number.isFinite(starsToday) ? starsToday : 0,
      url: `https://github.com/${fullName}`,
    });
  }

  return repos;
}

function matchesKeywords(text: string, keywords: string[]): boolean {
  if (keywords.length === 0) return true;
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

export class GitHubVelocityAdapter implements SourceAdapter {
  readonly kind = 'github' as const;

  async fetch(config: SourceConfig): Promise<SignalItem[]> {
    const limit = config.limit ?? 6;
    const minToday = config.minPoints ?? 50;
    const weight = config.weight ?? 0.95;
    const keywords = config.keywords && config.keywords.length > 0 ? config.keywords : DEFAULT_AI_KEYWORDS;
    const url = config.url ?? 'https://github.com/trending?since=daily';

    const html = await fetchText(url, {
      headers: {
        Accept: 'text/html,application/xhtml+xml',
      },
    });

    const parsed = parseGitHubTrendingHtml(html);
    const now = new Date().toISOString();
    // Trending is a daily aggregate rather than a just-published event; anchor ~4h ago so it blends evenly with live X/HN/papers
    const dailyAnchor = new Date(Date.now() - 4 * 3_600_000).toISOString();
    const items: SignalItem[] = [];

    for (const repo of parsed) {
      const hay = `${repo.fullName} ${repo.description}`;
      if (!matchesKeywords(hay, keywords)) continue;
      if (repo.starsToday < minToday && items.length >= 2) continue;

      const title = repo.description
        ? `${repo.fullName} — ${repo.description}`
        : repo.fullName;

      const parts: string[] = [];
      if (repo.language) parts.push(repo.language);
      if (repo.starsToday > 0) parts.push(`+${repo.starsToday.toLocaleString('en-US')} stars today`);
      if (repo.totalStars) parts.push(`★${repo.totalStars.toLocaleString('en-US')} total`);

      const rawScore = Math.min(92, 48 + Math.log10(Math.max(15, repo.starsToday + 10)) * 18);

      items.push({
        id: stableId([config.id, repo.fullName]),
        sourceId: config.id,
        sourceLabel: config.label,
        title: truncateText(title, 130),
        summary: parts.join(' · ') || undefined,
        author: `@${repo.fullName.split('/')[0]}`,
        url: repo.url,
        publishedAt: dailyAnchor,
        fetchedAt: now,
        score: Math.min(100, Math.round(rawScore * weight)),
        hot: repo.starsToday >= 500,
        tags: inferTags(hay, ['OSS']),
      });

      if (items.length >= limit) break;
    }

    return items;
  }
}
