import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import type { SignalItem } from '../src/types.js';

// Exercise the same dependency-free module used by the desktop WebView.
const { selectBoard } = await import(pathToFileURL('public/board.js').href);
const now = Date.parse('2026-12-29T08:00:00Z');
const hour = 3_600_000;
function item(id: string, hours: number, changes: Partial<SignalItem> = {}): SignalItem {
  return { id, title: id, summary: 'Brief', url: 'https://example.com/' + id, tags: [],
    fetchedAt: new Date(now).toISOString(), publishedAt: new Date(now - hours * hour).toISOString(),
    sourceId: id, sourceLabel: id, score: 75, ...changes };
}

test('digest uses the rolling 24h window, not calendar days, future dates, extension posts or HN counters', () => {
  const pool = [item('future', -1), item('old', 24), item('private', 1, {fromExtension:true}),
    item('hn-ai', 1, {hot:true, score:100}), item('recent', 23)];
  const board = selectBoard([], pool, 36, now);
  assert.equal(board.lead, pool[4]);
  assert.equal(board.kind, 'digest');
  assert.deepEqual(board.rows, pool.slice(0,4));
  assert.equal(board.expiresAt, now + hour);
  assert.equal(selectBoard([], pool, 36, now + hour).lead, pool[0]);
  assert.equal(selectBoard([], [], 36, now).lead, undefined);
});

test('editorial priority beats feed order, and digest stories cannot repeat in the rotating rows', () => {
  const pool = [item('github-ai', 1, {score: 91, hot:true}), item('official', 6, {firstParty:true}),
    item('report', 5, {alsoOn:['another source']})];
  const board = selectBoard([], pool, 36, now);
  assert.equal(board.lead, pool[1]);
  assert.deepEqual(board.rows, [pool[0],pool[2]]);
  assert.equal(board.expiresAt, now + 18 * hour);
  assert.deepEqual(selectBoard([], pool.slice().reverse(), 36, now).lead, board.lead);
});

test('a single priority lead supersedes the digest, then restores it on dismissal or expiry', () => {
  const a = item('first', 35), b = item('higher', 1);
  const pool = [item('news', 5), item('news2', 7)];
  const first = selectBoard([a], pool, 36, now);
  assert.equal(first.lead, a);
  assert.equal(first.expiresAt, now + hour);
  assert.equal(first.kind, 'breaking');
  assert.deepEqual(first.rows, pool);
  const replaced = selectBoard([b, a], pool, 36, now);
  assert.equal(replaced.lead, b);
  assert.deepEqual(replaced.rows, [a, ...pool]);
  assert.equal(selectBoard([], pool, 36, now).lead, pool[0]);
  const expired = selectBoard([a], pool, 36, now + hour);
  assert.equal(expired.lead, pool[0]);
  assert.deepEqual(expired.rows, [a, pool[1]]);
});

test('model order drives the one visible headline, with immediate promotion and expiry', () => {
  const official = item('official', 1, { firstParty: true });
  const discovery = item('discovery', 23);
  const urgent = item('urgent', 0);
  const ranked = ['discovery', 'official'];
  const pick = (items: SignalItem[], t = now, order = ranked) => selectBoard([], items, 36, t, true, order);
  assert.equal(pick([official, discovery]).lead, discovery);
  assert.deepEqual(pick([official, discovery]).rows, [official]);
  assert.equal(pick([official]).lead, official);
  assert.equal(pick([official, discovery], now + hour).lead, official);
  assert.equal(pick([official], now, []).lead, undefined);
  assert.equal(selectBoard([urgent], [official, discovery], 36, now, true, ranked).lead, urgent);
});

test('an ordinary Trending repository cannot win by including 开源 or recording a recent fetch', () => {
  const repo = item('github-ai', 0, {titleZh:'Moltskin-Browser：开源防检测指纹浏览器', hot:true, score:87});
  const update = item('qbit', 2, {titleZh:'OpenAI 新功能支持用 iPhone 开发 App', score:78});
  for (const order of [undefined, ['github-ai', 'qbit']]) {
    const selected = selectBoard([], [repo, update], 36, now, true, order);
    assert.equal(selected.lead, update);
    assert.deepEqual(selected.rows, [repo]);
  }
  assert.equal(selectBoard([], [repo], 36, now).lead, undefined);
});

const { boardPages } = await import(pathToFileURL('public/board.js').href);
const rows = (ids: string): SignalItem[] => Array.from(ids, id => item(id, 1));
const plan = (ids: string, previous: string[], index: number, seen = new Map<string, number>()) => {
  const pool = rows(ids);
  const result = boardPages(pool, new Map(pool.map(it => [it.id, 1])), 4, 4, previous.map(rows), index, seen);
  return { index: result.index, pages: result.pages.map((page: SignalItem[]) => page.map(it => it.id).join('')) };
};

test('clearing the final page starts with the oldest screen, never the preceding screen', () => {
  const viewed = new Map(Array.from('abcdefgh', (id, i) => [id, i + 1] as const));
  assert.deepEqual(plan('hgfedcba', ['abcd','efgh','i'], 2, viewed), { index:0, pages:['abcd','efgh'] });
  assert.deepEqual(plan('', ['a'], 0), { index:0, pages:[] });
});

test('incoming updates keep the screen in place and fill vacancies with unseen stories first', () => {
  const viewed = new Map(Array.from('abcdefghij', (id, i) => [id, i + 1] as const));
  const pages = ['abcd', 'efgh', 'ij'];
  assert.deepEqual(plan('jiakdgfhecbl', pages, 1, viewed), { index:1, pages:['abcd','efgh','klij'] });
  assert.deepEqual(plan('jiakdgfcb', pages, 1, viewed), { index:1, pages:['abcd','fgki','j'] });
  assert.deepEqual(plan('jibkda', pages, 1, viewed), { index:1, pages:['abd','kij'] });
  assert.deepEqual(plan('kij', pages, 2, viewed), { index:0, pages:['ijk'] });
  assert.deepEqual(plan('ahik', [], 0, viewed), { index:0, pages:['kahi'] });
});

test('repagination keeps each live ID once when a story changes height or source', () => {
  const pool = rows('abcdef');
  pool[1].relatedIds = ['old'];
  const { pages } = boardPages(pool, new Map(pool.map(i => [i.id, i.id === 'a' ? 4 : 2])),
    4, 4, [], 0, new Map([['old', 1]]));
  assert.deepEqual(pages.map((page: SignalItem[]) => page.map(it => it.id).join('')), ['a','cd','ef','b']);
});
