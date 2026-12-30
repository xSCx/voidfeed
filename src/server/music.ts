import { readFile } from 'node:fs/promises';
import type { VoidfeedConfig } from '../types.js';

export type MusicCommand = { action: 'previous' | 'play' | 'pause' | 'next' }
  | { action: 'seek'; videoId: string; seconds: number };

export function isMusicCommand(body: unknown): body is MusicCommand {
  if (!body || typeof body !== 'object' || !('action' in body)) return false;
  if (body.action === 'seek') {
    return 'videoId' in body && typeof body.videoId === 'string' && !!body.videoId &&
      'seconds' in body && typeof body.seconds === 'number' && Number.isFinite(body.seconds) && body.seconds >= 0;
  }
  return ['previous', 'play', 'pause', 'next'].some(action => action === body.action);
}

interface Song {
  videoId: string;
  title: string;
  artist: string;
  imageSrc?: string;
  songDuration: number;
  elapsedSeconds?: number;
  isPaused?: boolean;
  playbackRate?: number;
  lyricState?: string;
  lines?: { timeInMs: number; text: string; translation?: string }[];
}

interface QueueTrack {
  videoId: string;
  title?: { runs?: { text: string }[] };
  shortBylineText?: { runs?: { text: string }[] };
}

interface QueueItem {
  playlistPanelVideoRenderer?: QueueTrack;
  playlistPanelVideoWrapperRenderer?: { primaryRenderer?: QueueItem };
}

function chineseText(field: QueueTrack['title']) {
  const value = field?.runs?.map(run => run.text).join('').trim();
  return value && /\p{Script=Han}/u.test(value) ? value : undefined;
}

function displayNames(title: string, artist: string) {
  // Keep YouTube Music's featured credit visible on the narrow desktop rail.
  const credit = title?.match(/^(.+?)\s*（合作音乐人：([^（）]+)）$/u);
  if (!credit || !artist) return { title, artist };
  const guest = credit[2].trim();
  return { title: credit[1], artist: artist.includes(guest) ? artist : artist + '、' + guest };
}

export function createMusicPlayer(
  config: VoidfeedConfig['music'],
  request = fetch,
  getToken = async () => (await readFile(config.tokenFile, 'utf8')).trim()
) {
  const base = 'http://127.0.0.1:' + config.port + '/api/v1/';
  // Credentials stay on the loopback connection to Pear Desktop. Never
  // forward a URL, headers or an arbitrary request body from the browser.
  async function call(route: string, method: 'POST' | 'GET', seconds?: number) {
    const token = await getToken();
    if (!token) throw new Error('Missing bridge authorization');
    const response = await request(base + route, {
      method, redirect: 'error', signal: AbortSignal.timeout(route === 'queue' ? 400 : 2400),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: seconds === undefined ? undefined : JSON.stringify({ seconds }),
    });
    if (!response.ok && !(route === 'bridge/now-playing' && response.status === 404)) {
      throw new Error('Music player unavailable');
    }
    return response;
  }

  // The player can report English metadata while the queue has localized
  // names. Match by ID even when the queue selection lags a track change.
  async function queueNames(videoId: string) {
    const response = await call('queue', 'GET');
    const { items } = await response.json() as { items: QueueItem[] };
    for (const item of items) {
      const track = item.playlistPanelVideoRenderer ??
        item.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer;
      if (track?.videoId !== videoId) continue;
      return { title: chineseText(track.title), artist: chineseText(track.shortBylineText) };
    }
  }

  // Share the lookup across polls. Retry a missing or unavailable queue
  // after a short delay without holding up playback controls.
  let cached: { id: string; names: ReturnType<typeof queueNames>; retryAt: number } | undefined;
  function localizedNames(videoId: string) {
    if (cached?.id === videoId && Date.now() < cached.retryAt) return cached.names;
    const names = queueNames(videoId).catch(() => undefined);
    const entry = { id: videoId, names, retryAt: Infinity };
    cached = entry;
    void names.then(result => {
      if (!result) entry.retryAt = Date.now() + 10_000;
    });
    return names;
  }

  async function readSong() {
    let response = await call('bridge/now-playing', 'GET');
    // Older installations expose controls and playback time only.
    if (response.status === 404) response = await call('song', 'GET');
    if (response.status === 204) return null;
    return await response.json() as Song | null;
  }

  async function current() {
    const song = await readSong();
    if (!song?.videoId) return null;
    const names = song.title || song.artist ? await localizedNames(song.videoId) : undefined;
    const lines = (song.lines ?? []).filter(line => Number.isFinite(line.timeInMs) && typeof line.text === 'string')
      .map(({ timeInMs, text, translation }) => ({
        timeInMs, text, translation: typeof translation === 'string' && translation.trim() !== text.trim()
          ? translation.trim() || undefined : undefined,
      })).sort((a, b) => a.timeInMs - b.timeInMs);
    return {
      videoId: song.videoId,
      ...displayNames(names?.title ?? song.title, names?.artist ?? song.artist),
      cover: /^https:\/\/[\w.-]+\.(googleusercontent\.com|ytimg\.com|ggpht\.com)\//i.test(song.imageSrc ?? '') ? song.imageSrc : undefined,
      duration: Math.max(0, song.songDuration || 0), elapsed: Math.max(0, song.elapsedSeconds || 0),
      paused: song.isPaused ?? true, rate: song.playbackRate ?? 1,
      lyricState: song.lyricState ?? 'unsupported', lines,
    };
  }

  async function control(command: MusicCommand) {
    if (command.action === 'seek') {
      // The track may have changed while the user was dragging the thumb.
      const song = await readSong();
      if (!song?.videoId || song.videoId !== command.videoId || !song.songDuration || command.seconds > song.songDuration) return false;
      await call('seek-to', 'POST', command.seconds);
    } else {
      await call(command.action, 'POST');
    }
    return true;
  }

  return { current, control };
}
