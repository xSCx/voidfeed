import assert from 'node:assert/strict';
import test from 'node:test';
import { getDefaultConfig } from '../src/config.js';
import { headlineCandidates, rankHeadlines } from '../src/pipeline/headline.js';
import type { SignalItem } from '../src/types.js';

const now = Date.parse('2026-12-29T06:22:45Z');
const llm = { ...getDefaultConfig().llm, enabled: true, provider: 'agy' as const };
const row = (id: string, changes: Partial<SignalItem> = {}): SignalItem => ({
  id, sourceId: id, sourceLabel: id, title: 'A concrete development', summary: 'Evidence',
  publishedAt: new Date(now - 3600000).toISOString(), fetchedAt: new Date(now).toISOString(),
  url: 'https://example.org', tags: [], score: 80, ...changes,
});

test('limit editorial comparison to recent public news with evidence', () => {
  const items = [row('social'), row('hn-ai'), row('last-day',{publishedAt:new Date(now-86400000).toISOString()}),
    row('private',{fromExtension:true}), row('future',{publishedAt:new Date(now+1).toISOString()}),
    row('github-ai'),row('chart'),row('cross',{sourceId:'github-ai',alsoOn:['press']}),row('article')];
  const selected = headlineCandidates(items,[{id:'social',label:'personal',type:'x-timeline'},
    {id:'chart',label:'trending',type:'github'}],now);
  assert.deepEqual(selected.map(i=>i.id), ['article','cross']);
});

test('compare the entire pool once and reuse the ordering across refreshes and reshuffles', async () => {
  const items = [row('z',{score:99}), row('a',{score:12,author:'not sent'})];
  let calls = 0;
  const ask = async (data: string) => {
    calls++;
    assert.equal(JSON.parse(data).length, 2);
    assert.doesNotMatch(data, /not sent|example.org|"score"/);
    return '{"order":[0,1]}';
  };
  const first = await rankHeadlines(headlineCandidates(items,[],now),llm,undefined,ask);
  assert.deepEqual(first?.ids,['a','z']);
  items[1].score = 50;
  const again = await rankHeadlines(headlineCandidates(items.reverse(),[],now),llm,first,ask);
  assert.equal(again, first);
  items[0].summary = 'Changed evidence';
  await rankHeadlines(headlineCandidates(items,[],now),llm,first,ask);
  assert.equal(calls, 2);
  assert.equal(await rankHeadlines(items,{...llm,enabled:false},first,ask),undefined);
  assert.equal(await rankHeadlines([],llm,first,ask),undefined);
  assert.equal(calls, 2);
});

test('reject invented or duplicate indices and respect a deliberate abstention', async () => {
  for (const order of [[-1], [1], [0,0], ['0'], [0.1], null]) {
    await assert.rejects(rankHeadlines([row('a')],llm,undefined,async()=>JSON.stringify({order})));
  }
  const none = await rankHeadlines([row('a')],llm,undefined,async()=>'{"order":[]}');
  assert.deepEqual(none?.ids,[]);
});
