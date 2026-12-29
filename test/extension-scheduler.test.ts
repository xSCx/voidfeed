import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

type Listener = (...args: any[]) => any;

function fixture() {
  const event = () => {
    let listener: Listener;
    return {
      addListener(fn: Listener) { listener = fn; },
      fire(...args: unknown[]) { return listener(...args); },
    };
  };
  const store = (data: Record<string, any> = {}) => ({
    get: async () => ({ ...data }),
    set: async (update: object) => { Object.assign(data, update); },
    remove: async (key: string) => { delete data[key]; },
  });
  const alarms = new Map<string, any>();
  const removed: number[] = [];
  const sent: any[] = [];
  let created = 0;
  const chrome = {
    storage: { session: store(), local: store({ enabled: true, screening: 'agy' }) },
    action: { onClicked: event() },
    runtime: {
      id: 'fixture', onInstalled: event(), onStartup: event(), onMessage: event(), onMessageExternal: event(),
    },
    alarms: {
      onAlarm: event(), get: async (name: string) => alarms.get(name),
      create: async (name: string, detail: object) => alarms.set(name, detail),
      clear: async (name: string) => alarms.delete(name),
    },
    windows: { getAll: async () => [{ id: 1, incognito: true }, { id: 2, focused: true }] },
    tabs: {
      onActivated: event(), onRemoved: event(),
      create: async (opts: any) => {
        assert.equal(opts.active, false);
        assert.equal(opts.windowId, 2);
        assert.equal(opts.url, 'https://x.com/home');
        return { id: ++created, active: false };
      },
      get: async (id: number) => ({ id, active: false }),
      remove: async (id: number) => removed.push(id),
    },
  };
  const fetch = async (url: string, opts: any) => {
    if (opts.body) sent.push(JSON.parse(opts.body));
    return { ok: true, json: async () => ({ status: { enabled: true, screening: 'agy', filters: { minLikes: 5 } } }) };
  };
  runInNewContext(readFileSync('chrome-extension/worker.js', 'utf8'), { chrome, URL, fetch, AbortSignal });
  const control = (action = 'status') => new Promise<any>(resolve =>
    chrome.runtime.onMessageExternal.fire({ action, screening: 'agy' }, {
      url: 'http://127.0.0.1:4173/archive#x', frameId: 0, tab: { id: 500 },
    }, resolve));
  const content = (id: number, action: string) => new Promise<any>(resolve =>
    chrome.runtime.onMessage.fire({ action, posts: [{ id: '321' }] }, {
      url: 'https://x.com/home', id: 'fixture', frameId: 0, tab: { id },
    }, resolve));
  return { chrome, alarms, control, content, removed, sent, created: () => created };
}

test('upgrade preserves enabled sync, runs immediately, and periodic alarms never overlap', async () => {
  const f = fixture();
  f.chrome.runtime.onInstalled.fire({ reason: 'update' });
  assert.equal((await f.control()).running, true);
  assert.equal(f.alarms.get('voidfeed-refresh').periodInMinutes, 15);
  f.chrome.alarms.onAlarm.fire({ name: 'voidfeed-refresh' });
  assert.equal(await f.content(500, 'ready'), undefined);
  assert.equal((await f.content(1, 'ready')).filters.minLikes, 5);
  assert.equal(f.created(), 1);
  await f.content(1, 'done');
  assert.deepEqual(f.removed, [1]);
  assert.equal(f.sent.length, 1);
  assert.equal((await f.control()).last.count, 1);
  f.chrome.alarms.onAlarm.fire({ name: 'voidfeed-refresh' });
  assert.equal((await f.control()).running, true);
  assert.equal(f.created(), 2);
});

test('taking over a tab keeps it open and pause cancels only the next owned tab', async () => {
  const f = fixture();
  f.chrome.runtime.onStartup.fire();
  await f.control();
  f.chrome.tabs.onActivated.fire({ tabId: 1 });
  await f.content(1, 'done');
  assert.deepEqual(f.removed, []);
  assert.deepEqual(f.sent, []);
  await f.control('connect');
  await f.control('pause');
  assert.deepEqual(f.removed, [2]);
  assert.equal(f.alarms.size, 0);
  assert.deepEqual(f.sent, [{ pause: true }]);
  f.chrome.runtime.onStartup.fire();
  f.chrome.alarms.onAlarm.fire({ name: 'voidfeed-refresh' });
  assert.equal((await f.control()).enabled, false);
  assert.equal(f.created(), 2);
});
