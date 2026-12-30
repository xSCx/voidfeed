import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { getDefaultConfig, loadConfig } from '../src/config.js';
import { generateJson } from '../src/pipeline/model.js';
import { screenPersonalPosts } from '../src/pipeline/enrich.js';
import { writeBriefs } from '../src/pipeline/brief.js';
import { UsageService } from '../src/usage/service.js';
import { FeedEngine } from '../src/pipeline/engine.js';
import { createVoidfeedServer } from '../src/server/http.js';
import type { SignalItem } from '../src/types.js';

function temp(t:TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voidfeed demo & test-'));
  t.after(() => fs.rmSync(dir, {force:true, recursive:true}));
  return dir;
}

function configTool(home:string, ...args:string[]) {
  return spawnSync(process.execPath,['scripts/configure.mjs', ...args], {encoding:'utf8',env:{HOME:home,PATH:process.env.PATH}});
}

test('fresh install and sample have no AI, personal timeline, paid watch or log readers enabled', t => {
  const home = temp(t);
  assert.equal(configTool(home,'--write').status,0);
  for (const file of ['voidfeed.example.yaml',path.join(home,'.voidfeed/config.yaml')]) {
    const { config } = loadConfig(file);
    assert(!config.llm.enabled && !config.x.enabled && !config.usage.enabled && !config.display.showUsage);
    assert(!config.sources.some(s=>s.type==='x-watch' && s.enabled));
    assert.equal(config.ask,'copy');
    assert.equal(config.music.enabled,false);
  }
});

test('setup previews without writes, applies only selected options and never replaces a config', t => {
  const home = temp(t);
  const file = path.join(home,'.voidfeed/config.yaml');
  const args = ['--agent','claude','--usage','codex,claude','--lang','zh','--screen','2','--ask','inline'];
  assert.equal(configTool(home,...args).status,0);
  assert(!fs.existsSync(file));
  assert.equal(configTool(home,...args,'--write').status,0);
  assert.equal(fs.statSync(file).mode & 0o777,0o600);
  assert.notEqual(configTool(home,'--write').status,0);
  const { config } = loadConfig(file);
  assert.equal(config.llm.provider,'claude');
  assert.equal(config.llm.model,'');
  assert.equal(config.display.screen,2);
  assert.equal(config.ask,'inline');
  assert(config.usage.claude.enabled && config.usage.codex.enabled && !config.usage.agy.enabled);
});

test('incompatible options fail before creating any config', t => {
  const home = temp(t);
  for (const args of [['--agent','other'],['--agent','agy'],['--ask','inline'],['--x','--port','5000'],
    ['--agent','command'],['--usage','invalid'],['--screen','-1']]) {
    assert.notEqual(configTool(home,...args,'--write').status,0);
  }
  assert(!fs.existsSync(path.join(home,'.voidfeed/config.yaml')));
});

const story: SignalItem = {
  id:'one',sourceId:'news',sourceLabel:'News',title:'A test release',url:'https://example.org/release',
  summary:'A new test',publishedAt:new Date().toISOString(),fetchedAt:new Date().toISOString(),tags:[],score:80,
};

for (const provider of ['claude','codex','command'] as const) {
  test(provider + ' adapter passes prompts through stdin and handles both screening and reading', async t => {
    const dir = temp(t);
    const binaryPath = path.join(dir,'mock agent');
    fs.writeFileSync(binaryPath, `#!/usr/bin/env node
      const args=process.argv.slice(2);
      const input=require('fs').readFileSync(0,'utf8');
      const data=JSON.parse(input.trim().split('\\n').at(-1));
      if (!data[0].title || args.join(' ').includes('A test release') || process.env.VOIDFEED_TEST_SECRET) process.exit(1);
      if ('${provider}'==='claude' && (!args.includes('--tools') || args[args.indexOf('--tools')+1]!=='')) process.exit(1);
      if ('${provider}'==='codex' && (!args.includes('read-only') || args.at(-1)!=='-')) process.exit(1);
      if ('${provider}'==='command' && args[0]!=='hello world') process.exit(1);
      console.log(JSON.stringify({results:[{id:'0',keep:true,titleZh:'测试',summaryZh:'测试发布',lead:'测试发布',points:[]}]}));
    `, {mode:0o700});
    const llm = {...getDefaultConfig().llm,provider,enabled:true,binaryPath,args:['hello world']};
    process.env.VOIDFEED_TEST_SECRET = 'mock';
    t.after(()=>{delete process.env.VOIDFEED_TEST_SECRET;});
    assert.equal((await screenPersonalPosts([story],llm))[0].titleZh,'测试');
    assert.equal((await writeBriefs([{title:story.title,text:'body',basis:'article'}],llm))[0].lead,'测试发布');
    await assert.rejects(generateJson({...llm,binaryPath:path.join(dir,'missing')},'test','input'),/Agent unavailable/);
  });
}

