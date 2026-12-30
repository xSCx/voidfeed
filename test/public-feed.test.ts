import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { DEFAULT_SOURCES, loadConfig } from '../src/config.js';
import { dedupeAndRank } from '../src/pipeline/dedupe.js';
import { mergeEvents } from '../src/pipeline/events.js';
import { parseRssSignals } from '../src/sources/rss.js';
import { XWatchAdapter, watchStatus } from '../src/sources/x-watch.js';
import type { SignalItem, SourceConfig } from '../src/types.js';

const nowMs = Date.parse('2026-12-28T00:00:00Z');
const iso = (n = 0) => new Date(nowMs - n * 3600000).toISOString();
const options = { maxItems: 48, retentionHours: 168, nowMs, sources: DEFAULT_SOURCES };
function signal(id: string, sourceId: string, title: string, overrides: Partial<SignalItem> = {}): SignalItem {
  return { id, sourceId, sourceLabel: sourceId, title, publishedAt: iso(1), fetchedAt: iso(),
    url: 'https://example.org/' + id, score: 80, tags: [], ...overrides };
}

test('example and built-in sources match, paid watch stays off', () => {
  const { config } = loadConfig('voidfeed.example.yaml');
  assert.equal(config.sources.some(s => s.type === 'x-watch'), false);
  assert.equal(config.refresh.maxItems, 100);
  assert.equal(new Set(DEFAULT_SOURCES.map(s => s.id)).size, DEFAULT_SOURCES.length);
  assert.deepEqual(config.sources.map(s => s.id).sort(), DEFAULT_SOURCES.map(s => s.id).sort());
  for (const sources of [config.sources, DEFAULT_SOURCES]) {
    assert.equal(sources.find(s => s.id === 'ainews-x')?.limit, 100);
    assert(sources.every(s => s.poolLimit === undefined));
  }
});

test('official listing parsers preserve article, date and changelog section links', () => {
  const [anthropic] = parseRssSignals('<li data-listing-row="1"><a href="/news/agent"><h3>Agent update</h3></a><time>Dec 26, 2026</time></li>',
    DEFAULT_SOURCES.find(s => s.id === 'anthropic-news')!);
  assert.equal(anthropic.url, 'https://www.anthropic.com/news/agent');
  assert.equal(anthropic.publishedAt, '2026-12-26T00:00:00.000Z');
  const [ds] = parseRssSignals('<article><h2 id="date-2026-12-27">Date</h2><h3>New tools</h3><p>An update for developers</p></article>',
    DEFAULT_SOURCES.find(s => s.id === 'deepseek')!);
  assert.equal(ds.url, 'https://api-docs.deepseek.com/updates/#date-2026-12-27');
  assert.throws(() => parseRssSignals('<html>oops</html>', DEFAULT_SOURCES.find(s => s.id === 'deepseek')!));
});

test('release feeds skip pre-releases, keep stable product names and avoid conflating versions', () => {
  const src = DEFAULT_SOURCES.find(s => s.id === 'ollama')!;
  const xml = '<feed>' + ['v1.2.3-rc1','v1.2.3','v1.2.4','v1.2.5-preview.8'].map(v =>
    `<entry><title>${v}</title><link href="https://example.org/${v}"/><published>${iso(2)}</published></entry>`).join('') + '</feed>';
  assert.deepEqual(dedupeAndRank(parseRssSignals(xml, src),options).map(r=>r.title), ['Ollama 1.2.3','Ollama 1.2.4']);
  const releases = parseRssSignals('<rss>' + ['0.179.0','0.180.0'].map(v =>
    `<item><title>Codex CLI Release: ${v}</title><link>https://developers.openai.com/codex/changelog/#${v}</link><pubDate>${iso()}</pubDate><description>${v}</description><content:encoded>Useful new compiler features and options</content:encoded></item>`).join('') + '</rss>',
    DEFAULT_SOURCES.find(s => s.id === 'codex')!);
  assert.equal(dedupeAndRank(releases,options).length, 2);
  assert.equal(releases[0].summary, 'Useful new compiler features and options');
});

test('official first, no repeated score boost, outdated digest drops out and chart age survives', () => {
  const vendor = signal('v','deepmind','Release of the agent toolkit',{firstParty:true});
  const article = signal('h','hn-ai',vendor.title,{score:100});
  const old = signal('digest','ainews-x','A recap from last week',{publishedAt:iso(99)});
  const ranked = dedupeAndRank([article, vendor, old],options);
  assert.equal(ranked.length,1);
  assert.equal(ranked[0].id,'v');
  assert.equal(dedupeAndRank([...ranked, article],options)[0].score, ranked[0].score);
  const first = signal('chart','github-ai','Project on the daily chart',{publishedAt:iso(23)});
  assert.equal(dedupeAndRank([{...first,publishedAt:iso()},first],options)[0].publishedAt,iso(23));
});

