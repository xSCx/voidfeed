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

const { nextRotation } = await import(pathToFileURL('public/board.js').href);
test('Agent WeChat cannot automatically repeat in a six-minute loop, even after an ID change', () => {
  const pages = ['abcd','efgh','ijkl','mnop','qrst','uvwx','yz12','3456'].map(rows);
  const seen = new Map<string, number>();
  let time = now;
  for (let i = 0; i < pages.length; i++) {
    for (const row of pages[i]) seen.set(row.id, time);
    if (i < 7) assert.deepEqual(nextRotation(pages,i,seen,45000,time),{page:i+1,delay:45000});
    time += 45000;
  }
  pages[0][0] = item('agent-wechat', 4, {relatedIds:['a']});
  assert.deepEqual(nextRotation(pages,7,seen,45000,time), {page:0, delay:24*60000});
  assert.deepEqual(nextRotation(pages,7,seen,45000,time+hour), {page:0, delay:180000});
  assert.equal(nextRotation([pages[0]],0,seen,45000,time),undefined);
});

test('new arrivals bypass a cooling page and remain accessible with manual back and next', () => {
  const seen = new Map(Array.from('abcd',id=>[id,now-60000] as const));
  const pool = rows('abcde');
  const { pages, index } = boardPages(pool, new Map(pool.map(i=>[i.id,1])),2,2,[rows('ab'),rows('cd')],0,seen,now);
  assert.deepEqual(pages.map((p:SignalItem[])=>p.map(i=>i.id).join('')), ['ab','e','cd']);
  assert.deepEqual(nextRotation(pages,index,seen,45000,now), {page:1,delay:45000});
  assert.deepEqual(nextRotation([rows('ab'),rows('cd'),rows('e')],0,seen,45000,now), {page:2,delay:45000});
});

const { prioritizeHighlights, refillRecap } = await import(pathToFileURL('public/board.js').href);
test('automatic recap promotes live rows without hiding the rest or duplicating the pinned lead', () => {
  const pool = rows('abcdefghijklmnopqrs');
  const board = selectBoard([],pool,36,now,true,['b']);
  const ordered = prioritizeHighlights(board.rows, ['q','b','d','q','gone']);
  const { pages } = boardPages(ordered,new Map(pool.map(i=>[i.id,1])),4,4,[],0,new Map(),now);
  assert.deepEqual(pages[0].map((i:SignalItem)=>i.id), ['q','d','a','c']);
  assert.equal(pages.length,5);
  assert.deepEqual([board.lead,...pages.flat()].map(i=>i.id).sort(), pool.map(i=>i.id));
});
test('recap replaces only the dismissed row and keeps its replacement across server updates', () => {
  const recap = { ids: ['a', 'b', 'c'], since: now - 12 * hour };
  const seen = new Map([['d', now]]);
  const first = refillRecap(recap, rows('acde'), seen);
  assert.deepEqual(first.recap.ids, ['a','e','c']);
  assert.equal(first.recap.refilled, true);
  const next = refillRecap(first.recap, rows('facde'), seen);
  assert.deepEqual(next.recap.ids, first.recap.ids);
  const waiting = refillRecap(next.recap, rows('e'), seen);
  assert.deepEqual(waiting.rows.map((i:SignalItem)=>i.id), ['e']);
  assert.deepEqual(refillRecap(waiting.recap, rows('efg'), seen).recap.ids, ['f','e','g']);
});

test('single dismissal can fill from other pages, skips oversized rows and never duplicates an ID', () => {
  const seen = new Map(Array.from('abcdef', (id,i)=>[id,now-100+i]));
  const refill = (ids:string, pages:string[], index:number) => {
    const pool = rows(ids);
    const result = boardPages(pool, new Map(pool.map(it => [it.id, it.id === 'z' ? 2 : 1])),
      2, 2, pages.map(rows), index, seen, now, 2);
    const order = result.pages.flat().map((r:SignalItem)=>r.id);
    assert.deepEqual([...order].sort(), [...ids].sort());
    return result.pages[result.index].map((r:SignalItem)=>r.id).join('');
  };
  assert.equal(refill('acdezg', ['ab','cd','ez','g'], 0), 'ag');
  assert.equal(refill('acde', ['ab','cd','e'], 0), 'ac');
  assert.equal(refill('abc', ['ab','cd'], 1), 'ca');
  assert.equal(refill('a', ['ab'], 0), 'a');
});
