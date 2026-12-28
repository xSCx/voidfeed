import { decodeHtmlEntities } from './text.js';

export interface ParsedFeedEntry {
  title: string;
  link: string;
  publishedAt?: string;
  author?: string;
  summary: string;
  contentHtml: string;
  imageUrl?: string;
}

function unwrapCdata(raw: string): string {
  const trimmed = raw.trim();
  const match = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(trimmed);
  return match ? match[1] : trimmed;
}

function extractTagValue(block: string, tagNames: string[]): string | undefined {
  for (const tag of tagNames) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i');
    const match = re.exec(block);
    if (match) {
      return decodeHtmlEntities(unwrapCdata(match[1])).trim();
    }
  }
  return undefined;
}

function extractAtomLink(block: string): string {
  const alternate = /<link\b[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i.exec(block);
  if (alternate) return decodeHtmlEntities(alternate[1]).trim();
  const hrefFirst = /<link\b[^>]*href=["']([^"']+)["'][^>]*rel=["']alternate["'][^>]*\/?>/i.exec(block);
  if (hrefFirst) return decodeHtmlEntities(hrefFirst[1]).trim();
  const anyHref = /<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i.exec(block);
  if (anyHref) return decodeHtmlEntities(anyHref[1]).trim();
  return extractTagValue(block, ['link', 'id']) ?? '';
}

function extractXmlMediaImage(block: string): string | undefined {
  const patterns = [
    /<media:content\b[^>]*url=["']([^"']+)["'][^>]*>/i,
    /<media:thumbnail\b[^>]*url=["']([^"']+)["'][^>]*>/i,
    /<enclosure\b[^>]*type=["']image\/[^"']+["'][^>]*url=["']([^"']+)["'][^>]*>/i,
    /<enclosure\b[^>]*url=["']([^"']+)["'][^>]*type=["']image\/[^"']+["'][^>]*>/i,
  ];
  for (const re of patterns) {
    const match = re.exec(block);
    if (match?.[1]) {
      return decodeHtmlEntities(match[1]).trim();
    }
  }
  return undefined;
}

export function parseFeedXml(xml: string): ParsedFeedEntry[] {
  const entries: ParsedFeedEntry[] = [];

  // RSS 2.0 <item>
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi);
  if (itemMatches && itemMatches.length > 0) {
    for (const block of itemMatches) {
      const title = extractTagValue(block, ['title']) ?? '';
      const link = extractTagValue(block, ['link', 'guid']) ?? '';
      const publishedAt = extractTagValue(block, ['pubDate', 'dc:date', 'published', 'updated']);
      const author = extractTagValue(block, ['dc:creator', 'author', 'creator']);
      const contentHtml = extractTagValue(block, ['content:encoded', 'description']) ?? '';
      const summary = extractTagValue(block, ['description']) ?? contentHtml;
      const imageUrl = extractXmlMediaImage(block);
      if (title || link) {
        entries.push({ title, link, publishedAt, author, summary, contentHtml, imageUrl });
      }
    }
    return entries;
  }

  // Atom <entry>
  const entryMatches = xml.match(/<entry\b[\s\S]*?<\/entry>/gi);
  if (entryMatches && entryMatches.length > 0) {
    for (const block of entryMatches) {
      const title = extractTagValue(block, ['title']) ?? '';
      const link = extractAtomLink(block);
      const publishedAt = extractTagValue(block, ['published', 'updated']);
      const authorBlock = extractTagValue(block, ['author']);
      const author = authorBlock ? (extractTagValue(authorBlock, ['name']) ?? authorBlock) : undefined;
      const contentHtml = extractTagValue(block, ['content', 'summary']) ?? '';
      const summary = extractTagValue(block, ['summary']) ?? contentHtml;
      const imageUrl = extractXmlMediaImage(block);
      if (title || link) {
        entries.push({ title, link, publishedAt, author, summary, contentHtml, imageUrl });
      }
    }
  }

  return entries;
}
