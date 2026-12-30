import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { getDefaultConfig } from '../src/config.js';
import { FeedEngine } from '../src/pipeline/engine.js';
import { createVoidfeedServer } from '../src/server/http.js';
import { createMusicPlayer } from '../src/server/music.js';

const { lineAt } = await import(pathToFileURL('public/music.js').href);

test('lyrics follow timestamp boundaries, intro and backwards seeks', () => {
  const lines = [{timeInMs: 800}, {timeInMs: 1250}, {timeInMs: 2500}];
  assert.equal(lineAt([], 10), -1);
  assert.equal(lineAt(lines, 0), -1);
  assert.equal(lineAt(lines, 1.25), 1);
  assert.equal(lineAt(lines, 90), 2);
  assert.equal(lineAt(lines, 1.249), 0);
});

test('local player handles older bridges, empty queue and failures', async () => {
  const responses = [
    new Response(null, {status:404}), Response.json({videoId:'test', songDuration:90, elapsedSeconds:12}),
    new Response(null, {status:204}), new Response('private error', {status:401}),
  ];
  const player = createMusicPlayer(getDefaultConfig().music, async () => responses.shift()!, async () => 'test-token');
  const song = await player.current();
  assert.equal(song?.elapsed, 12);
  assert.equal(song?.lyricState, 'unsupported');
  assert.equal(await player.current(), null);
  await assert.rejects(player.current(), /^Error: Music player unavailable$/);
});

test('localized queue names follow the exact video, with one lookup per track', async () => {
  let videoId = 'KSuLD9mvPpE';
  let reads = 0;
  const track = (id: string, title: string, artist: string) => ({
    playlistPanelVideoRenderer: {
      videoId: id, title: { runs: [{ text: title }] }, shortBylineText: { runs: [{ text: artist }] },
    },
  });
  const player = createMusicPlayer(getDefaultConfig().music, async url => {
    if (String(url).endsWith('/queue')) {
      reads++;
      return Response.json({ items: [
        track('other', '别的歌', '其他人'),
        track('KSuLD9mvPpE', '对等关系（合作音乐人：张惠妹）', '李荣浩'),
        track('credited', '对等关系（合作音乐人：张惠妹）', '李荣浩、张惠妹'),
        { playlistPanelVideoWrapperRenderer: { primaryRenderer: track('wrapped', '纵横四海', '李荣浩') } },
        track('english', 'Another title', 'Another artist'),
        track('mixed', 'Another title', '李荣浩'),
      ] });
    }
    return Response.json({ videoId, title: 'Equivalence Relation', artist: 'Ronghao Li', songDuration: 327 });
  }, async () => 'test-token');
  const display = async () => {
    const song = await player.current();
    return [song?.title, song?.artist];
  };
  const expected = ['对等关系', '李荣浩、张惠妹'];
  assert.deepEqual(await Promise.all([display(), display()]), [expected, expected]);
  assert.deepEqual(await display(), expected);
  assert.equal(reads, 1);
  videoId = 'credited';
  assert.deepEqual(await display(), expected);
  videoId = 'wrapped';
  assert.deepEqual(await display(), ['纵横四海', '李荣浩']);
  videoId = 'mixed';
  assert.deepEqual(await display(), ['Equivalence Relation', '李荣浩']);
  videoId = 'english';
  assert.deepEqual(await display(), ['Equivalence Relation', 'Ronghao Li']);
  videoId = 'missing';
  assert.deepEqual(await display(), ['Equivalence Relation', 'Ronghao Li']);
  assert.equal(reads, 6);
});

test('queue errors preserve playback metadata and do not block seeking', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  let reads = 0;
  const player = createMusicPlayer(getDefaultConfig().music, async url => {
    if (String(url).endsWith('/queue')) {
      if (++reads === 1) throw new Error('queue unavailable');
      return Response.json({ items: [{ playlistPanelVideoRenderer: {
        videoId: 'a', title: { runs: [{ text: '对等' }, { text: '关系' }] },
      } }] });
    }
    if (String(url).endsWith('/seek-to')) return new Response(null, {status: 204});
    return Response.json({ videoId: 'a', title: 'Original', artist: 'Singer', songDuration: 327 });
  }, async () => 'test-token');
  assert.equal((await player.current())?.title, 'Original');
  assert.equal((await player.current())?.artist, 'Singer');
  assert.equal(reads, 1);
  t.mock.timers.tick(10_000);
  assert.ok(await player.control({ action: 'seek', seconds: 15, videoId: 'a' }));
  assert.equal(reads, 1);
  const song = await player.current();
  assert.equal(song?.title, '对等关系');
  assert.equal(song?.artist, 'Singer');
});

