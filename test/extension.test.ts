import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { getDefaultConfig } from '../src/config.js';
import { FeedEngine } from '../src/pipeline/engine.js';
import { enrichSignalsWithLlm } from '../src/pipeline/enrich.js';
import { createVoidfeedServer } from '../src/server/http.js';
import { EXTENSION_ID, parseExtensionPosts } from '../src/x/extension.js';
import { ExtensionInbox } from '../src/x/inbox.js';

const post = {
  id: '1234567890', text: 'A useful open source model benchmark for developers. @someone https://example.org',
  createdAt: new Date().toISOString(), authorHandle: 'testAuthor', likes: 25,
};

function fixture(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'voidfeed-inbox-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = getDefaultConfig();
  cfg.x.enabled = true;
  cfg.refresh.cacheFile = path.join(dir, 'snapshot.json');
  cfg.sources = cfg.sources.filter(s => s.type === 'x-timeline');
  cfg.display.showImages = false;
  cfg.llm.provider = 'agy';
  cfg.llm.model = 'test-model';
  cfg.llm.effort = 'low';
  cfg.llm.agyPath = path.join(dir, 'agy');
  cfg.llm.apiKeyEnv = 'VOIDFEED_DO_NOT_USE';
  const engine = new FeedEngine(cfg);
  const inbox = new ExtensionInbox(cfg, engine, () => {});
  t.after(() => inbox.cancel());
  function fakeAgy(program: string) {
    writeFileSync(cfg.llm.agyPath!, `#!/usr/bin/env node
const assert = require('node:assert/strict');
const args = process.argv.slice(2);
assert.equal(args[args.indexOf('--model')+1], 'test-model');
assert.equal(args[args.indexOf('--effort')+1], 'low');
assert.equal(JSON.parse(args[args.indexOf('--settings')+1]).toolPermission,'strict');
const input = JSON.parse(require('fs').readFileSync(0,'utf8')).message.content;
const data = JSON.parse(input.split('\\n').pop());
const send = results => console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:JSON.stringify({results})}}));
${program}
`, { mode: 0o700 });
  }
  return { engine, inbox, cfg, fakeAgy };
}

test('extension identity is pinned and the manifest grants no cookies or tabs permissions', () => {
  const manifest = JSON.parse(readFileSync('chrome-extension/manifest.json', 'utf8'));
  const id = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32)
    .replace(/./g, c => String.fromCharCode(97 + parseInt(c, 16)));
  assert.equal(id, EXTENSION_ID);
  assert.deepEqual(manifest.permissions, ['storage', 'alarms']);
  assert.deepEqual(manifest.host_permissions, ['http://127.0.0.1/*']);
  assert.deepEqual(manifest.content_scripts[0].matches, ['https://x.com/*']);
});

test('extension rejects invalid posts and reconstructs links instead of trusting page URLs', () => {
  for (const posts of [[], Array(13).fill(post), [{ ...post, id: '../' }], [{ ...post, text: 'x'.repeat(1001) }]]) {
    assert.throws(() => parseExtensionPosts({ posts }));
  }
  const [parsed] = parseExtensionPosts({ posts: [{ ...post, url: 'about:blank', imageUrls: ['about:blank'] }] });
  assert.equal(parsed.url, 'https://x.com/testAuthor/status/1234567890');
  assert.deepEqual(parsed.imageUrls, []);
});

test('loopback rejects web origins, mismatched model consent and legacy login in extension mode', async t => {
  const { cfg, engine } = fixture(t);
  const server = createVoidfeedServer(engine, cfg);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  const base = 'http://127.0.0.1:' + addr.port;
  const send = (origin: string, screening = 'local', posts = [post]) => fetch(base + '/api/x/extension', {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ screening, posts }),
  });
  const ext = 'chrome-extension://' + EXTENSION_ID;
  assert.equal((await send('https://x.com')).status, 403);
  assert.equal((await send(ext + 'a')).status, 403);
  assert.equal((await send(ext, 'another-model')).status, 409);
  assert.equal((await send(ext, 'local', [])).status, 400);
  assert.equal((await fetch(base + '/api/x/login', { method: 'POST' })).status, 409);
  assert.equal((await send(ext)).status, 202);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(engine.getSnapshot().items.length, 1);
  assert.equal((await fetch(base + '/api/feed')).headers.has('access-control-allow-origin'), false);
});

test('local filtering, agy approval and rejection precede publication, even during refresh', async t => {
  const { cfg, engine, inbox, fakeAgy } = fixture(t);
  cfg.llm.enabled = true;
  fakeAgy(`
assert.equal(data.length, 2);
assert.doesNotMatch(JSON.stringify(data), /testAuthor|1234567890|@someone|example.org|x.com/);
send(data.map(item => item.title.includes('benchmark')
 ? {id:item.id,keep:true,titleZh:'开源基准',summaryZh:'面向开发者的基准测试。',breaking:false}
 : {id:item.id,keep:false}));`);
  const posts = parseExtensionPosts({ posts: [
    post, post, { ...post, id: '2', text: 'Buy my new course to become a millionaire today!' },
    { ...post, id: '3', isAd: true }, { ...post, id: '4', isReply: true }, { ...post, id: '5', likes: 0 },
  ] });
  inbox.receive(posts);
  assert.equal(inbox.status().pending, 2);
  assert.equal(engine.getSnapshot().items.length, 0);
  await Promise.all([inbox.flush(), engine.refresh()]);
  assert.equal(inbox.status().screened, 2);
  assert.equal(inbox.status().accepted, 1);
  inbox.receive(posts);
  assert.equal(inbox.status().pending, 0);
  await engine.refresh();
  const cached = new FeedEngine(cfg).getSnapshot();
  assert.equal(cached.items.length, 1);
  assert.equal(cached.items[0].titleZh, '开源基准');
  assert.equal(cached.sources[0].count, 1);
});

test('missing, incomplete and failed AI decisions do not publish personal text or use a paid fallback', async t => {
  const { cfg, engine, inbox, fakeAgy } = fixture(t);
  cfg.llm.enabled = true;
  for (const script of ['send([])', "send([{id:'0',keep:true}])", "process.exit(1)"]) {
    fakeAgy(script);
    inbox.receive(parseExtensionPosts({ posts: [post] }));
    await inbox.flush();
    assert.equal(inbox.status().failed, true);
    assert.equal(engine.getSnapshot().items.length, 0);
  }
});

test('pause cancels queued posts, and normal feeds also use agy without an API key', async t => {
  const { cfg, engine, inbox, fakeAgy } = fixture(t);
  cfg.llm.enabled = true;
  inbox.receive(parseExtensionPosts({ posts: [post] }));
  inbox.cancel();
  await inbox.flush();
  assert.equal(engine.getSnapshot().items.length, 0);
  fakeAgy("send([{id:data[0].id,keep:true,titleZh:'测试标题',summaryZh:'测试摘要'}])");
  const result = await enrichSignalsWithLlm([{
    id: 'abc', sourceId: 'hn', sourceLabel: 'HN', title: 'Test', url: 'https://example.org',
    score: 90, publishedAt: post.createdAt, fetchedAt: post.createdAt, tags: [],
  }], cfg.llm);
  assert.equal(result.enrichedCount, 1);
  assert.equal(result.items[0].summaryZh, '测试摘要');
});
