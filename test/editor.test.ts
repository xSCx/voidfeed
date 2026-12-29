import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDefaultConfig } from '../src/config.js';
import type { SignalItem } from '../src/types.js';
import { dedupeAndRank } from '../src/pipeline/dedupe.js';
import { EventGrouper, mergeEvents } from '../src/pipeline/events.js';
import { History } from '../src/pipeline/history.js';
import { defaults, rankWeight, validRating } from '../src/pipeline/editor.js';
import { hnScore } from '../src/sources/hackernews.js';
import { collectEvidence } from '../src/pipeline/enrich.js';
import { briefSource, extractArticle, sampleText } from '../src/pipeline/brief-source.js';
import { highlights, ReturnWindow } from '../src/pipeline/recap.js';
import { FeedEngine } from '../src/pipeline/engine.js';
import { getSourceAdapter } from '../src/sources/index.js';

const now=Date.now(), hour=3600000;
const iso=(age=1)=>new Date(now-age*hour).toISOString();
const row=(id:string,title:string,extra:Partial<SignalItem>={}):SignalItem=>({
  id, title, url:'https://example.org/'+id, sourceId:id, sourceLabel:id,
  tags:[], publishedAt:iso(),fetchedAt:iso(0),score:70,...extra,
});
const options={nowMs:now,maxItems:48,retentionHours:168};
const official=row('vendor','Orion releases Nova 3.2',{firstParty:true,summary:'New audio model'});
const news=row('news','Orion 正式推出 Nova 3.2 多模态模型');
const hn=row('hn-ai','Community submission',{url:official.url,discussionUrl:'https://news.ycombinator.com/item?id=123'});
const fixture=(t:TestContext)=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vf-editor-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const cfg=getDefaultConfig();
  cfg.refresh.cacheFile=path.join(dir,'cache.json');
  cfg.display.showImages=false;
  return cfg;
};

test('same launch in two languages plus HN keeps one official card, discussion and attribution through repeated fetches',()=>{
  const first=dedupeAndRank([hn,news,official],options);
  assert.equal(first.length,1);
  const second=dedupeAndRank([official,news,...first,hn],options);
  assert.equal(second.length,1);
  assert.equal(second[0].id,'vendor');
  assert.equal(second[0].reports?.length,2);
  assert.equal(second[0].reports?.find(i=>i.id===hn.id)?.discussionUrl,hn.discussionUrl);
  assert.equal(second[0].summary, official.summary);
  assert(second[0].relatedIds?.includes(news.id));
});

test('reject over-broad AI matches, version bridges, launches versus later price changes, distribution and benchmarks',()=>{
  for(const title of ['Orion releases Nova 3.3','Orion releases Nova 3.2 Mini','Nova 3.2 API 上线',
    'Nova 3.2 降价','Nova 3.2 独立实测','撤回 Nova 3.2','Nova 3.2 上线 AI Gateway','Orion releases Vega 3.2']){
    const follow=row('later',title);
    assert.equal(mergeEvents([official,follow],[[0,1]]).length,2,title);
    assert.equal(dedupeAndRank([official,follow],options).length,2,title);
  }
  const linked=mergeEvents([row('u','Orion announcement'),official,row('new','New version of Nova 3.3')],[[0,1,2]]);
  assert.equal(linked.length,3);
  assert.equal(mergeEvents([official,{...news,publishedAt:iso(80)}],[[0,1]]).length,2);
});

test('merge paraphrases across title languages with a cached AI comparison, keeping private timeline rows outside',async()=>{
  const llm={...getDefaultConfig().llm,enabled:true};
  let calls=0;
  const compare=new EventGrouper(async payload=>{
    calls++;
    assert.doesNotMatch(payload,/personal post/);
    return '{"groups":[[0,1],[1,2]]}';
  });
  const items=[row('a','Update changes access'),row('b','服务扩大范围'),row('c','End of waitlist'),
    row('p','personal post',{privateTimeline:true})];
  for (const input of [items,[...items].reverse()]) {
    const out=await compare.merge(input,llm);
    assert.equal(out.length,2);
    assert.equal(out.find(i=>i.id==='a')?.reports?.length,2);
  }
  assert.equal(calls,1);
  assert.equal((await new EventGrouper(async()=>'{invalid').merge(items,llm)).length,4);
});

test('shared newsletter fallback, private copies and similar headlines do not contaminate public reports',()=>{
  const a=row('a','Budget updates',{sourceId:'ainews-x',discussionUrl:'https://example.org/a'});
  const b={...a,id:'b',title:'Audio launch'};
  assert.equal(dedupeAndRank([a,b],options).length,2);
  const secret=row('secret','private content',{url:official.url,fromExtension:true,score:100});
  const [combined]=dedupeAndRank([secret,official],options);
  assert(!JSON.stringify(combined).includes('secret'));
  assert(!combined.reports);
});

test('HN retains vote detail, AI value outranks popularity, and preferences shift the order',()=>{
  const scores=[155,226,364,480,870,1545].map(n=>hnScore(n));
  assert.equal(new Set(scores).size,6);
  const high=row('a','Codex developer guide',{value:90,score:55});
  const low=row('b','Popular post',{value:30,score:100});
  assert(rankWeight(high,now)>rankWeight(low,now));
  assert(rankWeight(high,now)>rankWeight(high,now,{...defaults,coding:10}));
  assert.deepEqual(validRating({value:140,category:'other'}),{value:undefined,category:undefined});
});

