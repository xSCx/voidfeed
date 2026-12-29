import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { XTimelineAdapter, defaultXSessionManager } from '../src/sources/x-timeline.js';
import { CdpClient, type CdpConnection, type ChromeOptions } from '../src/x/cdp.js';
import { curateTweetsToSignals, extractTweetsFromGraphqlPayload, isTimelineGraphqlUrl } from '../src/x/graphql.js';
import { prepareProfile } from '../src/x/profile.js';
import { XSessionManager, defaultXSessionManager as sharedManager } from '../src/x/session.js';
import type { RawXTweet, XAuthStatus, XTimelineSourceConfig } from '../src/x/types.js';

const graph = 'https://x.com/i/api/graphql/hash_123-/';
const now = '2026-12-28T00:00:00.000Z';
const photo = 'https://pbs.twimg.com/media/cat?format=jpg&name=small';
const config: XTimelineSourceConfig = { type: 'x-timeline', id: 'home', label: 'Following', tab: 'following' };
const options = { sourceId: config.id, sourceLabel: config.label, nowIso: now };
const raw: RawXTweet = {
  id: '1', authorHandle: 'alice', url: 'https://twitter.com/alice/status/1?s=1',
  createdAt: now, text: 'New agent benchmark. See the results here!',
  likes: 12, bookmarks: 0, replies: 0, retweets: 0, imageUrls: [],
  isReply: false, isRetweet: false, isAd: false,
};

function tweet(id = '1') {
  return {
    __typename: 'Tweet', rest_id: id, core: { user_results: { result: {
      legacy: { screen_name: 'alice', name: 'Alice' },
    } } },
    legacy: {
      full_text: raw.text, favorite_count: 12, retweet_count: 8, bookmark_count: 20, reply_count: 4,
      created_at: 'Mon Dec 28 00:00:00 +0000 2026',
      extended_entities: { media: [{ type: 'photo', media_url_https: photo }, { type: 'video', media_url_https: 'https://video.example/' }] },
      entities: { urls: [{ expanded_url: 'https://example.org/paper' }], media: [{ type: 'photo', media_url_https: photo }] },
    },
    views: { count: '3456' },
  };
}

const item = (result: unknown) => ({ itemContent: { tweet_results: { result } } });
function payload(...results: unknown[]) {
  return { data: { home: { home_timeline_urt: { instructions: [{
    type: 'TimelineAddEntries', entries: results.map(result => ({ content: item(result) })),
  }] } } } };
}

test('matches only X timeline GraphQL operations on X and Twitter hosts', () => {
  for (const op of ['HomeTimeline', 'HomeLatestTimeline', 'ListLatestTweetsTimeline', 'UserTweets']) {
    assert.ok(isTimelineGraphqlUrl(graph + op + '?variables=%7B%7D'));
    assert.ok(isTimelineGraphqlUrl('https://api.twitter.com/graphql/hash/' + op));
  }
  for (const url of ['bad', graph + 'TweetDetail?name=HomeTimeline', graph + 'UserTweetsAndReplies',
    'https://x.com/HomeTimeline', 'https://x.com.example/graphql/hash/UserTweets']) {
    assert.equal(isTimelineGraphqlUrl(url), false);
  }
});

test('parses standard tweet, legacy author, date, counts, external URL and unique photos', () => {
  assert.deepEqual(extractTweetsFromGraphqlPayload(payload(tweet())), [{
    ...raw, authorName: 'Alice', url: 'https://x.com/alice/status/1', views: 3456,
    retweets: 8, bookmarks: 20, replies: 4, imageUrls: [photo],
    externalUrl: 'https://example.org/paper', quotedText: undefined, quotedAuthor: undefined,
  }]);
});

