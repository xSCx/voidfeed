import { isPersonal, mergedIds, reportsFor } from './identity.js';
import { eventFeatures, matches } from './match.js';
import { rankWeight, topicsOf, defaults } from './editor.js';
import type { Preferences, SignalItem, SourceConfig } from '../types.js';

export function dedupeAndRank(
  items: SignalItem[],
  opts: { maxItems: number; retentionHours: number; nowMs?: number; sources?: SourceConfig[]; interests?: Preferences; explore?: boolean; priority?: (item: SignalItem) => number }
): SignalItem[] {
  const nowMs = opts.nowMs ?? Date.now();
  const rules = new Map(opts.sources?.map(src => [src.id, src]));

  // Prefer public, original and previously established representatives.
  const eligible = items
    .filter((item) => {
      const ts = Date.parse(item.publishedAt);
      const hours = Math.min(opts.retentionHours, rules.get(item.sourceId)?.maxAgeHours ?? Infinity);
      return Number.isFinite(ts) && ts >= nowMs - hours * 3_600_000 && ts <= nowMs + 3_600_000;
    })
    .sort((a, b) => Number(isPersonal(a)) - Number(isPersonal(b)) ||
      Number(!!b.postText) - Number(!!a.postText) ||
      Number(!!b.firstParty) - Number(!!a.firstParty) ||
      Number(!!b.reports?.length) - Number(!!a.reports?.length) ||
      Number(a.sourceId==='hn-ai') - Number(b.sourceId==='hn-ai') ||
      b.score - a.score || Date.parse(b.publishedAt) - Date.parse(a.publishedAt));

  const kept: ReturnType<typeof eventFeatures>[] = [];

  for (const candidate of eligible) {
    const features = eventFeatures({ ...candidate });
    const duplicateOf = kept.find(other => matches(other, features));

    if (duplicateOf) {
      const target = duplicateOf.item;
      // Never copy private text or authors onto a public signal sent for enrichment.
      if (isPersonal(candidate) !== isPersonal(target)) continue;
      target.reports = reportsFor(target, [candidate]);
      if (candidate.id !== target.id || candidate.relatedIds?.length) {
        target.relatedIds = mergedIds(target, [candidate]);
        duplicateOf.keys = eventFeatures(target).keys;
      }
      if (candidate.alsoOn) {
        const labels = new Set([...(target.alsoOn ?? []), ...candidate.alsoOn]);
        labels.delete(target.sourceLabel);
        target.alsoOn = [...labels];
      }
      if (candidate.sourceId !== target.sourceId && candidate.sourceLabel !== target.sourceLabel) {
        const also = new Set(target.alsoOn ?? []);
        if (!also.has(candidate.sourceLabel)) target.score = Math.min(100, target.score + 10);
        also.add(candidate.sourceLabel);
        target.alsoOn = [...also];
        target.hot = true;
      } else if (candidate.sourceLabel.startsWith('X · ') && !target.sourceLabel.startsWith('X · ')) {
        target.sourceLabel = candidate.sourceLabel;
      }
      if (candidate.id !== target.id) continue;
      if (target.postText && candidate.postText !== target.postText) continue;
      if (target.postText && !target.translationZh && candidate.translationZh) {
        target.translationZh = candidate.translationZh;
      }
      if ((candidate.editorRevision ?? 0) > (target.editorRevision ?? 0)) {
        for (const field of ['category','value','citedKeys','evidenceBasis','editorRevision','titleZh','summaryZh',
          'breaking','breakingChecked','breakingReason'] as const) Object.assign(target, { [field]: candidate[field] });
      }
      if (target.sourceId === 'hn-ai' && candidate.id === target.id && candidate.fetchedAt > target.fetchedAt) {
        target.score = candidate.score;
        target.summary = candidate.summary;
        target.fetchedAt = candidate.fetchedAt;
      }
      // Preserve translated text and media for another fetch of this same item.
      if (!target.titleZh && candidate.titleZh) target.titleZh = candidate.titleZh;
      if (!target.summaryZh && candidate.summaryZh) target.summaryZh = candidate.summaryZh;
      if (!target.summary && candidate.summary) target.summary = candidate.summary;
      if (!target.author && candidate.author) target.author = candidate.author;
      if (!target.imageUrl && candidate.imageUrl) target.imageUrl = candidate.imageUrl;
      if (candidate.breaking && !target.breaking) {
        target.breaking = true;
        if (candidate.breakingReason) target.breakingReason = candidate.breakingReason;
      } else if (!target.breakingReason && candidate.breakingReason) {
        target.breakingReason = candidate.breakingReason;
      }
      if (candidate.breakingChecked) target.breakingChecked = true;
      // Reappearing on a rolling daily chart does not constitute a new release.
      if (target.sourceId === 'github-ai' && candidate.id === target.id &&
          Date.parse(candidate.publishedAt) < Date.parse(target.publishedAt)) {
        target.publishedAt = candidate.publishedAt;
      }
      continue;
    }

    kept.push(features);
  }

  return rankDistinct(kept.map(({item}) => item), opts);
}

// Re-apply quotas to already grouped stories without merging their aliases again.
export function rankDistinct(items: SignalItem[], opts: Parameters<typeof dedupeAndRank>[1]) {
  const rules = new Map(opts.sources?.map(src => [src.id, src]));
  const nowMs = opts.nowMs ?? Date.now();
  const weights = new Map(items.map(item => [item, rankWeight(item, nowMs, opts.interests)]));
  const weight = (item: SignalItem) => weights.get(item)!;
  const sourceCounts = new Map<string, number>();
  const ranked = items.slice()
    .sort((a, b) => (opts.priority?.(b) ?? 0) - (opts.priority?.(a) ?? 0) || weight(b) - weight(a) || Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
    .filter(it => {
      const count = sourceCounts.get(it.sourceId) ?? 0;
      if (count >= (rules.get(it.sourceId)?.poolLimit ?? Infinity)) return false;
      sourceCounts.set(it.sourceId, count + 1);
      return true;
    })
    .slice(0, opts.maxItems);

  // Prefer five distinct sources per page without pulling very old items to the top.
  const interleaved: SignalItem[] = [];
  while (ranked.length) {
    const recent = new Set(interleaved.slice(-4).map(it => it.sourceId));
    const floor = weight(ranked[0]) * 0.62;
    // Reserve occasional discovery slots for well-supported, less familiar subjects.
    const discovery = opts.explore && interleaved.length % 10 === 9
      ? ranked.findIndex(it => (it.value ?? 0) >= 70 && !recent.has(it.sourceId) &&
        topicsOf(it).every(topic => (opts.interests ?? defaults)[topic] < 75) && weight(it) >= floor) : -1;
    const next = discovery >= 0 ? discovery : ranked.findIndex(it => !recent.has(it.sourceId) && weight(it) >= floor);
    const last = interleaved.at(-1)?.sourceId;
    const alternate = next >= 0 ? next : ranked.findIndex(it => it.sourceId !== last);
    interleaved.push(ranked.splice(Math.max(0, alternate), 1)[0]);
  }

  return interleaved;
}