test('headline grouping handles paraphrases and translations but rejects malformed groups, unrelated versions and private items', () => {
  const a = signal('a','hn-ai','New developer app for agents');
  const b = signal('b','codex','发布开发者工具',{firstParty:true});
  const c = signal('c','hn-ai','Different wording',{sourceLabel:'X · HN'});
  const d = signal('d','x-home','Private',{fromExtension:true});
  assert.equal(mergeEvents([a,b,c,d],[[0,99],[0,3],[1,1]]).length,4);
  const grouped = mergeEvents([a,b,c,d],[[0,1],[1,2]]);
  assert.equal(grouped.length,3);
  assert.deepEqual(grouped[0].alsoOn,['hn-ai']);
  assert.equal(mergeEvents([a,c],[[0,1]])[0].alsoOn,undefined);
  assert.equal(mergeEvents([{...a,title:'Codex 1.2.5'},{...b,title:'Codex 1.2.6'}],[[0,1]]).length,2);
});

test('default feed mixes sources without hiding stories, explicit source caps still work', () => {
  const rows = 'abcdefgh'.split('').map((id,i)=>signal(id,'github-ai','project'+id,{score:95-i}));
  const rest = ['alpha','beta','gamma','delta'].map(id=>signal(id,id,id));
  const ranked = dedupeAndRank([...rows,...rest],options);
  assert.equal(ranked.filter(r=>r.sourceId==='github-ai').length,8);
  assert.equal(new Set(ranked.slice(0,5).map(r=>r.sourceId)).size,5);
  const capped = dedupeAndRank(rows, {...options, sources: [{id:'github-ai', type:'github', label:'GH', poolLimit:5}]});
  assert.equal(capped.length, 5);
});