test('module items unwrap visibility, core user data, notes and quotes without duplicating quotes', () => {
  const original = tweet('20');
  const post = {
    ...original, core: { user_results: { result: { core: { screen_name: 'bob', name: 'Bob' } } } },
    legacy: { ...original.legacy, extended_entities: undefined, in_reply_to_status_id_str: '10' },
    note_tweet: { note_tweet_results: { result: { text: 'The full note '.repeat(40).trim() } } },
    quoted_status_result: { result: { __typename: 'TweetWithVisibilityResults', tweet: tweet() } },
  };
  const wrap = { __typename: 'TweetWithVisibilityResults', tweet: post };
  const data = { data: { user: { result: { timeline_v2: { timeline: { instructions: [{
    type: 'TimelineAddEntries', entries: [{ content: {
      entryType: 'TimelineTimelineModule', items: [{ item: item(wrap) }],
    } }],
  }] } } } } } };
  const rows = extractTweetsFromGraphqlPayload(data);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].text, post.note_tweet.note_tweet_results.result.text);
  assert.equal(rows[0].authorName, 'Bob');
  assert.equal(rows[0].authorHandle, 'bob');
  assert.equal(rows[0].quotedAuthor, 'alice');
  assert.equal(rows[0].quotedText, raw.text);
  assert.equal(rows[0].isReply, true);
  assert.deepEqual(rows[0].imageUrls, [photo]);
});

test('attributes reposts to the original and propagates promoted metadata at different levels', () => {
  const repost = { ...tweet('2'), legacy: { retweeted_status_result: { result: tweet() } } };
  const data = { instructions: [{ entries: [
    { content: item(repost) },
    { promotedMetadata: {}, content: item(tweet('3')) },
    { content: { itemContent: { ...item(tweet('4')).itemContent, promotedMetadata: {} } } },
  ] }] };
  const rows = extractTweetsFromGraphqlPayload(data);
  assert.deepEqual(rows.map(t => [t.id, t.isAd, t.isRetweet]), [['1', false, true], ['3', true, false], ['4', true, false]]);
  assert.equal(rows[0].likes, 12);
  assert.deepEqual(curateTweetsToSignals(rows, options), []);
  assert.equal(curateTweetsToSignals(rows, { ...options, includeRetweets: true }).length, 1);
});

test('ignores tombstones, cursors, unrelated payloads and malformed fields', () => {
  for (const data of [null, 'x', {}, item(tweet()), { instructions: [null, { entries: [{ content: { cursor: 'a' } }] }] },
    payload({}, null, { __typename: 'TweetUnavailable' }, { ...tweet(), core: null })]) {
    assert.deepEqual(extractTweetsFromGraphqlPayload(data), []);
  }
  const [row] = extractTweetsFromGraphqlPayload(payload({ ...tweet(), legacy: { favorite_count: 'bad' } }));
  assert.equal(row.likes, 0);
  assert.equal(row.text, '');
});

test('filters before deduplication and honors replies, reposts, engagement cutoffs and short media exceptions', () => {
  const variants: Partial<RawXTweet>[] = [
    { isAd: true }, { isReply: true }, { isRetweet: true }, { text: 'short' }, { likes: 9, bookmarks: 4, retweets: 4 },
    { text: 'tiny', imageUrls: [photo] }, { text: '', externalUrl: 'https://example.org', imageUrls: [photo] },
    { likes: 1, bookmarks: 5 }, { likes: 1, retweets: 5 }, { likes: 10 },
  ];
  const rows = variants.map((fields, i) => ({ ...raw, id: String(i), ...fields }));
  const kept = (all: boolean) => curateTweetsToSignals([...rows, ...rows, { ...raw, id: '0' }], {
    ...options, includeReplies: all, includeRetweets: all, minLikes: 10,
  }).map(s => s.url.split('/').pop()).sort();
  assert.deepEqual(kept(false), ['0', '6', '7', '8', '9']);
  assert.deepEqual(kept(true), ['0', '1', '2', '6', '7', '8', '9']);
});

