import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import { getDefaultConfig } from '../src/config.js';
import { FeedEngine } from '../src/pipeline/engine.js';
import { createVoidfeedServer } from '../src/server/http.js';
import { UsageService } from '../src/usage/service.js';
import { getSourceAdapter } from '../src/sources/index.js';
import { XWatchAdapter } from '../src/sources/x-watch.js';
import type { SessionState } from '../src/x/session-state.js';
import type { SourceConfig } from '../src/types.js';

function fixture(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'voidfeed-session-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const watchLedger = path.join(dir, 'reads.json');
  const watch: SourceConfig = {
    type: 'x-watch', id: 'x-watch', label: 'X', handles: ['alpha','beta','gamma','delta'],
    watchLedger, enabled: true, onlyWhenActive: true, accountsPerRefresh: 2, dailyReads: 100,
  };
  const cfg = getDefaultConfig();
  cfg.llm.enabled = cfg.display.showImages = false;
  cfg.refresh.cacheFile = path.join(dir, 'cache.json');
  cfg.sources = [watch, { type: 'rss', id: 'blog', label: 'News' }];
  return { cfg, watchLedger, watch };
}

const empty = { meta: { result_count: 0 } };

test('unknown, locked or sleeping cannot touch credentials, create a ledger or make paid calls', async t => {
  const { watch, watchLedger } = fixture(t);
  const api = new XWatchAdapter(async () => assert.fail('sent'), Date.now, () => assert.fail('token'));
  assert.deepEqual(await api.fetch(watch), []);
  assert.deepEqual(await api.fetch(watch, { canPoll: () => false, wake: true }), []);
  assert.equal(existsSync(watchLedger), false);
});

test('lock during key lookup does not reserve or send, lock mid-batch stops remaining authors', async t => {
  const { watch, watchLedger } = fixture(t);
  let active = true;
  const context = { canPoll: () => active, wake: false };
  await new XWatchAdapter(async () => assert.fail('sent'), Date.now, async () => {
    active = false;
    return 'mock';
  }).fetch(watch, context);
  assert.equal(existsSync(watchLedger), false);
  active = true;
  let calls = 0;
  const api = new XWatchAdapter(async () => {
    calls++;
    active = false;
    return empty;
  }, Date.now, () => 'mock');
  await api.fetch(watch, context);
  assert.equal(calls, 1);
  const ledger = JSON.parse(readFileSync(watchLedger,'utf8'));
  assert.deepEqual(ledger.lastBatch, ['alpha']);
  assert.equal(ledger.total, 0);
});

test('wake can advance the rotation without rereading recent authors or bypassing the budget', async t => {
  const { watch, watchLedger } = fixture(t);
  let now = Date.parse('2026-12-29T01:00:00Z');
  const calls: string[] = [];
  const api = new XWatchAdapter(async url => {
    calls.push(new URL(url).searchParams.get('query')!.split(' ')[0]);
    return { data: [{id: String(calls.length), text:'A developer update', created_at: new Date(now).toISOString()}], meta:{result_count:1} };
  }, () => now, () => 'mock');
  const context = { canPoll: () => true, wake: true };
  await api.fetch(watch, { ...context, wake:false });
  now += 10000;
  await api.fetch(watch, context);
  assert.equal(calls.length, 2);
  now += 90000;
  await api.fetch(watch, context);
  assert.deepEqual(calls, ['from:alpha','from:beta','from:gamma','from:delta']);
  now += 120000;
  await api.fetch(watch, context);
  await api.fetch(watch, { ...context, wake: false });
  now += 3600000;
  await api.fetch({ ...watch, dailyReads: 12 }, context);
  assert.equal(calls.length, 4);
  assert.equal(JSON.parse(readFileSync(watchLedger,'utf8')).daily, 4);
});

test('only X pauses; a single unlock is queued while a public refresh is in flight', async t => {
  const { cfg } = fixture(t);
  let change!: (state: SessionState) => void;
  let stopped = false;
  const engine = new FeedEngine(cfg, cb => {
    change = cb;
    cb('locked');
    return () => { stopped = true; };
  });
  t.after(() => engine.stopScheduler());
  const api = t.mock.method(getSourceAdapter('x-watch'), 'fetch', async () => []);
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let delayed = false;
  const blog = t.mock.method(getSourceAdapter('rss'), 'fetch', async () => {
    if (delayed) await blocked;
    return [];
  });
  await engine.startScheduler();
  await engine.refresh('boot');
  change('display-off');
  await engine.refresh('scheduled');
  change('locked');
  await engine.refresh('scheduled');
  assert.equal(blog.mock.callCount(),3);
  assert.equal(api.mock.callCount(),0);
  delayed = true;
  const pending = engine.refresh('scheduled');
  change('active');
  change('active');
  await delay(1350);
  assert.equal(api.mock.callCount(),0);
  release();
  await pending;
  await delay(5);
  assert.equal(api.mock.callCount(),1);
  assert.equal(blog.mock.callCount(),4);
  assert.equal(engine.getSnapshot().sources.length,2);
  await engine.refresh('http-api');
  await engine.refresh('doctor');
  assert.equal(api.mock.callCount(),1);
  change('locked');
  change('active');
  change('inactive');
  await delay(1300);
  assert.equal(api.mock.callCount(),1);
  engine.stopScheduler();
  assert(stopped);
});

test('Usage waits for unlock, keeps the 30 minute cadence and catches up once after long sleep', async t => {
  const { cfg } = fixture(t);
  cfg.sources = []; // Session gating also works without an X API account.
  cfg.usage.enabled = true;
  cfg.usage.onlyWhenActive = true;
  assert.equal(cfg.usage.intervalMinutes, 30);
  let change!: (state: SessionState) => void;
  const engine = new FeedEngine(cfg, cb => {
    change = cb;
    cb('locked');
    return () => {};
  });
  const service = new UsageService({ agy: { enabled: false }, codex: { enabled: false } });
  const server = createVoidfeedServer(engine, cfg, { usageService: service });
  t.after(() => { engine.stopScheduler(); service.stopScheduler(); server.close(); });
  await engine.startScheduler();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2026-12-29T01:00:00Z') });
  const advance = async (ms: number) => {
    t.mock.timers.tick(ms);
    await new Promise<void>(resolve => setImmediate(resolve));
  };
  const minute = 60_000;
  const updates = t.mock.fn();
  service.on('update', updates);
  service.startScheduler();
  assert(service.isPaused());
  await service.refresh();
  await advance(45 * minute);
  assert.equal(updates.mock.callCount(), 0);
  change('active');
  await advance(1);
  assert.equal(updates.mock.callCount(), 1);
  await advance(10 * minute);
  change('locked');
  await advance(5 * minute);
  change('active');
  await advance(14 * minute);
  assert.equal(updates.mock.callCount(), 1);
  await advance(minute);
  assert.equal(updates.mock.callCount(), 2);
  change('display-off');
  await advance(120 * minute);
  change('locked');
  await advance(minute);
  assert.equal(updates.mock.callCount(), 2);
  change('active');
  change('active');
  await advance(1);
  assert.equal(updates.mock.callCount(), 3);
  change('unknown');
  assert(service.isPaused());
  await advance(60 * minute);
  assert.equal(updates.mock.callCount(), 3);
});
