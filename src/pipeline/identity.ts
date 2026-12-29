import type { SignalItem } from '../types.js';
import { normalizeUrl, stableId } from '../utils/text.js';

// RSS titles and the chosen source can change. Keep only opaque identifiers
// for the other copies of the story, never private text or tracking URLs.
export function storyKeys(item: SignalItem): string[] {
  const url = normalizeUrl(item.url);
  if (item.sourceId==='ainews-x' && url===normalizeUrl(item.discussionUrl ?? '')) return [item.id,...(item.relatedIds ?? [])];
  const status = /^https?:\/\/(?:mobile\.)?x\.com\/[^/]+\/status\/(\d+)/i.exec(url);
  const key = 'url:' + stableId([status ? 'status:' + status[1] : url]);
  return [item.id, key, ...(item.relatedIds ?? [])];
}

export function mergedIds(primary: SignalItem, others: SignalItem[]): string[] {
  const keys = new Set(primary.relatedIds);
  for (const other of others) {
    if (isPersonal(other) !== isPersonal(primary)) continue;
    for (const key of storyKeys(other)) keys.add(key);
  }
  keys.delete(primary.id);
  return [...keys];
}

export function isPersonal(item: SignalItem) {
  return !!(item.fromExtension || item.privateTimeline || item.sourceId === 'x-home');
}

export function reportsFor(primary: SignalItem, others: SignalItem[]) {
  if (isPersonal(primary)) return undefined;
  const byId = new Map<string, NonNullable<SignalItem['reports']>[number]>();
  for (const item of [primary, ...others]) {
    if (isPersonal(item)) continue;
    for (const report of item.reports ?? []) if (report.id !== primary.id) byId.set(report.id, report);
    if (item.id === primary.id) continue;
    const { id, sourceId, sourceLabel, title, url, publishedAt, discussionUrl, firstParty } = item;
    const summary = sourceId === 'hn-ai' ? undefined : item.summary?.slice(0, 350);
    byId.set(id, { id, sourceId, sourceLabel, title, url, publishedAt, discussionUrl, firstParty, summary });
  }
  return byId.size ? [...byId.values()].slice(-24) : undefined;
}
