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
