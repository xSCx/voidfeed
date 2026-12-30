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

interface ExtractedBullet {
  title: string;
  summary: string;
  url: string;
  author?: string;
  parent?: number;
}

export function extractTwitterRecapBullets(html: string, fallbackUrl: string): ExtractedBullet[] {
  const startMatch = /<h1[^>]*>\s*AI Twitter Recap\s*<\/h1>/i.exec(html);
  if (!startMatch) return [];

  const afterStart = html.slice(startMatch.index + startMatch[0].length);
  const nextH1 = /<h1[^>]*>/i.exec(afterStart);
  const section = nextH1 ? afterStart.slice(0, nextH1.index) : afterStart;

  const bullets: ExtractedBullet[] = [];
  const paragraphRegex = /<\/li>|<li\b[^>]*>(?:\s*<p>([\s\S]*?)<\/p>)?/gi;
  const ancestors: (number | undefined)[] = [];
  let match: RegExpExecArray | null;

  while ((match = paragraphRegex.exec(section)) !== null) {
    if (match[0].startsWith('</')) { ancestors.pop(); continue; }
    const parent = ancestors.at(-1);
    ancestors.push(undefined);
    const pHtml = match[1];
    if (!pHtml) continue;
    const boldMatch = /^\s*<(?:b|strong)>([\s\S]*?)<\/(?:b|strong)>\s*:?\s*([\s\S]*)$/i.exec(pHtml);
    if (!boldMatch) continue;

    const rawTitle = cleanSignalText(stripHtml(boldMatch[1])).replace(/[:：]+$/, '');
    if (rawTitle.length < 8) continue;

    // Extract all links; prefer direct X/Twitter status links.
    const hrefs: string[] = [];
    const linkRegex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>/gi;
    let linkMatch: RegExpExecArray | null;
    while ((linkMatch = linkRegex.exec(pHtml)) !== null) {
      hrefs.push(linkMatch[1]);
    }
    const xLink = hrefs.find((u) => isXUrl(u));
    const chosenUrl = xLink ?? hrefs[0] ?? fallbackUrl;
    const author = xLink ? extractXHandle(xLink) : undefined;

    // Strip trailing inline citation parentheticals like "(@foo, @bar)" for crisp reading.
    const bodyWithoutLinks = boldMatch[2]
      .replace(/\(\s*(?:<a\b[\s\S]*?<\/a>[\s,;/]*)+[^)]*\)/gi, '')
      .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, '$1');
    const cleanBody = cleanSignalText(stripHtml(bodyWithoutLinks))
      .replace(/\(\s*[,;:\s]*\)/g, '')
      .replace(/\s+([.,;:])/g, '$1')
      .trim();

    // Keep only the crisp first sentence as optional summary.
    const firstSentenceMatch = /^(.{24,220}?[.!?])(?:\s|$)/.exec(cleanBody);
    const summary = truncateText(firstSentenceMatch ? firstSentenceMatch[1] : cleanBody, 170);

    if (!hrefs.length && !summary) continue;
    // Only attach detail bullets to a substantive parent, never a section title.
    if (summary && hrefs.length) ancestors[ancestors.length-1] = parent ?? bullets.length;
    bullets.push({
      parent,
      title: truncateText(rawTitle, 115),
      summary: summary.length >= 16 ? summary : '',
      url: normalizeUrl(chosenUrl),
      author,
    });
  }

  return bullets;
}

export class AiNewsTwitterAdapter implements SourceAdapter {
  readonly kind = 'ainews-twitter' as const;

  async fetch(config: SourceConfig): Promise<SignalItem[]> {
    const feedUrl = config.url ?? 'https://www.latent.space/feed';
    const limit = config.limit ?? 100;
    const weight = config.weight ?? 1.25;
    const xml = await fetchText(feedUrl);
    const entries = parseFeedXml(xml);
    const now = new Date().toISOString();

    const results: SignalItem[] = [];
    let issuesParsed = 0;

    for (const entry of entries) {
      const isAiNews = /\[AINews\]/i.test(entry.title) || /AI Twitter Recap/i.test(entry.contentHtml);
      if (!isAiNews) continue;

      const publishedAt = parseIsoDate(entry.publishedAt);
      const bullets = extractTwitterRecapBullets(entry.contentHtml, entry.link || feedUrl);
      if (bullets.length === 0) continue;

      issuesParsed++;
      for (let i = 0; i < bullets.length; i++) {
        const b = bullets[i];
        const parent = b.parent === undefined ? undefined : bullets[b.parent];
        const baseScore = Math.max(52, 86 - issuesParsed * 8 - i * 2);
        const combinedText = `${b.title} ${b.summary}`;
        results.push({
          id: stableId([config.id, b.url, b.title]),
          relatedIds: parent ? [stableId([config.id, parent.url, parent.title])] : undefined,
          sourceId: config.id,
          sourceLabel: config.label,
          title: b.title,
          summary: b.summary || undefined,
          author: b.author,
          url: b.url,
          discussionUrl: entry.link ? normalizeUrl(entry.link) : undefined,
          publishedAt,
          fetchedAt: now,
          score: Math.min(100, Math.round(baseScore * weight)),
          hot: issuesParsed === 1 && i < 2,
          tags: inferTags(combinedText, ['X']),
        });
        if (results.length >= limit) return results;
      }

      if (issuesParsed >= 3) break;
    }

    return results;
  }
}