test('a README and primary article can coexist with attributed comments, never fetch private posts',async()=>{
  const article='<article class="markdown-body">'+('Repository installation instructions. '.repeat(10))+'</article>';
  assert.match(extractArticle(article,new URL('https://github.com/org/repo')),/installation/);
  const merged=dedupeAndRank([official,hn],options)[0];
  const source=await briefSource(merged,async()=>article,async()=>({id:123,type:'story',
    children:[{text:'Limitations '.repeat(20)},{text:'Experience '.repeat(20)}]}));
  assert.equal(source.basis,'article');
  assert.match(source.comments!,/Limitations/);
  const data=await collectEvidence([hn,{...hn,id:'private',fromExtension:true}],async i=>{
    assert(!i.fromExtension);
    return source;
  });
  assert.equal(data.size,1);
  const sample=sampleText('A'.repeat(3000)+'MIDDLE'+'Z'.repeat(3000),500);
  assert(sample.length<=500 && sample.includes('MIDDLE') && sample.endsWith('Z'));
});

test('public history survives restarts, expires, connects prior events and ignores X home feedback',t=>{
  const cfg=fixture(t);
  const h=new History(cfg);
  const prior=row('before','Codex desktop Agent preview',{publishedAt:iso(35)});
  h.remember([prior,row('secret','personal post',{privateTimeline:true}),row('stale','Old',{publishedAt:iso(91*24)})]);
  assert(!h.change('open','secret'));
  assert(h.change('original','before'));
  const reload=new History(cfg);
  assert.equal(reload.all().length,1);
  assert.equal(reload.related(row('next','Codex desktop launches today'))[0]?.id,'before');
  assert(reload.preferences.coding>defaults.coding);
  reload.change('less','before');
  assert(reload.preferences.coding<defaults.coding);
  reload.change('undo','before');
  assert.equal(reload.preferences.coding,defaults.coding);
  assert(!reload.change('save',undefined,{models:-1}));
  assert(reload.change('save',undefined,{...defaults,coding:35}));
  assert.equal(new History(cfg).preferences.coding,35);
});

test('dismissal covers later cross-source coverage after cache eviction and restart, but price change remains visible',async t=>{
  const cfg=fixture(t);
  cfg.sources=['news','vendor','next'].map(id=>({id,label:id,type:'rss',enabled:true,firstParty:id==='vendor'}));
  const adapter=getSourceAdapter('rss');
  let batch=[news];
  t.mock.method(adapter,'fetch',async(s:{id:string})=>batch.filter(i=>i.sourceId===s.id));
  const engine=new FeedEngine(cfg);
  await engine.refresh();
  assert.equal(engine.dismiss(['news']),1);
  fs.unlinkSync(cfg.refresh.cacheFile);
  batch=[official,row('next','Nova 3.2 降价')];
  const reopened=new FeedEngine(cfg);
  await reopened.refresh();
  assert.deepEqual(reopened.getVisibleItems().map(i=>i.id),['next']);
  assert.equal(reopened.history.all().length,2);
  assert.equal(reopened.restore(['vendor']),1);
  assert.equal(reopened.getVisibleItems().length,2);
});

test('catch-up is quiet without worthwhile news and only returns on daily or long breaks',()=>{
  const tracker=new ReturnWindow();
  const morning=new Date(2026,11,28,8).getTime();
  assert(tracker.observe(true,90,morning)?.daily);
  tracker.observe(false,90,morning+hour);
  assert.equal(tracker.observe(true,90,morning+hour*1.5),undefined);
  tracker.observe(false,90,morning+hour*2);
  tracker.observe(false,90,morning+hour*3);
  assert.equal(tracker.observe(true,90,morning+hour*4)?.since,morning+hour*2);
  assert.equal(highlights([news],now-2*hour,now,defaults).length,0);
  const batch=[row('private','hidden',{fromExtension:true,value:100}),row('old','old',{value:100,publishedAt:iso(5)}),
    ...['a','b','c','d'].map(id=>row(id,'Update',{value:84}))];
  assert.deepEqual(highlights(batch,now-2*hour,now,defaults).map(i=>i.id),['a','b','c']);
});

test('explicit publisher citation joins translations but never collapses a later benchmark or unrelated story',async()=>{
  const { citations }=await import('../src/pipeline/brief-source.js');
  const launch=row('primary','Dedicated safeguards for Nova',{url:'https://deepmind.google/blog/feature/',firstParty:true});
  const html='<article><a href="https://deepmind.google/blog/feature/?utm_source=ref">Source</a></article>';
  const report=row('qbit','谷歌给Nova能力上锁',{citedKeys:citations(html)});
  assert.equal(dedupeAndRank([launch,report],options).length,1);
  assert.equal(dedupeAndRank([launch,{...report,title:'Nova 独立实测'}],options).length,2);
  assert.equal(dedupeAndRank([launch,{...report,title:'谷歌发布新手机'}],options).length,2);
  assert.deepEqual(citations('<aside>'+html+'</aside>'),[]);
});
