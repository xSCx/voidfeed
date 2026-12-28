import { expandEnvPlaceholders } from '../config.js';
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

function readDotPath(obj: unknown, dotPath?: string): unknown {
  if (!dotPath) return obj;
  let current: unknown = obj;
  for (const part of dotPath.split('.')) {
    if (current == null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

export class CustomJsonAdapter implements SourceAdapter {
  readonly kind = 'json' as const;

  async fetch(config: SourceConfig): Promise<SignalItem[]> {
    if (!config.url) {
      throw new Error(`JSON source "${config.id}" requires a url`);
    }
    if (!config.jsonMap) {
      throw new Error(`JSON source "${config.id}" requires jsonMap`);
    }

    const limit = config.limit ?? 12;
    const weight = config.weight ?? 1.0;
    const map = config.jsonMap;

    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(config.headers ?? {})) {
      headers[k] = expandEnvPlaceholders(v);
    }

    const payload = await fetchJson<unknown>(expandEnvPlaceholders(config.url), { headers });
    const rawList = map.itemsPath ? readDotPath(payload, map.itemsPath) : payload;
    if (!Array.isArray(rawList)) {
      throw new Error(`JSON source "${config.id}" itemsPath did not resolve to an array`);
    }

    const now = new Date().toISOString();
    const items: SignalItem[] = [];

    for (let i = 0; i < rawList.length; i++) {
      const row = rawList[i];
      const rawTitle = String(readDotPath(row, map.title) ?? '').trim();
      const rawUrl = String(readDotPath(row, map.url) ?? '').trim();
      if (!rawTitle || !rawUrl) continue;

      const title = truncateText(cleanSignalText(rawTitle), 130);
      const rawSummary = map.summary ? String(readDotPath(row, map.summary) ?? '').trim() : '';
      const summary = rawSummary ? truncateText(cleanSignalText(rawSummary), 160) : undefined;
      const url = normalizeUrl(rawUrl);
      const fromX = isXUrl(url);

      const rawAuthor = map.author ? String(readDotPath(row, map.author) ?? '').trim() : '';
      const author = rawAuthor || (fromX ? extractXHandle(url) : undefined);

      const rawDate = map.publishedAt ? String(readDotPath(row, map.publishedAt) ?? '').trim() : undefined;
      const rawScoreVal = map.score ? Number(readDotPath(row, map.score)) : Number.NaN;
      const baseScore = Number.isFinite(rawScoreVal)
        ? Math.min(95, Math.max(40, 40 + Math.log10(Math.max(1, rawScoreVal)) * 22))
        : Math.max(48, 78 - i * 2);

      items.push({
        id: stableId([config.id, url, title]),
        sourceId: config.id,
        sourceLabel: config.label,
        title,
        summary,
        author,
        url,
        publishedAt: parseIsoDate(rawDate),
        fetchedAt: now,
        score: Math.min(100, Math.round(baseScore * weight)),
        hot: false,
        tags: inferTags(`${title} ${summary ?? ''}`, fromX ? ['X'] : []),
      });

      if (items.length >= limit) break;
    }

    return items;
  }
}
