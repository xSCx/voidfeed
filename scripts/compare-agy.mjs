// Opt-in live subscription test. Run after npm run build. Never read the user's feed.
import { readFileSync } from 'node:fs';
import { screenPersonalPosts } from '../dist/pipeline/enrich.js';
import { curateTweetsToSignals } from '../dist/x/graphql.js';

const cases = JSON.parse(readFileSync(new URL('../test/fixtures/agy-posts.json', import.meta.url), 'utf8'));
const items = cases.map((text, index) => curateTweetsToSignals([{
  text, id: String(100 + index), authorHandle: 'fixture', likes: 120, retweets: 5,
  replies: 0, bookmarks: 0, imageUrls: [], createdAt: new Date().toISOString(),
}], { sourceId: 'x-home', sourceLabel: 'X · FEED' })[0]);
const expected = [1, 4, 6, 8, 10];
const models = ['gemini-4-neon-low', 'gemini-helium-low', 'gemini-4-neon-medium', 'gemini-helium-medium'];
for (const model of models) {
  const effort = model.split('-').at(-1);
  const start = Date.now();
  try {
    const kept = await screenPersonalPosts(items, { provider: 'agy', model, effort, enabled: true });
    const results = kept.map(row => ({
      case: items.findIndex(it => it.id === row.id) + 1,
      title: row.titleZh, summary: row.summaryZh, breaking: row.breaking,
    }));
    const correct = items.filter((_, i) => expected.includes(i + 1) === results.some(r => r.case === i + 1)).length;
    console.log(JSON.stringify({ model, effort, ms: Date.now() - start, correct, total: items.length, results }));
    if (correct !== items.length || results.some(r => r.breaking)) process.exitCode = 1;
  } catch {
    console.error(model, 'screening failed');
    process.exitCode = 1;
  }
}
