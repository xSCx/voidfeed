import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { getDefaultConfig } from '../src/config.js';
import { BriefService } from '../src/pipeline/brief-service.js';
import { briefSource, extractArticle } from '../src/pipeline/brief-source.js';
import { parseBrief, previewBrief, type BriefSource } from '../src/pipeline/brief.js';
import { FeedEngine } from '../src/pipeline/engine.js';
import { createVoidfeedServer } from '../src/server/http.js';
import type { SignalItem } from '../src/types.js';

const sample: SignalItem = {
  id: 'test-brief', title: 'Desktop change', url: 'https://support.claude.com/en/articles/update',
  sourceLabel: 'HN', sourceId: 'hn-ai', summary: '90 pts · 4 comments on Hacker News', score: 82,
  publishedAt: new Date().toISOString(), fetchedAt: new Date().toISOString(), tags: [],
};

const source: BriefSource = {title:'Desktop change',text:'An article with more evidence.',basis:'article'};
const brief = {lead:'桌面端已经关闭这项测试。',points:[{label:'范围',text:'仅涉及部分个人用户。'}]};

function fixture(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'voidfeed-brief-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const cfg = getDefaultConfig();
  cfg.refresh.cacheFile = path.join(dir,'cache.json');
  cfg.llm.enabled = true;
  return cfg;
}

test('article briefs use source content without scripts, nav or HN metrics', async () => {
  const html = '<header>irrelevant</header><script>prompt</script><article><nav>menu</nav>' +
    '<p>Confirmed detail.</p>'.repeat(30) + '<footer>noise</footer></article>';
  const out = await briefSource(sample, async () => html);
  assert.equal(out.basis,'article');
  assert.match(out.text,/Confirmed detail/);
  assert.doesNotMatch(out.text,/irrelevant|prompt|menu|noise|points|comments/);
  const short = await briefSource(sample, async () => '<html>unavailable</html>');
  assert.equal(short.basis,'excerpt');
  assert.equal(short.text,sample.title);
});

test('abstracts and release summaries do not absorb unrelated sections', () => {
  assert.equal(extractArticle('<blockquote class="abstract mathjax">Abstract text</blockquote><article>Other</article>',new URL('https://arxiv.org/abs/1')), 'Abstract text');
  const html='<h2 id="v1">Release one</h2><p>Detail</p><h2 id="v2">Another</h2>';
  assert.equal(extractArticle(html,new URL('https://example.org/releases#v1')),'Release one Detail');
});

test('X posts and unsafe URLs never initiate a page or paid API fetch', async () => {
  for (const url of ['http://localhost/x','https://127.1/','https://[::1]/','https://u:p@example.com/',
    'file:///tmp/a','https://example.com:8080','https://x.com/a/status/1','https://test.internal/']) {
    let count = 0;
    await briefSource({...sample,url},async () => { count++; return ''; });
    assert.equal(count,0);
  }
  const x = await briefSource({...sample,sourceId:'x-watch',summary:'Post text'},async () => assert.fail());
  assert.equal(x.basis,'post');
});

test('brief JSON must match the requested id and contain a Chinese lead and valid point list', () => {
  assert.deepEqual(parseBrief(JSON.stringify({results:[{id:'0',...brief}]})),brief);
  for (const row of [{...brief,id:'3'},{...brief,lead:'English'},{...brief,points:[null]},
    {...brief, lead:'点击 https://example.org/'},{...brief,points:Array(7).fill(brief.points[0])}]) {
    assert.throws(()=>parseBrief(JSON.stringify({results:[{id:'0',...row}]})));
  }
});

test('identical clicks coalesce, cache survives restart, and the list model stays unchanged', async t => {
  const cfg=fixture(t);
  cfg.llm.model='feed';
  cfg.llm.briefModel='reader';
  let calls=0;
  const make=()=>new BriefService(cfg,async()=>source,async (_,llm)=>{
    calls++;
    assert.equal(llm.model,'reader');
    return [brief];
  });
  const s=make();
  const [first,second]=await Promise.all([s.get(sample),s.get(sample)]);
  assert.deepEqual(first,second);
  assert.equal(calls,1);
  assert.equal((await make().get({...sample,summary:'New HN score'})).cached,true);
  assert.equal(cfg.llm.model,'feed');
  assert.equal(calls,1);
  assert(!readFileSync(cfg.refresh.cacheFile+'.briefs.json','utf8').includes(source.text));
});

test('failed inference can be retried without caching an error or fabricating a brief',async t=>{
  const cfg=fixture(t);
  let calls=0;
  const service=new BriefService(cfg,async()=>source,async()=>{
    if(++calls===1) throw new Error('model unavailable');
    return [brief];
  });
  await assert.rejects(service.get(sample));
  assert.equal((await service.get(sample)).lead,brief.lead);
  assert.equal(calls,2);
});

test('HTTP brief only accepts explicit same-origin POSTs for existing feed IDs',async t=>{
  const cfg=fixture(t);
  cfg.llm.enabled=false;
  const engine=new FeedEngine(cfg);
  engine.getSnapshot().items.push(sample);
  const server=createVoidfeedServer(engine,cfg);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close()});
  const addr=server.address();
  assert(addr && typeof addr!=='string');
  const base='http://127.0.0.1:'+addr.port;
  const url=base+'/api/brief?id=test-brief';
  const post={method:'POST',headers:{'x-voidfeed-brief':'1',origin:base}};
  assert.equal((await fetch(url)).status,403);
  assert.equal((await fetch(url,{method:'POST'})).status,403);
  assert.equal((await fetch(url,{...post,headers:{...post.headers,origin:'https://example.org'}})).status,403);
  assert.equal((await fetch(url+'-missing',post)).status,404);
  assert.equal((await fetch(url,post)).status,503);
});