function watch(t:TestContext):SourceConfig {
  const dir=mkdtempSync(join(tmpdir(),'voidfeed-watch-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'watch.yaml');
  writeFileSync(file, JSON.stringify({refresh:{cacheFile:join(dir,'test.json')},
    xWatch:{enabled:true,handles:['@OpenAI','karpathy'],dailyReads:12,totalReads:14}}));
  return loadConfig(file).config.sources.find(s=>s.type==='x-watch')!;
}

test('X watch rotates 50 unique accounts in ten batches and rejects a 51st before querying', async t => {
  const handles = Array.from({ length: 50 }, (_, i) => 'author' + i);
  const src = { ...watch(t), handles, accountsPerRefresh: 5, dailyReads: 100, totalReads: 2000 };
  assert.equal(src.poolLimit, undefined);
  let time = nowMs;
  const queried: string[] = [];
  const adapter = new XWatchAdapter(async url => {
    queried.push(new URL(url).searchParams.get('query')!.split(' ')[0]);
    return { meta: { result_count: 0 } };
  }, () => time, () => 'fake');
  await assert.rejects(adapter.fetch({ ...src, handles: [...handles, 'extra'] }), /1–50/);
  for (let i = 1; i <= 10; i++) {
    await adapter.fetch(src);
    assert.equal(queried.length, 5 * i);
    time += 15 * 60_000;
  }
  assert.deepEqual(queried, handles.map(h => 'from:' + h));
});

test('mock X search rotates handles, excludes replies and reposts, persists large IDs and limits reads across restarts', async t=>{
  const src=watch(t);
  let time=nowMs;
  const urls:URL[]=[];
  const mock=async (url:string)=>{
    urls.push(new URL(url));
    return {data:[1,2].map(n=>({id:'200000000000000000'+n, text:'Release announcement '+n,created_at:iso()})),meta:{result_count:2}};
  };
  const read=()=>new XWatchAdapter(mock,()=>time,()=> 'fake-only').fetch(src);
  assert.equal((await read()).length,2);
  assert.equal((await read()).length,0);
  time+=900000;
  await read();
  time+=900000;
  await read();
  assert.equal(urls.length,2);
  assert.equal(urls[0].searchParams.get('query'),'from:openai -is:reply -is:retweet');
  assert.equal(urls[1].searchParams.get('query'),'from:karpathy -is:reply -is:retweet');
  assert.equal(urls[0].searchParams.has('expansions'),false);
  time+=86400000;
  await read();
  assert.equal(urls[2].searchParams.get('since_id'),'2000000000000000002');
  time+=86400000;
  await read();
  assert.equal(urls.length,3);
  assert(!readFileSync(src.watchLedger!,'utf8').includes('fake-only'));
});

test('X watch is opt-in and reserves reads on ambiguous failures, invalid state fails closed',async t=>{
  const src=watch(t);
  let calls=0;
  const adapter=new XWatchAdapter(async()=>{calls++;throw new Error('timeout')},()=>nowMs,()=> 'test');
  await adapter.fetch({...src,enabled:false});
  await assert.rejects(adapter.fetch({...src,handles:['test OR from:bad']}));
  assert.equal(calls,0);
  await assert.rejects(adapter.fetch(src));
  assert.equal(JSON.parse(readFileSync(src.watchLedger!,'utf8')).total,10);
  writeFileSync(src.watchLedger!, '{}');
  await assert.rejects(adapter.fetch(src));
  assert.equal(calls,1);
});

test('X watch shows counts, no secrets, and checks limits before credential access', async t => {
  const src = watch(t);
  let credentials = 0;
  const read = new XWatchAdapter(async () => ({
    data: [{id: '9000000000000000111', text: 'An original update from a public account', created_at: iso()}],
    meta: {result_count: 1},
  }), () => nowMs, async () => { credentials++; return 'test-secret'; });
  assert.equal(watchStatus(src, nowMs).state, 'waiting');
  await read.fetch(src);
  await read.fetch(src);
  assert.equal(credentials, 1);
  const status = watchStatus(src, nowMs);
  assert.equal(status.state, 'active');
  assert.equal(status.daily, 1);
  assert.equal(status.total, 1);
  assert.equal(watchStatus(src, nowMs + 86400000).daily, 0);
  assert.doesNotMatch(JSON.stringify(status), /test-secret|9000000000000000111|test.json/);
});

test('X watch exposes HTTP status without echoing remote errors or credentials', async t => {
  const src = watch(t);
  const read = new XWatchAdapter(async () => { throw new Error('HTTP 403 token-private'); }, () => nowMs, () => 'test');
  await assert.rejects(read.fetch(src), {message: 'X API HTTP 403'});
  assert.equal(watchStatus(src, nowMs).daily, 10);
  assert.equal(watchStatus(src, nowMs).state, 'error');
});

test('batch watch filters mixed accounts before billing and checks untouched accounts next', async t => {
  const src = { ...watch(t), handles: ['ClaudeDevs','elonmusk','ivanleomk','trq212'], aiOnlyHandles: ['elonmusk'],
    accountsPerRefresh: 2, dailyReads: 30, totalReads: 2000 };
  let now = nowMs;
  const queries: string[] = [];
  const adapter = new XWatchAdapter(async url => {
    queries.push(new URL(url).searchParams.get('query')!);
    return {meta:{result_count:0}};
  }, () => now, () => 'fake');
  await adapter.fetch(src);
  await adapter.fetch(src);
  assert.equal(queries.length,2);
  assert.match(queries[1], /^from:elonmusk \(.*Grok OR xAI.*\) -is:reply -is:retweet$/);
  now += 900000;
  await adapter.fetch(src);
  assert.deepEqual(queries.slice(2),['from:ivanleomk -is:reply -is:retweet','from:trq212 -is:reply -is:retweet']);
  assert.equal(watchStatus(src,now).daily,0);
});

test('partial X response preserves previous results and charges a failed page conservatively', async t => {
  const src = { ...watch(t), accountsPerRefresh: 2, dailyReads: 20, totalReads: 2000 };
  let count = 0;
  const adapter = new XWatchAdapter(async () => {
    if (count++) throw new Error('HTTP 429 too many requests');
    return {data:[{id:'87654321',text:'New engineering tool for agents',created_at:iso()}],meta:{result_count:1}};
  }, () => nowMs, () => 'fake');
  const posts = await adapter.fetch(src);
  assert.equal(posts.length,1);
  assert.equal(watchStatus(src,nowMs).daily,11);
  assert.equal(watchStatus(src,nowMs).state,'error');
});

test('verbatim watch subset preserves short and long post text, including links and newlines', async t => {
  const src = { ...watch(t), verbatimHandles: ['@OPENAI'], accountsPerRefresh: 2, dailyReads: 100, totalReads: 2000 };
  const original = 'Here is a test!\n\n' + 'long post '.repeat(80) + 'https://t.co/example #AI';
  const fields: string[] = [];
  const adapter = new XWatchAdapter(async url => {
    fields.push(new URL(url).searchParams.get('tweet.fields')!);
    return {data:[
      {id:'123',text:'Truncated text…',note_tweet:{text:original},created_at:iso()},
      {id:'124',text:'发布了！',created_at:iso()},
    ],meta:{result_count:2}};
  },()=>nowMs,()=> 'fake');
  await assert.rejects(adapter.fetch({...src,verbatimHandles:['unlisted']}), /Unwatched/);
  const items = await adapter.fetch(src);
  assert.deepEqual(fields,['created_at,note_tweet','created_at']);
  assert.deepEqual(items.map(i=>i.postText),[original,'发布了！',undefined]);
  assert.equal(items[2].title,'Truncated text…');
});

test('each X budget day checks original authors before newly added or stale summary accounts',async t=>{
  const src = {...watch(t),handles:['new','a','b','c'],verbatimHandles:['A','b','c'],accountsPerRefresh:2,dailyReads:100,totalReads:2000};
  let time=nowMs+3600000;
  const authors:string[]=[];
  const api=new XWatchAdapter(async url=>{
    authors.push(new URL(url).searchParams.get('query')!.split(' ')[0]);
    return {meta:{result_count:0}};
  },()=>time,()=> 'test');
  await api.fetch(src);
  time+=900000;
  await api.fetch(src);
  assert.deepEqual(authors,['from:a','from:b','from:c','from:new']);
  time+=86400000;
  await api.fetch({...src,handles:['never',...src.handles]});
  assert.deepEqual(authors.slice(-2),['from:a','from:b']);
});

test('temporary X budget is limited to originals, expires on schedule and cannot raise the total cap',async t=>{
  let time=nowMs+3600000;
  const until=nowMs+12*3600000;
  const src={...watch(t),handles:['new','a','b'],verbatimHandles:['a','b'],accountsPerRefresh:3,
    dailyReads:100,totalReads:2000,verbatimCatchUp:{until:new Date(until).toISOString(),dailyLimit:142}};
  writeFileSync(src.watchLedger!,JSON.stringify({day:iso().slice(0,10),daily:92,total:133,index:1,last:0,cursor:{}}));
  const authors:string[]=[];
  const api=new XWatchAdapter(async url=>{
    authors.push(new URL(url).searchParams.get('query')!.split(' ')[0]);
    return {data:Array.from({length:10},(_,i)=>({id:String(i+1),text:'example',created_at:iso()})),meta:{result_count:10}};
  },()=>time,()=> 'test');
  await api.fetch({...src,totalReads:140});
  assert.equal(authors.length,0);
  assert.equal(watchStatus(src,nowMs-1).dailyLimit,100);
  for(let i=0;i<4;i++) { await api.fetch(src); time+=900000; }
  assert.equal(authors.length,5);
  assert(!authors.includes('from:new'));
  const full=watchStatus(src,time);
  assert.equal(full.daily,142);
  assert.equal(full.total,183);
  assert.equal(full.state,'daily-limit');
  time=until;
  assert.equal(watchStatus(src,time).dailyLimit,100);
  await api.fetch({...src,verbatimCatchUp:{...src.verbatimCatchUp,dailyLimit:200}});
  assert.equal(authors.length,5);
  assert.equal(watchStatus(src,time+86400000).dailyLimit,100);
});

test('a partially spent batch cannot borrow the original-only budget for a summary',async t=>{
  const src={...watch(t),accountsPerRefresh:2,verbatimHandles:['OpenAI'],totalReads:2000,dailyReads:10,
    verbatimCatchUp:{until:iso(-10),dailyLimit:60}};
  let calls=0;
  const api=new XWatchAdapter(async ()=>{
    calls++;
    return {data:[{id:'101',text:'Short',created_at:iso()}],meta:{result_count:1}};
  },()=>nowMs,()=> 'test');
  assert.equal((await api.fetch(src)).length,1);
  assert.equal(calls,1);
});

test('17 original accounts are queried before all 33 summary accounts even if the latter are untouched',async t=>{
  const original = Array.from({length:17},(_,i)=>'orig'+i);
  const added = Array.from({length:33},(_,i)=>'new'+i);
  const src = {...watch(t), handles:[...added,...original], verbatimHandles:original, accountsPerRefresh:5, dailyReads:100,totalReads:2000};
  writeFileSync(src.watchLedger!,JSON.stringify({day:iso(24).slice(0,10),daily:92,total:133,index:17,last:nowMs-3600000,cursor:{},
    checked:Object.fromEntries(original.map(h=>['@'+h,nowMs-3600000]))}));
  let now=nowMs;
  const checked:string[]=[];
  const api=new XWatchAdapter(async url=>{
    const query=new URL(url).searchParams;
    const handle=query.get('query')!.split(' ')[0].slice(5);
    checked.push(handle);
    assert.equal(query.get('tweet.fields')!.includes('note_tweet'),original.includes(handle));
    return {meta:{result_count:0}};
  },()=>now,()=> 'test');
  for(let i=0;i<10;i++) {
    await api.fetch(src);
    now+=15*60_000;
  }
  assert.deepEqual(checked,[...original,...added]);
});
