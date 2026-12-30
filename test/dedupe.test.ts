import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getDefaultConfig } from '../src/config.js';
import { dedupeAndRank } from '../src/pipeline/dedupe.js';
import { FeedEngine } from '../src/pipeline/engine.js';
import type { SignalItem } from '../src/types.js';

function makeItem(overrides: Partial<SignalItem>): SignalItem {
  return {
    id: 'id-1',
    sourceId: 'hn-ai',
    sourceLabel: 'HN',
    title: 'Anthropic releases new agent harness benchmark suite',
    url: 'https://example.com/a',
    publishedAt: '2026-12-28T06:00:00.000Z',
    fetchedAt: '2026-12-28T07:00:00.000Z',
    score: 70,
    tags: ['AGENT'],
    ...overrides,
  };
}

test('dedupeAndRank merges cross-source duplicates and boosts resonance', () => {
  const nowMs = Date.parse('2026-12-28T07:30:00.000Z');
  const items: SignalItem[] = [
    makeItem({
      id: 'x-1',
      sourceId: 'ainews-x',
      sourceLabel: 'X · AINEWS',
      title: 'Anthropic releases new agent harness benchmark suite for coding',
      url: 'https://x.com/AnthropicAI/status/1',
      score: 82,
    }),
    makeItem({
      id: 'hn-1',
      sourceId: 'hn-ai',
      sourceLabel: 'HN',
      title: 'Anthropic releases new agent harness benchmark suite',
      url: 'https://anthropic.com/news/harness',
      score: 76,
    }),
    makeItem({
      id: 'stale-1',
      sourceId: 'tldr-ai',
      sourceLabel: 'TLDR AI',
      title: 'Very old news item beyond retention',
      url: 'https://example.com/old',
      publishedAt: '2026-12-20T00:00:00.000Z',
      score: 99,
    }),
  ];

  const ranked = dedupeAndRank(items, { maxItems: 10, retentionHours: 72, nowMs });
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].sourceLabel, 'X · AINEWS');
  assert.deepEqual(ranked[0].alsoOn, ['HN']);
  assert.equal(ranked[0].hot, true);
  assert.ok(ranked[0].score > 82);
});

test('dedupeAndRank does not attach redundant alsoOn for same-source merges and interleaves sources', () => {
  const nowMs = Date.parse('2026-12-28T07:30:00.000Z');
  const items: SignalItem[] = [
    makeItem({ id: 'g1', sourceId: 'github-ai', sourceLabel: 'GITHUB', title: 'Repo Alpha AI agent toolkit', url: 'https://github.com/a/1', score: 95 }),
    makeItem({ id: 'g2', sourceId: 'github-ai', sourceLabel: 'GITHUB', title: 'Repo Beta LLM runtime engine', url: 'https://github.com/a/2', score: 94 }),
    makeItem({ id: 'g3', sourceId: 'github-ai', sourceLabel: 'GITHUB', title: 'Repo Gamma MCP proxy server', url: 'https://github.com/a/3', score: 93 }),
    makeItem({ id: 'x1', sourceId: 'ainews-x', sourceLabel: 'X · AINEWS', title: 'Frontier evaluation audit highlights', url: 'https://x.com/test/status/1', score: 90 }),
    makeItem({ id: 'h1', sourceId: 'hn-ai', sourceLabel: 'HN', title: 'Claude Desktop security finding', url: 'https://example.com/hn1', score: 88 }),
    makeItem({ id: 'h2', sourceId: 'hn-ai', sourceLabel: 'X · HN', title: 'Claude Desktop security finding confirmed', url: 'https://x.com/dev/status/2', score: 85 }),
  ];

  const ranked = dedupeAndRank(items, { maxItems: 10, retentionHours: 168, nowMs });
  // Interleaving ensures github-ai doesn't occupy all first 3 slots consecutively
  assert.notEqual(ranked[1].sourceId, ranked[0].sourceId);
  const mergedHn = ranked.find((i) => i.sourceId === 'hn-ai');
  assert.ok(mergedHn);
  assert.equal(mergedHn.sourceLabel, 'X · HN');
  assert.equal(mergedHn.alsoOn, undefined);
});