test('uses case-insensitive keywords and creates clean titles, summaries, timestamps and images', () => {
  const [s] = curateTweetsToSignals([{ ...raw, imageUrls: [photo] }], { ...options, keywords: ['foo', ' AGENT '] });
  assert.equal(s.title, 'New agent benchmark.');
  assert.equal(s.summary, 'See the results here!');
  assert.equal(s.url, 'https://x.com/alice/status/1');
  assert.equal(s.author, '@alice');
  assert.equal(s.imageUrl, 'https://pbs.twimg.com/media/cat?format=jpg&name=medium');
  assert.equal(s.fetchedAt, now);
  assert.equal(s.publishedAt, now);
  assert.deepEqual(s.tags, ['X', 'AGENT', 'MODEL']);
  assert.deepEqual(curateTweetsToSignals([raw], { ...options, keywords: ['missing'] }), []);
  const rows = curateTweetsToSignals([
    { ...raw, text: '首行标题\n这里是新的研究内容，公开了详细的实验结果。' },
    { ...raw, id: '2', text: 'A detailed release announcement!', quotedText: 'New model', quotedAuthor: 'bob' },
    { ...raw, id: '3', text: 'a'.repeat(140) + 'b'.repeat(300), createdAt: 'invalid' },
  ], options);
  assert.ok(rows.some(r => r.title === '首行标题' && r.summary?.startsWith('这里是')));
  assert.ok(rows.some(r => r.summary === '@bob: New model'));
  assert.ok(rows.some(r => r.title.length === 115 && r.summary?.length === 200 && r.publishedAt === now));
});

test('ranks bookmarks above reposts above likes and applies depth, views, weight and limit', () => {
  const rows = [{ bookmarks: 100 }, { retweets: 100 }, { likes: 112 }, { likes: 1e8 }].map((v, i) => ({ ...raw, id: String(i), ...v }));
  const sorted = curateTweetsToSignals(rows, options);
  assert.deepEqual(sorted.map(s => s.url.at(-1)), ['3', '0', '1', '2']);
  assert.equal(sorted[0].score, 96);
  assert.ok(sorted.every(s => s.score >= 50 && s.score <= 96));
  assert.equal(curateTweetsToSignals(rows, { ...options, limit: 1, weight: 0.5 })[0].score, 48);
  assert.deepEqual(curateTweetsToSignals(rows, { ...options, limit: 0 }), []);
  const score = (v: Partial<RawXTweet>) => curateTweetsToSignals([{ ...raw, ...v }], options)[0].score;
  for (const v of [{ views: 1e5 }, { imageUrls: [photo] }, { text: raw.text.repeat(20) }]) assert.ok(score(v) > score({}));
});

const status: XAuthStatus = { loggedIn: true, loggingIn: false, chromeAvailable: true, profileDir: 'unused' };
test('adapter skips logged-out and in-progress sessions without launching Chrome', async () => {
  for (const flags of [{ loggedIn: false }, { loggingIn: true }]) {
    const adapter = new XTimelineAdapter({
      getStatus: () => ({ ...status, ...flags }), fetchTimelineTweets: async () => assert.fail('must not fetch'),
    });
    assert.deepEqual(await adapter.fetch(config), []);
  }
});

test('adapter reports expiry on a previously live session and propagates unrelated errors', async () => {
  const adapter = new XTimelineAdapter({
    getStatus: () => status, fetchTimelineTweets: async () => ({ loggedIn: false, tweets: [] }),
  });
  await assert.rejects(adapter.fetch(config), /X session expired — please re-login/);
  const broken = new XTimelineAdapter({
    getStatus: () => status, fetchTimelineTweets: async () => { throw new Error('network failed'); },
  });
  await assert.rejects(broken.fetch(config), /network failed/);
});

test('adapter forwards the configured timeline and curates the result', async () => {
  const adapter = new XTimelineAdapter({
    getStatus: () => status, fetchTimelineTweets: async opts => {
      assert.equal(opts?.tab, 'following');
      assert.equal(opts?.maxScrolls, 2);
      return { loggedIn: true, tweets: [raw, { ...raw, id: '2', likes: 99, isReply: true }] };
    },
  });
  assert.equal(adapter.kind, 'x-timeline');
  const rows = await adapter.fetch({ ...config, maxScrolls: 2, minLikes: 30, includeReplies: true });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sourceId, 'home');
  assert.equal(rows[0].sourceLabel, 'Following');
  assert.equal(rows[0].url, 'https://x.com/alice/status/2');
});

