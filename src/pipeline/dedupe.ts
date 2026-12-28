import type { SignalItem } from '../types.js';
import { jaccardSimilarity, normalizeUrl, tokenizeForSimilarity } from '../utils/text.js';

function computeRankWeight(item: SignalItem, nowMs: number): number {
  const publishedMs = Date.parse(item.publishedAt);
  const ageHours = Number.isNaN(publishedMs)
    ? 24
    : Math.max(0, (nowMs - publishedMs) / 3_600_000);
  // Half-life decay around 24h so fresh high-signal items stay near top while keeping rich variety
  const recencyMultiplier = 1 / Math.pow(1 + ageHours / 18, 0.55);
  const crossSourceBoost = item.alsoOn && item.alsoOn.length > 0 ? 12 : 0;
  const mediaBoost = item.imageUrl ? 5 : 0;
  return item.score * recencyMultiplier + crossSourceBoost + mediaBoost;
}

export function dedupeAndRank(
  items: SignalItem[],
  opts: { maxItems: number; retentionHours: number; nowMs?: number }
): SignalItem[] {
  const nowMs = opts.nowMs ?? Date.now();
  const cutoffMs = nowMs - opts.retentionHours * 3_600_000;

  // Filter stale items, keep highest base score first when deciding canonical representative
  const eligible = items
    .filter((item) => {
      const ts = Date.parse(item.publishedAt);
      if (Number.isNaN(ts)) return true;
      return ts >= cutoffMs;
    })
    .sort((a, b) => b.score - a.score || Date.parse(b.publishedAt) - Date.parse(a.publishedAt));

  const kept: Array<{ item: SignalItem; normUrl: string; tokens: Set<string> }> = [];

  for (const candidate of eligible) {
    const normUrl = normalizeUrl(candidate.url);
    const tokens = tokenizeForSimilarity(candidate.title);

    let duplicateOf: (typeof kept)[number] | undefined;

    for (const existing of kept) {
      if (existing.normUrl === normUrl) {
        duplicateOf = existing;
        break;
      }
      const sim = jaccardSimilarity(existing.tokens, tokens);
      if (sim >= 0.52) {
        duplicateOf = existing;
        break;
      }
    }

    if (duplicateOf) {
      const target = duplicateOf.item;
      if (candidate.sourceId !== target.sourceId && candidate.sourceLabel !== target.sourceLabel) {
        const also = new Set(target.alsoOn ?? []);
        also.add(candidate.sourceLabel);
        target.alsoOn = [...also];
        target.score = Math.min(100, target.score + 10);
        target.hot = true;
      } else if (candidate.sourceLabel.startsWith('X · ') && !target.sourceLabel.startsWith('X · ')) {
        target.sourceLabel = candidate.sourceLabel;
      }
      // Preserve previously enriched Chinese text and resolved media if present on either copy
      if (!target.titleZh && candidate.titleZh) target.titleZh = candidate.titleZh;
      if (!target.summaryZh && candidate.summaryZh) target.summaryZh = candidate.summaryZh;
      if (!target.summary && candidate.summary) target.summary = candidate.summary;
      if (!target.author && candidate.author) target.author = candidate.author;
      if (!target.imageUrl && candidate.imageUrl) target.imageUrl = candidate.imageUrl;
      // Use newer timestamp if closer to now
      if (Date.parse(candidate.publishedAt) > Date.parse(target.publishedAt)) {
        target.publishedAt = candidate.publishedAt;
      }
      continue;
    }

    kept.push({
      item: { ...candidate },
      normUrl,
      tokens,
    });
  }

  const ranked = kept
    .map((entry) => entry.item)
    .sort((a, b) => computeRankWeight(b, nowMs) - computeRankWeight(a, nowMs))
    .slice(0, opts.maxItems);

  // Gently interleave so no single source dominates consecutive rows on the desktop stream
  const interleaved: SignalItem[] = [];
  const pool = [...ranked];
  while (pool.length > 0) {
    const lastId = interleaved.length > 0 ? interleaved[interleaved.length - 1].sourceId : undefined;
    const prevId = interleaved.length > 1 ? interleaved[interleaved.length - 2].sourceId : undefined;
    const mustSwitch = lastId !== undefined && lastId === prevId;

    let pickIdx = 0;
    if (mustSwitch) {
      const altIdx = pool.findIndex((it) => it.sourceId !== lastId);
      if (altIdx !== -1) pickIdx = altIdx;
    } else if (lastId !== undefined && pool[0].sourceId === lastId) {
      // Prefer diversifying if another source is within top 3 candidates
      const altIdx = pool.slice(0, 4).findIndex((it) => it.sourceId !== lastId);
      if (altIdx !== -1) pickIdx = altIdx;
    }

    interleaved.push(pool.splice(pickIdx, 1)[0]);
  }

  return interleaved;
}
