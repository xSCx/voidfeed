import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateBreaking, partitionBreakingSignals } from '../src/pipeline/breaking.js';
import type { SignalItem } from '../src/types.js';

function makeItem(overrides: Partial<SignalItem>): SignalItem {
  return {
    id: 'sig-1',
    sourceId: 'hn-ai',
    sourceLabel: 'HN',
    title: 'Regular daily AI discussion thread',
    url: 'https://example.com/1',
    publishedAt: '2026-12-28T06:00:00.000Z',
    fetchedAt: '2026-12-28T07:00:00.000Z',
    score: 95,
    hot: true,
    tags: ['AI'],
    ...overrides,
  };
}

test('partitionBreakingSignals stays empty on ordinary daily signals even with high score/hot', () => {
  const nowMs = Date.parse('2026-12-28T08:00:00.000Z');
  const items = [
    makeItem({ id: 'a', title: 'Anthropic engineer argues on philosophy', summary: 'HN 153 points', score: 100, hot: true }),
    makeItem({ id: 'b', title: 'New GitHub MCP helper repo', sourceLabel: 'GITHUB', score: 92, hot: true }),
  ];
  const { breaking, regular } = partitionBreakingSignals(items, { nowMs });
  assert.equal(breaking.length, 0);
  assert.equal(regular.length, 2);
});

test('partitionBreakingSignals promotes strict LLM breaking items, multi-source launches, and viral earthquakes up to maxItems', () => {
  const nowMs = Date.parse('2026-12-28T08:00:00.000Z');
  const items = [
    makeItem({
      id: 'llm-breaking',
      title: 'OpenAI launches GPT-6 with native reasoning',
      breaking: true,
      breakingReason: '前沿模型发布',
      breakingChecked: true,
      score: 98,
    }),
    makeItem({
      id: 'viral-hn',
      title: 'Anthropic engineer confirms trojan in Claude Desktop',
      summary: 'HN 热帖获1094分306评论',
      score: 100,
    }),
    makeItem({
      id: 'cross-release', firstParty: true, sourceId:'vendor',
      title: 'DeepSeek releases DeepSeek-R2 open weights',
      alsoOn: ['X · AINEWS'],
      score: 94,
    }),
    makeItem({
      id: 'stale-breaking',
      title: 'Old release from 4 days ago',
      publishedAt: '2026-12-24T01:00:00.000Z',
      breaking: true,
      breakingChecked: true,
    }),
    makeItem({
      id: 'llm-rejected',
      title: 'Anthropic releases tiny docs typo fix',
      alsoOn: ['HN'],
      breaking: false,
      breakingChecked: true,
    }),
  ];

  const { breaking, regular } = partitionBreakingSignals(items, { nowMs, maxItems: 2, maxAgeHours: 36 });
  assert.equal(breaking.length, 2);
  assert.equal(breaking[0].id, 'llm-breaking');
  assert.equal(breaking[0].breakingReason, '前沿模型发布');
  assert.equal(breaking[1].id, 'cross-release');
  // Breaking items are excluded from regular list so they do not duplicate
  assert.ok(!regular.some((it) => it.id === 'llm-breaking'));
  assert.ok(!regular.some((it) => it.id === 'cross-release'));
  assert.ok(regular.some((it) => it.id === 'llm-rejected'));
  // Stale breaking item does not qualify
  assert.equal(evaluateBreaking(items[3], nowMs, 36).isBreaking, false);
});

test('reprints cannot override a negative editorial verdict', () => {
  const nowMs = Date.parse('2026-12-28T08:00:00.000Z');
  const item = makeItem({
    id: 'consensus',
    title: 'Surprise Frontier Lab Announcement',
    alsoOn: ['HN', 'X · FEED'],
    breaking: false,
    breakingChecked: true,
  });
  const dec = evaluateBreaking(item, nowMs, 36);
  assert.equal(dec.isBreaking, false);
});

test('unconfirmed forum claims are not promoted based on votes alone', () => {
  const claim = makeItem({ title:'Company releases an AI tool', summary:'1700 pts · 80 comments on Hacker News',
    discussionUrl:'https://news.ycombinator.com/item?id=1', breaking:true });
  assert.equal(evaluateBreaking(claim,Date.parse('2026-12-28T08:00:00Z')).isBreaking,false);
});