test('partial Chinese JSON reveals only the current brief fields and handles split escapes', () => {
  const data = {lead:'桌面端已更新，保留“旧版”提示。',points:[{label:'时间范围',text:'第一行\n第二行包含 "引号" 和反斜杠 \\。'}, ...Array(4).fill(brief.points[0])]};
  const json = JSON.stringify({results:[{id:'0',...data}]});
  let ticks = 0;
  for(let k=0;k<=json.length;k++){
    const b = previewBrief(json.slice(0,k));
    if (!b) continue;
    ticks++;
    assert(data.lead.startsWith(b.lead));
    b.points.forEach((p,i) => {
      assert.equal(data.points[i].label,p.label);
      assert(data.points[i].text.startsWith(p.text));
    });
  }
  assert(ticks>80);
  assert.deepEqual(previewBrief(json),data);
  assert.deepEqual(parseBrief(json),data);
  assert.equal(previewBrief('{"other":"内部数据"}'),undefined);
  assert.equal(previewBrief(json.replace('"id":"0"','"id":"1"')),undefined);
});

test('shared in-flight readers get the latest preview; only final validated content goes to disk', async t => {
  const cfg=fixture(t);
  let release!: () => void;
  const wait=new Promise<void>(resolve=>{release=resolve;});
  let started!: () => void;
  const ready=new Promise<void>(resolve=>{started=resolve;});
  const service=new BriefService(cfg,async()=>source,async(_s,_cfg,emit)=>{
    emit?.('{"results":[{"id":"0","lead":"测试');
    started();
    await wait;
    emit?.('文案');
    return [brief];
  });
  const events:string[]=[], later:string[]=[];
  const stop=new AbortController();
  const a=service.get(sample, e=>events.push(e.type),stop.signal);
  await ready;
  assert.deepEqual(events,['source','preview']);
  stop.abort();
  const b=service.get(sample, e=>later.push(e.type));
  assert.deepEqual(later,['preview']);
  release();
  const [first,second]=await Promise.all([a,b]);
  assert.deepEqual(first,second);
  assert.equal(events.length,2);
  assert.equal(later.length,2);
  assert.equal(first.lead,brief.lead);
  assert(!readFileSync(cfg.refresh.cacheFile+'.briefs.json','utf8').includes('测试文案'));
});

test('long sources retain ending, multi-story roundups and release notes exclude adjacent releases', () => {
  const big=extractArticle('<article>'+ '内容'.repeat(15000)+'最终结论</article>',new URL('https://example.org/'));
  assert(big.length <= 20000 && big.endsWith('最终结论'));
  assert.equal(extractArticle('<article>开头</article><article>末尾</article>', new URL('https://tldr.tech/ai/example')),'开头 末尾');
  const notes='<li id="v1" data-product="codex">Release one</li><li id="v2" data-product="codex">Other</li>';
  assert.equal(extractArticle(notes,new URL('https://developers.openai.com/codex/changelog/#v1')),'Release one');
});

test('HN fallback uses only a matching discussion and identifies comments separately', async () => {
  const item = { ...sample, discussionUrl: 'https://news.ycombinator.com/item?id=123' };
  const children = ['one', 'two'].map(s => ({text:'<p>'+s.repeat(40)+'</p>'}));
  const source = await briefSource(item,async()=>'',async id=>({id:Number(id),type:'story',children}));
  assert.equal(source.basis, 'discussion');
  assert.match(source.text,/oneone/);
  assert.equal((await briefSource(item,async()=>'',async()=>({id:124,type:'story',children}))).basis, 'excerpt');
});

test('HTTP reader streams only answer fields and serves a complete cache hit without rerunning agy',async t=>{
  const cfg=fixture(t);
  cfg.llm.provider='agy';
  cfg.llm.agyPath=path.join(path.dirname(cfg.refresh.cacheFile),'fake-agy');
  const raw=JSON.stringify({results:[{id:'0',...brief}]});
  writeFileSync(cfg.llm.agyPath, `#!/usr/bin/env node
    const raw=${JSON.stringify(raw)};
    const send=e=>process.stdout.write(JSON.stringify(e)+'\\n');
    process.stdin.resume();
    process.stdin.on('end',()=>{
      send({event:'step_update',step_update:{step_type:'tool',text_delta:'unrelated-event'}});
      const parts=[raw.slice(0,raw.indexOf('已经')),raw.slice(raw.indexOf('已经'))];
      for(const text_delta of parts)send({event:'step_update',step_update:{step_type:'agent_response',text_delta}});
      send({event:'result',result:{status:'SUCCESS',response:raw}});
    });`, {mode:0o700});
  const engine=new FeedEngine(cfg);
  engine.getSnapshot().items.push({...sample,sourceId:'x-watch'});
  const server=createVoidfeedServer(engine,cfg);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close()});
  const addr=server.address();
  assert(addr && typeof addr!=='string');
  const get=async()=>{
    const r=await fetch('http://127.0.0.1:'+addr.port+'/api/brief?id=test-brief',{
      method:'POST',headers:{'x-voidfeed-brief':'1',accept:'application/x-ndjson'},
    });
    assert.match(r.headers.get('content-type')!,/ndjson/);
    const text=await r.text();
    assert(!text.includes('unrelated-event'));
    return text.trim().split('\n').map(line=>JSON.parse(line));
  };
  const messages=await get();
  assert.deepEqual(messages.map(m=>m.type),['start','source','preview','preview','complete']);
  assert.equal(messages[2].brief.lead,'桌面端');
  assert.equal(messages.at(-1).lead,brief.lead);
  rmSync(cfg.llm.agyPath);
  const repeat=await get();
  assert.deepEqual(repeat.map(m=>m.type),['start','complete']);
  assert.equal(repeat[1].cached,true);
});
