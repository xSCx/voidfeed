const DAY = 86_400_000;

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