test('FeedEngine persists dismiss and restore state across restarts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voidfeed-test-'));
  try {
    const cacheFile = path.join(tmpDir, 'cache.json');
    fs.writeFileSync(
      cacheFile,
      JSON.stringify({
        version: 1,
        updatedAt: new Date().toISOString(),
        sources: [],
        items: [
          makeItem({ id: 'a1', title: 'Signal One', url: 'https://example.com/1' }),
          makeItem({ id: 'a2', title: 'Signal Two', url: 'https://example.com/2' }),
        ],
      })
    );
    const cfg = getDefaultConfig();
    cfg.refresh.cacheFile = cacheFile;

    const engine1 = new FeedEngine(cfg);
    assert.equal(engine1.getVisibleItems().length, 2);
    assert.equal(engine1.dismiss(['a1']), 1);
    assert.equal(engine1.getVisibleItems().length, 1);

    // Reload a fresh engine to verify persistence
    const engine2 = new FeedEngine(cfg);
    assert.equal(engine2.getVisibleItems().length, 1);
    assert.equal(engine2.getVisibleItems()[0].id, 'a2');
    assert.equal(engine2.getDismissedCount(), 1);

    assert.equal(engine2.restore(['a1']), 1);
    assert.equal(engine2.getVisibleItems().length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('dismissals follow normalized URLs, merged sources and restore through any representative', async t => {
  const { mergeEvents } = await import('../src/pipeline/events.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voidfeed-dismiss-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const cfg = getDefaultConfig();
  cfg.refresh.cacheFile = path.join(dir,'cache.json');
  const load = (...items: SignalItem[]) => {
    fs.writeFileSync(cfg.refresh.cacheFile, JSON.stringify({version:1, sources:[], items}));
    return new FeedEngine(cfg);
  };
  const report = makeItem({id:'report', url:'https://example.com/story?utm_source=rss'});
  const official = makeItem({id:'official', firstParty:true, sourceId:'vendor', url:'https://vendor.org/post'});
  const updated = makeItem({...report, id:'edited', title:'Revised title', url:'https://www.example.com/story/'});
  const other = makeItem({id:'another', url:'https://example.com/other'});
  fs.writeFileSync(path.join(dir,'dismissed.json'), JSON.stringify({report:Date.now()-90*86400000}));
  assert.equal(load(report).getVisibleItems().length, 0);
  assert.deepEqual(load(updated,other).getVisibleItems(), [other]);
  const merged = mergeEvents([updated, official], [[0,1]]);
  assert.equal(load(...merged).isDismissed('official'), true);
  const promoted = load(official, other);
  assert.equal(promoted.getDismissedCount(),1);
  assert.equal(promoted.restore(['official']),1);
  assert.deepEqual(load(report,other).getVisibleItems(), [report,other]);
  const ranked = dedupeAndRank([report, official], {
    nowMs: Date.parse(report.fetchedAt), retentionHours: 72, maxItems:10
  });
  assert.equal(load(...ranked).dismiss(['official']),1);
  assert.deepEqual(load(updated, other).getVisibleItems(),[other]);
  assert.equal(load(updated).restore(),1);
  assert.equal(load(official).getVisibleItems().length,1);
});

test('dismissing a release does not suppress a later version or a separate changelog section', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voidfeed-release-read-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const cfg = getDefaultConfig();
  cfg.refresh.cacheFile = path.join(dir,'cache.json');
  const entries = ['1.2.3','1.2.4'].map(id => makeItem({id, title:'Agent developer tools update v' + id,
    url:'https://developers.openai.com/codex/changelog/#'+id}));
  const items = dedupeAndRank(entries,{nowMs:Date.parse(entries[0].fetchedAt),retentionHours:48,maxItems:10});
  assert.equal(items.length,2);
  fs.writeFileSync(cfg.refresh.cacheFile, JSON.stringify({version:1, items, sources:[]}));
  const engine = new FeedEngine(cfg);
  assert.equal(engine.dismiss(['1.2.3']),1);
  assert.deepEqual(new FeedEngine(cfg).getVisibleItems().map(item=>item.id),['1.2.4']);
});
