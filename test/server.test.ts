import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getDefaultConfig } from '../src/config.js';
import { FeedEngine } from '../src/pipeline/engine.js';
import { createVoidfeedServer } from '../src/server/http.js';
import type { SignalItem } from '../src/types.js';
import { UsageService } from '../src/usage/service.js';
import { XSessionManager } from '../src/x/session.js';

function makeItem(overrides: Partial<SignalItem>): SignalItem {
  return {
    id: 'srv-1',
    sourceId: 'hn-ai',
    sourceLabel: 'HN',
    title: 'Regular AI update',
    url: 'https://example.com/1',
    publishedAt: new Date().toISOString(),
    fetchedAt: new Date().toISOString(),
    score: 80,
    tags: ['AI'],
    ...overrides,
  };
}

test('HTTP server serves breaking split on /api/feed, /api/usage, and /api/x/status', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voidfeed-http-'));
  const cacheFile = path.join(tmpDir, 'cache.json');
  fs.writeFileSync(
    cacheFile,
    JSON.stringify({
      version: 1,
      updatedAt: new Date().toISOString(),
      sources: [],
      items: [
        makeItem({
          id: 'brk-1',
          title: 'OpenAI releases GPT-6',
          breaking: true,
          breakingReason: '前沿模型发布',
          breakingChecked: true,
          score: 99,
        }),
        makeItem({
          id: 'reg-1',
          title: 'Daily AI engineering note',
          breaking: false,
          breakingChecked: true,
          score: 82,
        }),
      ],
    })
  );

  const cfg = getDefaultConfig();
  cfg.refresh.cacheFile = cacheFile;
  cfg.usage.enabled = true;
  cfg.x.profileDir = path.join(tmpDir, 'x-profile');
  cfg.x.stateFile = path.join(tmpDir, 'x-state.json');

  const engine = new FeedEngine(cfg);
  const usageService = new UsageService({
    agy: { enabled: false },
    codex: { enabled: false },
  });
  await usageService.refresh();
  const xSession = new XSessionManager(cfg.x);
  const server = createVoidfeedServer(engine, cfg, { usageService, xSession });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const feedRes = await fetch(`${base}/api/feed`);
    assert.equal(feedRes.status, 200);
    const feed = (await feedRes.json()) as {
      breaking: SignalItem[];
      items: SignalItem[];
      display: { safeMargin: { left: number; bottom: number } };
      xStatus: { loggedIn: boolean };
    };
    assert.equal(feed.breaking.length, 1);
    assert.equal(feed.breaking[0].id, 'brk-1');
    assert.equal(feed.items.length, 1);
    assert.equal(feed.items[0].id, 'reg-1');
    assert.equal(feed.display.safeMargin.left, 40);
    assert.equal(feed.display.safeMargin.bottom, 44);
    assert.equal(feed.xStatus.loggedIn, false);

    const usageRes = await fetch(`${base}/api/usage`);
    assert.equal(usageRes.status, 200);
    const usage = (await usageRes.json()) as { enabled: boolean; providers: unknown[] };
    assert.equal(usage.enabled, true);
    assert.ok(Array.isArray(usage.providers));

    const xRes = await fetch(`${base}/api/x/status`);
    assert.equal(xRes.status, 200);
    const xData = (await xRes.json()) as { ok: boolean; status: { loggedIn: boolean } };
    assert.equal(xData.ok, true);
    assert.equal(xData.status.loggedIn, false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ask requires local UI and sends only the saved URL and query to a new conversation', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voidfeed-ask-test-'));
  const cfg = getDefaultConfig();
  cfg.ask = 'ghostty-agy';
  cfg.refresh.cacheFile = path.join(dir, 'cache.json');
  fs.writeFileSync(cfg.refresh.cacheFile, JSON.stringify({
    version: 1, updatedAt: new Date().toISOString(), sources: [],
    items: [makeItem({}), makeItem({id:'two', url:'https://example.org/?a=1&b=2'}),
      makeItem({id:'bad', url:'file:///tmp/no'})],
  }));
  const calls: string[] = [];
  const server = createVoidfeedServer(new FeedEngine(cfg), cfg, {
    openGhostty: async prompt => {
      calls.push(prompt);
      if (prompt.endsWith('fail')) throw new Error('private detail');
    },
  });
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const origin = 'http://127.0.0.1:' + addr.port;
  const query = "第一行 ' $(echo test)\n第二行";
  const ask = (id = 'srv-1', text = query, headers = {}) => fetch(origin + '/api/ask', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-voidfeed-ask':'1', ...headers },
    body: JSON.stringify({id, query: text, url: 'https://attacker.invalid'}),
  });
  assert.equal((await ask(undefined, query, {origin:'https://other.invalid'})).status, 403);
  assert.equal((await ask(undefined, query, {'x-voidfeed-ask':''})).status, 403);
  assert.equal((await ask('gone')).status, 404);
  assert.equal((await ask('bad')).status, 400);
  for (const text of [' ', 'a\0b', 'x'.repeat(4001)]) assert.equal((await ask('two', text)).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await ask()).status, 200);
  assert.equal((await ask('two', '另一篇')).status, 200);
  assert.deepEqual(calls, [
    '原文链接\nhttps://example.com/1\n\n我的问题\n' + query,
    '原文链接\nhttps://example.org/?a=1&b=2\n\n我的问题\n另一篇',
  ]);
  assert.deepEqual(await (await ask('two', 'fail')).json(), {ok:false, reason:'unavailable'});
});

test('Ghostty launcher passes multiline prompts verbatim as one interactive argument', {
  skip: process.platform !== 'darwin',
}, async t => {
  const { execFileSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voidfeed-argv-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const binary = path.join(dir, 'test agy');
  const ready = path.join(dir, 'started');
  const prompt = '原文链接\nhttps://example.com/?a=one&b=two\n\n我的问题\n"引号" $HOME $(echo test)\n第二行';
  fs.writeFileSync(binary, '#!/bin/zsh -f\nprint -r -- "$#" "$1" "$2"', { mode: 0o700 });
  const args = execFileSync('/bin/zsh', ['-f', 'scripts/ghostty-agy.sh'], {
    encoding: 'utf8', env: { VOIDFEED_AGY: binary, VOIDFEED_READY: ready, VOIDFEED_PROMPT: prompt },
  });
  assert.equal(args, '2 --prompt-interactive ' + prompt + '\n');
  assert.ok(fs.existsSync(ready));
});