test('Claude accounting deduplicates session copies and exposes neither content nor quotas', async t => {
  const sessionsDir=temp(t);
  const row = {type:'assistant',timestamp:new Date().toISOString(),message:{
    id:'msg-1',model:'claude-sonnet',content:'sensitive',usage:{
      input_tokens:8,cache_creation_input_tokens:7,cache_read_input_tokens:20,output_tokens:4,
    },
  }};
  for (const file of ['a','b']) fs.writeFileSync(path.join(sessionsDir,file+'.jsonl'),JSON.stringify(row)+'\n{');
  const usage = await new UsageService({agy:{enabled:false},codex:{enabled:false},claude:{enabled:true,sessionsDir}}).refresh();
  assert.equal(usage.providers.length,1);
  assert.equal(usage.providers[0].quotaSource,'none');
  assert.equal(usage.totals.last30d.totalTokens,39);
  assert(!JSON.stringify(usage).includes('sensitive'));
});

test('copy mode never launches a model and inline asks use only the selected endpoint', async t => {
  const config = getDefaultConfig();
  const dir=temp(t);
  config.refresh.cacheFile=path.join(dir,'cache.json');
  fs.writeFileSync(config.refresh.cacheFile,JSON.stringify({items:[story],sources:[],version:1}));
  let calls=0;
  const api=http.createServer((req,res)=>{
    assert.equal(req.url,'/v1/chat/completions');
    assert.equal(req.headers.authorization,'Bearer test');
    calls++;
    res.end(JSON.stringify({choices:[{message:{content:'{"answer":"ok"}'}}]}));
  });
  const server=createVoidfeedServer(new FeedEngine(config),config);
  const start=async (s:http.Server)=>{
    await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));
    t.after(()=>{s.close();});
    const address=s.address();
    assert(address && typeof address==='object');
    return 'http://127.0.0.1:'+address.port;
  };
  const origin=await start(server);
  const baseUrl=(await start(api))+'/v1';
  const old=process.env.NO_PROXY;
  process.env.NO_PROXY='127.0.0.1';
  process.env.VOIDFEED_TEST_KEY='test';
  t.after(()=>{delete process.env.VOIDFEED_TEST_KEY; if(old===undefined) delete process.env.NO_PROXY; else process.env.NO_PROXY=old;});
  const ask=()=>fetch(origin+'/api/ask',{method:'POST',headers:{origin,'content-type':'application/json','x-voidfeed-ask':'1'},
    body:JSON.stringify({id:story.id,query:'What changed?'})});
  assert.equal((await ask()).status,403);
  assert.equal((await fetch(origin+'/api/feed',{headers:{origin:'https://example.com'}})).status,403);
  assert.equal(calls,0);
  config.ask='inline';
  Object.assign(config.llm,{enabled:true,apiKeyEnv:'VOIDFEED_TEST_KEY',baseUrl});
  assert.deepEqual(await (await ask()).json(),{ok:true,answer:'ok'});
  assert.equal(calls,1);
});

test('music opts in independently of usage and accepts only an explicit boolean and local port', t => {
  const home = temp(t);
  const file = path.join(home,'.voidfeed/config.yaml');
  assert.equal(configTool(home,'--music','--write').status,0);
  const {config} = loadConfig(file);
  assert(config.music.enabled && config.display.showUsage && !config.usage.enabled);
  assert.equal(config.music.port,26538);
  fs.writeFileSync(file,'music: {enabled: true, port: 18000, tokenFile: ~/path/bridge-token}');
  assert.deepEqual(loadConfig(file).config.music, {
    enabled:true, port:18000, tokenFile:path.join(os.homedir(),'path/bridge-token'),
  });
  for (const option of ['enabled: "false"', 'port: 0', 'port: 65536', 'port: "1234"', 'tokenFile: ""']) {
    fs.writeFileSync(file,'music: {' + option + '}');
    assert.throws(()=>loadConfig(file), /Invalid music/);
  }
});
