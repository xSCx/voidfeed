const DAY = 86_400_000;

// Keep the current screen stable across feed updates. Earlier pages are
// available for Back, but cannot supply replacements until the cycle ends.
export function boardPages(rows, heights, room, limit, pages, index, seen) {
  const live = new Map(rows.map(item => [item.id, item]));
  const take = items => items.flatMap(({id}) => {
    const item = live.get(id);
    live.delete(id);
    return item ? [item] : [];
  });
  const current = take(pages[index] ?? []);
  const previous = take(pages.slice(0, index).flat());
  const lastShown = item => Math.max(seen.get(item.id) ?? 0,
    ...(item.relatedIds ?? []).map(id => seen.get(id) ?? 0));
  const oldestFirst = (a, b) => lastShown(a) - lastShown(b);
  const pack = items => {
    const result = [];
    let batch = [], used = 0;
    for (const item of items) {
      const height = heights.get(item.id);
      if (batch.length && (used + height > room || batch.length >= limit)) {
        result.push(batch);
        batch = [];
        used = 0;
      }
      batch.push(item);
      used += height;
    }
    if (batch.length) result.push(batch);
    return result;
  };
  if (!current.length && !live.size) {
    return { pages: pack(previous.sort(oldestFirst)), index: 0 };
  }
  const past = pack(previous);
  const upcoming = pack([...current, ...[...live.values()].sort(oldestFirst)]);
  return { pages: [...past, ...upcoming], index: past.length };
}

// The editor returns ids only. Resolve them against the current visible feed
// so an old response cannot bring back an expired or dismissed story.
export function selectBoard(breaking, items, maxAgeHours, now = Date.now(), allowDigest = true, headlineOrder) {
  const age = item => now - Date.parse(item.publishedAt);
  const urgent = breaking.find(item => age(item) >= 0 && age(item) < maxAgeHours * 3_600_000);
  let lead = urgent;
  if (!urgent && allowDigest) {
    const fresh = items.filter(item =>
      age(item) >= 0 && age(item) < DAY && !item.fromExtension && item.sourceId !== 'hn-ai' &&
      (item.sourceId !== 'github-ai' || item.alsoOn?.length) &&
      (item.titleZh || item.title) && (item.summaryZh || item.summary));
    if (Array.isArray(headlineOrder)) {
      const byId = new Map(fresh.map(item => [item.id, item]));
      lead = headlineOrder.map(id => byId.get(id)).find(Boolean);
    } else {
      // No model available. Prefer attributable reports, never keyword bonuses.
      lead = fresh.find(item => item.firstParty) || fresh.find(item => item.alsoOn?.length) || fresh[0];
    }
  }
  return {
    lead,
    kind: urgent ? 'breaking' : lead ? 'digest' : null,
    rows: [...breaking, ...items].filter(item => item.id !== lead?.id),
    expiresAt: lead ? Date.parse(lead.publishedAt) + (urgent ? maxAgeHours * 3_600_000 : DAY) : Infinity,
  };
}