function fixture(t: TestContext) {
  const root = mkdtempSync(resolve('src/x/.test-session-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { profileDir: join(root, 'profile'), stateFile: join(root, 'state.json'), chromePath: resolve('node_modules/.bin/tsc') };
}

class MockChrome implements CdpConnection {
  launches: ChromeOptions[] = [];
  closed = 0;
  url = 'https://x.com/home';
  cookies = ['auth_token', 'ct0'];
  calls: { method: string; params: Record<string, unknown> }[] = [];
  listeners = new Map<string, Parameters<CdpConnection['onEvent']>[1]>();
  responses: string[] = [];
  fallback: RawXTweet[] = [];
  launch = async (opts: ChromeOptions) => {
    prepareProfile(opts.profileDir);
    this.launches.push(opts);
    return { client: this, close: async () => this.close() };
  };

  close() { this.closed++; }

  onEvent(method: string, handler: Parameters<CdpConnection['onEvent']>[1]) {
    this.listeners.set(method, handler);
    return () => this.listeners.delete(method);
  }

  async send<T>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    this.calls.push({ method, params });
    if (method === 'Target.getTargets') return { targetInfos: [{ type: 'page', targetId: 'target' }] } as T;
    if (method === 'Target.attachToTarget') return { sessionId: 's' } as T;
    assert.equal(sessionId, 's');
    switch (method) {
      case 'Network.enable': return {} as T;
      case 'Network.setCookie': return { success: true } as T;
      case 'Network.getCookies': return { cookies: this.cookies.map(name => ({ name })) } as T;
      case 'Page.navigate':
        for (const op of this.responses) {
          const response = { status: 200, url: graph + op };
          this.listeners.get('Network.responseReceived')?.({ requestId: op, response }, 's');
          this.listeners.get('Network.loadingFinished')?.({ requestId: op }, 's');
        }
        return {} as T;
      case 'Network.getResponseBody':
        return { base64Encoded: true, body: Buffer.from(JSON.stringify(payload(tweet()))).toString('base64') } as T;
      case 'Runtime.evaluate': {
        const expression = String(params.expression);
        const value = expression.includes('selectTab') ? true : expression.includes('articleTweets') ? this.fallback
          : { url: this.url, ready: true, account: true, handle: '@alice', displayName: 'Alice' };
        return { result: { value } } as T;
      }
      default: assert.fail('Unexpected method ' + method);
    }
  }
}

test('interactive login locks the profile across instances, closes before events and persists only status', async t => {
  const paths = fixture(t);
  const browser = new MockChrome();
  const manager = new XSessionManager(paths, browser.launch);
  const other = new XSessionManager(paths, browser.launch);
  assert.equal(defaultXSessionManager(paths), sharedManager({ ...paths, tab: 'following' }));
  const events: boolean[] = [];
  manager.on('status', (state: XAuthStatus) => events.push(state.loggingIn));
  manager.on('login', () => assert.equal(browser.closed, 1));
  const login = manager.startInteractiveLogin();
  assert.ok(other.getStatus().loggingIn);
  assert.deepEqual(await other.fetchTimelineTweets(), { loggedIn: false, tweets: [] });
  assert.equal((await login).handle, '@alice');
  assert.equal(browser.launches.length, 1);
  assert.equal(browser.launches[0].headless, false);
  assert.equal(browser.launches[0].startUrl, 'https://x.com/i/flow/login');
  assert.deepEqual(events, [true, false]);
  assert.equal(other.getStatus().loggedIn, true);
  manager.removeAllListeners();
  const next = manager.startInteractiveLogin();
  const logout = other.logout();
  assert.equal((await next).loggedIn, true);
  assert.equal(browser.launches[1].startUrl, 'https://x.com/home');
  assert.equal((await logout).loggedIn, false);
  assert.equal(browser.closed, 2);
  assert.ok(!existsSync(paths.stateFile) && !existsSync(paths.profileDir));
});

test('one cookie is insufficient and login timeout releases the lock and closes Chrome', async t => {
  const browser = new MockChrome();
  browser.cookies = ['auth_token'];
  const manager = new XSessionManager(fixture(t), browser.launch);
  await assert.rejects(manager.startInteractiveLogin({ timeoutMs: 20 }), /timed out/);
  assert.equal(manager.getStatus().loggingIn, false);
  assert.equal(manager.getStatus().loggedIn, false);
  assert.equal(browser.closed, 1);
});

test('cookie import sets both secure cookies, checks the account and keeps values out of state', async t => {
  const paths = fixture(t);
  const browser = new MockChrome();
  const manager = new XSessionManager(paths, browser.launch);
  assert.ok((await manager.importCookies({ authToken: 'test-only-a', ct0: 'test-only-b' })).loggedIn);
  assert.ok(browser.launches[0].headless);
  assert.equal(browser.closed, 1);
  const cookies = browser.calls.filter(c => c.method === 'Network.setCookie').map(c => c.params);
  assert.deepEqual(cookies.map(c => [c.name, c.httpOnly]), [['auth_token', true], ['ct0', false]]);
  assert.ok(cookies.every(c => c.domain === '.x.com' && c.secure && Number(c.expires) > Date.now() / 1000));
  assert.ok(browser.calls.some(c => c.method === 'Page.navigate' && c.params.url === 'https://x.com/home'));
  assert.doesNotMatch(readFileSync(paths.stateFile, 'utf8'), /test-only|auth_token|ct0/);
  browser.url = 'https://x.com/i/flow/login?redirect_after_login=home';
  await assert.rejects(manager.importCookies({ authToken: 'mock', ct0: 'mock' }), /session expired/);
  assert.equal(manager.getStatus().loggedIn, false);
  assert.equal(browser.closed, 2);
});

test('redirect expires a live session once, clears status and avoids repeated background launches', async t => {
  const browser = new MockChrome();
  const manager = new XSessionManager(fixture(t), browser.launch);
  const adapter = new XTimelineAdapter(manager);
  await manager.startInteractiveLogin();
  browser.url = 'https://x.com/i/flow/login';
  await assert.rejects(adapter.fetch(config), /session expired/);
  assert.equal(manager.getStatus().loggedIn, false);
  assert.match(manager.getStatus().lastError ?? '', /session expired/);
  assert.deepEqual(await adapter.fetch(config), []);
  assert.equal(browser.closed, 2);
  assert.equal(browser.listeners.size, 0);
});

test('captures only selected Following GraphQL bodies and falls back to DOM on a list', async t => {
  const browser = new MockChrome();
  const manager = new XSessionManager(fixture(t), browser.launch);
  await manager.startInteractiveLogin();
  browser.responses = ['HomeTimeline', 'HomeLatestTimeline', 'Other'];
  const following = await manager.fetchTimelineTweets({ tab: 'following', maxScrolls: 0 });
  assert.equal(following.tweets[0].authorName, 'Alice');
  assert.deepEqual(browser.calls.filter(c => c.method === 'Network.getResponseBody')
    .map(c => c.params.requestId), ['HomeLatestTimeline']);
  assert.ok(browser.calls.some(c => String(c.params.expression).includes('selectTab')));
  browser.calls = [];
  browser.fallback = [raw];
  const listUrl = 'https://x.com/i/lists/123';
  const list = await manager.fetchTimelineTweets({ listUrl, tab: 'following', maxScrolls: 0 });
  assert.deepEqual(list.tweets, [raw]);
  assert.ok(browser.calls.some(c => c.method === 'Page.navigate' && c.params.url === listUrl));
  assert.ok(!browser.calls.some(c => String(c.params.expression).includes('selectTab')));
  assert.equal(browser.closed, 3);
  await assert.rejects(manager.fetchTimelineTweets({ listUrl: 'https://example.org/i/lists/123' }), /X list URL/);
  assert.equal(browser.launches.length, 3);
});

test('unrelated directories, symlinks and state files are never adopted or deleted', async t => {
  const paths = fixture(t);
  mkdirSync(paths.profileDir);
  const file = join(paths.profileDir, 'unrelated');
  writeFileSync(file, 'keep');
  const manager = new XSessionManager(paths, new MockChrome().launch);
  await assert.rejects(manager.logout(), /unrelated/);
  assert.throws(() => prepareProfile(paths.profileDir), /unrelated/);
  const link = paths.profileDir + '-link';
  symlinkSync(paths.profileDir, link);
  assert.throws(() => prepareProfile(link), /symlink/);
  assert.equal(readFileSync(file, 'utf8'), 'keep');
  const second = fixture(t);
  prepareProfile(second.profileDir);
  writeFileSync(second.stateFile, '{}');
  await assert.rejects(new XSessionManager(second).logout(), /unrelated/);
  assert.equal(readFileSync(second.stateFile, 'utf8'), '{}');
});

test('CDP refuses nonlocal WebSockets before connecting', async () => {
  for (const url of ['ws://example.com/devtools/browser/1', 'ws://127.0.0.1:81@example.org/devtools/browser/1']) {
    await assert.rejects(CdpClient.connect(url), /Invalid local/);
  }
});

test('CDP routes out-of-order responses and session events, redacts errors and rejects pending calls on close', async t => {
  const realSocket = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = realSocket; });
  class FakeSocket extends EventTarget {
    static OPEN = 1;
    static current: FakeSocket;
    readyState = FakeSocket.OPEN;
    sent: { method: string; id: number; sessionId: string }[] = [];
    constructor() {
      super();
      FakeSocket.current = this;
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
    send(message: string) { this.sent.push(JSON.parse(message)); }
    receive(data: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) })); }
    close() { this.dispatchEvent(new Event('close')); }
  }
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  const client = await CdpClient.connect('ws://127.0.0.1:12345/devtools/browser/fake', 100);
  const ws = FakeSocket.current;
  const events: unknown[] = [];
  const off = client.onEvent('Network.loadingFinished', (p, s) => events.push([p.requestId, s]));
  const first = client.send('Network.enable', {}, 's');
  const second = client.send('Target.getTargets');
  assert.equal(ws.sent[0].sessionId, 's');
  ws.receive({ id: ws.sent[1].id, result: { n: 2 } });
  const event = { method: 'Network.loadingFinished', params: { requestId: 'req' }, sessionId: 's' };
  ws.receive(event);
  off();
  ws.receive(event);
  ws.receive({ id: ws.sent[0].id, result: { n: 1 } });
  assert.deepEqual(await Promise.all([first, second]), [{ n: 1 }, { n: 2 }]);
  assert.deepEqual(events, [['req', 's']]);
  const failed = client.send('Network.setCookie');
  ws.receive({ id: ws.sent[2].id, error: { code: -1, message: 'sensitive detail' } });
  await assert.rejects(failed, { message: 'CDP Network.setCookie failed (-1)' });
  const pending = client.send('Browser.close');
  client.close();
  await assert.rejects(pending, /disconnected/);
});

test('independent source configs share a profile without leaking a list URL or tab to another source', async t => {
  const paths = fixture(t);
  const adapter = new XTimelineAdapter();
  const listUrl = 'https://x.com/i/lists/123';
  assert.deepEqual(await adapter.fetch({ ...config, ...paths, listUrl }), []);
  const browser = new MockChrome();
  const manager = sharedManager(paths);
  // Exercise the factory-created manager with a mocked launcher only.
  const launch = t.mock.method(manager as unknown as { launch: MockChrome['launch'] }, 'launch', browser.launch);
  await manager.startInteractiveLogin();
  browser.responses = ['HomeTimeline'];
  const home = await adapter.fetch({ ...config, ...paths, tab: undefined, maxScrolls: 0 });
  assert.equal(launch.mock.callCount(), 2);
  assert.equal(home.length, 1);
  assert.ok(browser.calls.some(c => c.method === 'Page.navigate' && c.params.url === 'https://x.com/home'));
  assert.ok(!browser.calls.some(c => String(c.params.expression).includes('selectTab')));
});
