const DAY = 86_400_000;
const COOLDOWN = 30 * 60_000;
const REPLAY_INTERVAL = 3 * 60_000;

function lastShown(item, seen) {
  return Math.max(seen.get(item.id) ?? 0, ...(item.relatedIds ?? []).map(id => seen.get(id) ?? 0));
}

function canResurface(item, seen, now) {
  const last = lastShown(item, seen);
  return !last || last <= now - COOLDOWN;
}

// Manual navigation is unrestricted. An automatic repeat must wait for every
// row on its page, and a new arrival always takes precedence over a replay.
export function nextRotation(pages, index, seen, interval, now = Date.now()) {
  let next;
  for (let offset = 1; offset < pages.length; offset++) {
    const page = (index + offset) % pages.length;
    const times = pages[page].map(item => lastShown(item, seen));
    const last = Math.max(...times);
    if (times.includes(0) && (!last || last <= now - COOLDOWN)) return { page, delay: interval };
    if (!next || last < next.last) next = { page, last };
  }
  if (!next) return;
  return { page: next.page, delay: Math.max(interval, REPLAY_INTERVAL, next.last + COOLDOWN - now) };
}

// Automatic highlights only change ordering. Pagination and the pinned lead
// still operate on the full unread feed, including after a service restart.
export function prioritizeHighlights(rows, ids) {
  if (!ids?.length) return rows;
  const byId = new Map(rows.map(item => [item.id, item]));
  const first = [];
  for (const id of ids) {
    if (!byId.has(id)) continue;
    first.push(byId.get(id));
    byId.delete(id);
  }
  return first.concat([...byId.values()]);
}

// Keep the surviving recap rows in place. Prefer unseen news in the recap window.
export function refillRecap(recap, items, seen) {
  const live = new Map(items.map(item => [item.id, item]));
  const candidates = items.filter(item => !recap.ids.includes(item.id)).sort((a,b) =>
    Number(!!lastShown(a, seen)) - Number(!!lastShown(b, seen)) ||
    Number(Date.parse(a.publishedAt) < recap.since) - Number(Date.parse(b.publishedAt) < recap.since) ||
    lastShown(a, seen) - lastShown(b, seen));
  // Keep vacant positions until the server returns any replacements from reserve.
  const ids = recap.ids.map(id => live.has(id) ? id : candidates.shift()?.id ?? id);
  const refilled = recap.refilled || ids.some((id, i) => id !== recap.ids[i]);
  return { recap: { ...recap, ids, refilled }, rows: ids.map(id => live.get(id)).filter(Boolean) };
}

// A single dismissal can pull a replacement from another page. Ordinary
// background refreshes leave earlier pages available for Back.
export function boardPages(rows, heights, room, limit, pages, index, seen, now = Date.now(), fillTo = 0) {
  const live = new Map(rows.map(item => [item.id, item]));
  const take = items => items.flatMap(({id}) => {
    const item = live.get(id);
    live.delete(id);
    return item ? [item] : [];
  });
  const current = take(pages[index] ?? []);
  const previous = take(pages.slice(0, index).flat());
  const oldestFirst = (a, b) => lastShown(a, seen) - lastShown(b, seen);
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
  const pending = [...live.values()].sort(oldestFirst);
  if (fillTo > current.length) {
    let used = current.reduce((sum, item) => sum + heights.get(item.id), 0);
    const candidates = [...pending, ...previous].sort(oldestFirst);
    for (const item of candidates) {
      if (current.length >= Math.min(limit, fillTo)) break;
      if (current.length && used + heights.get(item.id) > room) continue;
      const from = live.has(item.id) ? pending : previous;
      from.splice(from.indexOf(item), 1);
      current.push(item);
      used += heights.get(item.id);
    }
  }
  if (!current.length && !pending.length) {
    return { pages: pack(previous.sort(oldestFirst)), index: 0 };
  }
  const past = pack(previous);
  // Exposure only schedules future rotations. On a fresh page, use the
  // oldest eligible unread rows too, even if every page has already rotated.
  const cooling = pending.findIndex(item => !canResurface(item, seen, now));
  const split = !current.length || cooling < 0 ? pending.length : cooling;
  const upcoming = pack([...current, ...pending.slice(0, split)]);
  upcoming.push(...pack(pending.slice(split)));
  return { pages: [...past, ...upcoming], index: past.length };
}

// The editor returns ids only. Resolve them against the current visible feed
// so an old response cannot bring back an expired or dismissed story.
export function selectBoard(breaking, items, maxAgeHours, now = Date.now(), allowDigest = true, headlineOrder,
  { seen, leadId } = {}) {
  const age = item => now - Date.parse(item.publishedAt);
  const canPin = item => !seen || item.id === leadId || canResurface(item, seen, now);
  const urgent = breaking.find(item => canPin(item) && age(item) >= 0 && age(item) < maxAgeHours * 3_600_000);
  let lead = urgent;
  if (!urgent && allowDigest) {
    const fresh = items.filter(item =>
      canPin(item) && age(item) >= 0 && age(item) < DAY && !item.fromExtension && item.sourceId !== 'hn-ai' &&
      (item.sourceId !== 'github-ai' || item.alsoOn?.length) &&
      (item.titleZh || item.title) && (item.translationZh || item.summaryZh || item.summary));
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