test('local music endpoint limits origins, commands and seek range, keeps credentials private', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'voidfeed-music-'));
  const config = getDefaultConfig();
  config.music.enabled = true;
  config.refresh.cacheFile = join(dir, 'feed.json');
  const commands: unknown[] = [];
  config.music.port = 26539;
  const music = createMusicPlayer(config.music, async (url, opts) => {
    const endpoint = new URL(String(url));
    assert.equal(endpoint.origin, 'http://127.0.0.1:26539');
    assert.equal(opts?.redirect, 'error');
    assert.equal(new Headers(opts?.headers).get('authorization'), 'Bearer test-token');
    if (opts?.method === 'GET') {
      assert.equal(endpoint.pathname, '/api/v1/bridge/now-playing');
      return Response.json({videoId:'song1', songDuration:180, private:'test-token',
        lines:[{timeInMs:1500,text:'B',translation:'乙'}, {timeInMs:0,text:'A',translation:'A'}, {text:'missing'}]});
    }
    commands.push([endpoint.pathname, opts?.body]);
    return new Response(null, {status:204});
  }, async () => 'test-token');
  const server = createVoidfeedServer(new FeedEngine(config), config, { music });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    rmSync(dir, {force:true, recursive:true});
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const origin = 'http://127.0.0.1:' + addr.port;
  const feed = await (await fetch(origin + '/api/feed')).text();
  assert.equal(JSON.parse(feed).musicEnabled, true);
  assert(!feed.includes(config.music.tokenFile) && !feed.includes('26539'));
  const url = origin + '/api/music';
  const headers = {'X-Voidfeed-Music':'1', 'Content-Type':'application/json'};
  const post = (body:unknown, from=origin) => fetch(url, {
    method:'POST', headers:{...headers, origin:from}, body:JSON.stringify(body),
  }).then(r => r.status);
  assert.equal((await fetch(url)).status,403);
  assert.equal((await fetch(url,{headers:{...headers,origin:'https://example.org'}})).status,403);
  const result = await fetch(url,{headers});
  assert.equal(result.headers.get('cache-control'), 'no-store');
  const data = await result.text();
  assert.ok(!data.includes('test-token'));
  assert.deepEqual(JSON.parse(data).song.lines,[{timeInMs:0,text:'A'},{timeInMs:1500,text:'B',translation:'乙'}]);
  assert.equal(await post({action:'play'},'https://example.org'),403);
  for (const action of ['like','/api/v1/play','toString',[],null]) assert.equal(await post({action}),400);
  for (const seconds of [-1, '5', null]) assert.equal(await post({action:'seek',videoId:'song1',seconds}),400);
  assert.equal(await post({action:'seek',videoId:'previous',seconds:32}),409);
  assert.equal(await post({action:'seek',videoId:'song1',seconds:181}),409);
  assert.equal(commands.length,0);
  for (const action of ['previous','pause','play','next']) assert.equal(await post({action}),200);
  assert.equal(await post({action:'seek',videoId:'song1',seconds:32.5}),200);
  assert.deepEqual(commands, [
    ['/api/v1/previous',undefined], ['/api/v1/pause',undefined], ['/api/v1/play',undefined],
    ['/api/v1/next',undefined], ['/api/v1/seek-to','{"seconds":32.5}'],
  ]);
});

test('disabled music blocks metadata and controls, even with a supplied player', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'voidfeed-disabled-'));
  const config = getDefaultConfig();
  config.refresh.cacheFile = join(dir, 'feed.json');
  assert.equal(config.music.enabled, false);
  let calls = 0;
  const server = createVoidfeedServer(new FeedEngine(config), config, {
    music: {
      current: async () => { calls++; return null; },
      control: async () => { calls++; return true; },
    },
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    rmSync(dir, { force:true, recursive:true });
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const origin = 'http://127.0.0.1:' + addr.port;
  const headers = {origin, 'X-Voidfeed-Music':'1', 'Content-Type':'application/json'};
  const feed = await (await fetch(origin + '/api/feed')).json();
  assert.equal(feed.musicEnabled, false);
  assert.equal((await fetch(origin + '/api/music', {headers})).status, 404);
  assert.equal((await fetch(origin + '/api/music', {
    headers, method:'POST', body:JSON.stringify({action:'play'}),
  })).status, 404);
  assert.equal(calls, 0);
});
