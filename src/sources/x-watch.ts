import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import type { SignalItem, SourceAdapter, SourceConfig } from '../types.js';
import { fetchJson } from '../utils/http.js';
import { cleanSignalText, inferTags, stableId, truncateText } from '../utils/text.js';

interface Post { id: string; text: string; note_tweet?: { text?: string }; created_at: string }
interface SearchResult { data?: Post[]; meta?: { result_count?: number }; errors?: unknown[] }
interface Ledger {
  day: string;
  daily: number;
  total: number;
  cursor: Record<string, string>;
  last: number;
  index: number;
  lastHandle?: string;
  lastBatch?: string[];
  lastError?: string;
  checked?: Record<string,number>;
  lastCount?: number;
  lastSuccess?: number;
  lastWake?: number;
}

const PAGE = 10; // minimum page size for recent search
const HOUR = 3_600_000;
const AI_FILTER = '(AI OR LLM OR GPT OR Grok OR xAI OR Claude OR Codex OR Gemini OR OpenAI OR Qwen OR Agent OR DLSS OR "大模型" OR "人工智能" OR "生成AI")';
const normalizeHandle = (h: string) => h.trim().replace(/^@/, '').toLowerCase();
// Resolve credentials only after budget checks. Never put a token in argv, the ledger or error output.
async function readBearer() {
  if (process.env.VOIDFEED_X_BEARER_TOKEN) return process.env.VOIDFEED_X_BEARER_TOKEN.trim();
  if (process.platform !== 'darwin') return;
  try {
    const { stdout } = await promisify(execFile)('/usr/bin/security', [
      'find-generic-password', '-s', 'com.voidfeed.x-api.read', '-a', 'voidfeed', '-w',
    ], { encoding: 'utf8', timeout: 5000, maxBuffer: 4096 });
    return stdout.trim();
  } catch {
    return undefined;
  }
}

const request = (url: string, bearer: string) => fetchJson<SearchResult>(url, {
  headers: { Authorization: 'Bearer ' + bearer }, retries: 0, redirect: 'error',
});

function cap(value: number, maximum: number) {
  if (!Number.isSafeInteger(value) || value < PAGE || value > maximum) throw new Error('Invalid X read limit');
  return value;
}

// An explicit, one-day catch-up can only fund original posts. The normal
// limit still applies to every other account, even mid-batch.
function verbatimLimit(src: SourceConfig, now: number, daily: number) {
  const extra = src.verbatimCatchUp;
  if (!extra || !src.verbatimHandles?.length) return daily;
  const until = Date.parse(extra.until);
  if (!(now < until) || Math.floor(now / 86400000) !== Math.floor((until - 1) / 86400000)) return daily;
  return Math.max(daily, cap(extra.dailyLimit, 2000));
}

// One configured author per query avoids paid author expansions. Each author has
// a separate high-water mark. If more than ten posts arrive, sample the newest ten.
export class XWatchAdapter implements SourceAdapter {
  readonly kind = 'x-watch' as const;

  constructor(private readonly search = request, private readonly now = Date.now,
    private readonly token: () => string | undefined | Promise<string | undefined> = readBearer) {}

  async fetch(src: SourceConfig, context?: { canPoll: () => boolean; wake: boolean }): Promise<SignalItem[]> {
    const canPoll = () => !src.onlyWhenActive || context?.canPoll() === true;
    if (src.enabled !== true || !canPoll()) return [];
    const file = src.watchLedger;
    if (!file) throw new Error('Missing X watch ledger path');
    const handles = [...new Set((src.handles ?? []).map(normalizeHandle))];
    const aiOnly = new Set((src.aiOnlyHandles ?? []).map(normalizeHandle));
    const verbatim = new Set((src.verbatimHandles ?? []).map(normalizeHandle));
    if ([...verbatim].some(h => !handles.includes(h))) throw new Error('Unwatched verbatim account');
    const size = src.accountsPerRefresh ?? 1;
    if (!Number.isInteger(size) || size < 1 || size > 6 || [...aiOnly].some(h => !handles.includes(h))) {
      throw new Error('Invalid X watch batch or filtered account');
    }
    if (!handles.length || handles.length > 50 || handles.some(h => !/^[a-z0-9_]{1,15}$/.test(h))) {
      throw new Error('Expected 1–50 X handles');
    }
    const daily = cap(src.dailyReads ?? 30, 2000);
    const total = cap(src.totalReads ?? 2000, 2000);
    const time = this.now();
    const now = new Date(time).toISOString();
    const day = now.slice(0, 10);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const lock = file + '.lock';
    const fd = fs.openSync(lock, 'wx', 0o600);
    try {
      const state: Ledger = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) :
        { day, daily: 0, total: 0, cursor: {}, last: 0, index: 0 };
      if (!/^\d{4}-\d\d-\d\d$/.test(state.day) || !state.cursor || typeof state.cursor !== 'object'
          || Array.isArray(state.cursor) || ![state.daily, state.total, state.index, state.last].every(v => Number.isSafeInteger(v) && v >= 0)) {
        throw new Error('Invalid X watch ledger');
      }
      if (day > state.day) { state.day = day; state.daily = 0; }
      const withinBudget = (handle: string) => state.total + PAGE <= total &&
        state.daily + PAGE <= (verbatim.has(handle) ? verbatimLimit(src, this.now(), daily) : daily);
      const checked = state.checked ??= {};
      if (state.lastHandle && !checked['@' + state.lastHandle]) checked['@' + state.lastHandle] = state.last;
      // Wake can advance to the next authors, but never repeat the same author
      // within 15 minutes or run another early batch for a quick relock.
      const wake = context?.wake && src.onlyWhenActive;
      const earlyWake = wake && time - (state.lastWake ?? 0) >= 15 * 60_000 && time - state.last >= 60_000;
      if (!earlyWake && (state.lastBatch || size === 1) && time - state.last < 15 * 60_000) return [];
      const startOfDay = Date.parse(day);
      const lastCheck = (h: string) => checked['@' + h] ?? 0;
      // Check the full-text list first each budget day. Afterwards resume
      // oldest-first rotation so new accounts cannot monopolize tomorrow.
      const firstPass = (h: string) => Number(verbatim.has(h) && lastCheck(h) < startOfDay);
      const authors = handles.filter(h => time - lastCheck(h) >= 15 * 60_000 && withinBudget(h))
        .sort((a,b) => firstPass(b) - firstPass(a) || lastCheck(a) - lastCheck(b)).slice(0, size);
      if (!authors.length) return [];
      const bearer = await this.token();
      if (!canPoll()) return [];
      if (!bearer) throw new Error('X API credential unavailable');
      const save = () => {
        fs.writeFileSync(file + '.tmp', JSON.stringify(state), { mode: 0o600 });
        fs.renameSync(file + '.tmp', file);
      };
      state.last = time;
      if (wake) state.lastWake = time;
      state.lastBatch = [];
      state.lastCount = 0;
      delete state.lastError;
      const items: SignalItem[] = [];
      for (const handle of authors) {
        if (!canPoll()) break;
        if (!withinBudget(handle)) continue;
        const key = '@' + handle;
        const url = new URL('https://api.x.com/2/tweets/search/recent');
        const filter = aiOnly.has(handle) ? ' ' + AI_FILTER : '';
        url.searchParams.set('query', 'from:' + handle + filter + ' -is:reply -is:retweet');
        const full = verbatim.has(handle);
        url.searchParams.set('tweet.fields', full ? 'created_at,note_tweet' : 'created_at');
        url.searchParams.set('max_results', String(PAGE));
        if (state.cursor[key] && time - (checked[key] ?? 0) < 6 * 24 * HOUR) {
          url.searchParams.set('since_id', state.cursor[key]);
        } else {
          url.searchParams.set('start_time', new Date(time - Math.min(48, src.maxAgeHours ?? 24) * HOUR).toISOString());
        }
        // A crash or ambiguous response consumes the reservation; never retry a paid request automatically.
        state.index++;
        state.lastHandle = handle;
        checked[key] = time;
        state.daily += PAGE;
        state.total += PAGE;
        save();
        try {
          const response = await this.search(url.href, bearer);
          const posts = response.data ?? [];
          if (!Array.isArray(posts) || posts.length > PAGE || response.errors?.length ||
              response.meta?.result_count !== posts.length || posts.some(p => typeof p.id !== 'string' || !/^\d{1,20}$/.test(p.id)
                || typeof p.text !== 'string' || !Number.isFinite(Date.parse(p.created_at)))) {
            throw new Error('Incomplete response');
          }
          state.lastBatch.push(handle);
          state.lastCount += posts.length;
          state.lastSuccess = time;
          state.daily -= PAGE - posts.length;
          state.total -= PAGE - posts.length;
          for (const p of posts) {
            if (BigInt(p.id) > BigInt(state.cursor[key] ?? '0')) state.cursor[key] = p.id;
            const note = p.note_tweet?.text;
            const raw = full && typeof note === 'string' && note.trim() ? note : p.text;
            if (!raw.trim()) continue;
            const text = cleanSignalText(raw) || (full ? raw.trim() : '');
            const title = truncateText(text, 125);
            if (!full && title.length < 12) continue;
            items.push({
              id: stableId([src.id, p.id]), sourceId: src.id, sourceLabel: src.label, author: key,
              title, postText: full ? raw : undefined,
              summary: !full && text.length > title.length ? truncateText(text.slice(title.length - 1), 200) : undefined,
              publishedAt: new Date(p.created_at).toISOString(), fetchedAt: now,
              url: 'https://x.com/' + handle + '/status/' + p.id, tags: inferTags(text, ['X']), score: 91,
            });
          }
        } catch (err) {
          const status = err instanceof Error && /^HTTP (\d{3})\b/.exec(err.message)?.[1];
          state.lastError = status ? 'X API HTTP ' + status : 'X API request failed';
          save();
          if (!state.lastBatch.length) throw new Error(state.lastError);
          break;
        }
        save();
      }
      console.log(`[voidfeed] X watch ${now}: accounts=${state.lastBatch.length} returned=${state.lastCount} short=${state.lastCount-items.length}`);
      return items;
    } finally {
      fs.closeSync(fd);
      fs.unlinkSync(lock);
    }
  }
}

// Expose only operational counters to the management page, never cursors, paths or credentials.
export function watchStatus(src: SourceConfig, now = Date.now()) {
  const dailyLimit = verbatimLimit(src, now, src.dailyReads ?? 30);
  const totalLimit = src.totalReads ?? 2000;
  const base = { handles: src.handles ?? [], aiOnlyHandles: src.aiOnlyHandles ?? [],
    verbatimHandles: src.verbatimHandles ?? [],
    accountsPerRefresh: src.accountsPerRefresh ?? 1, dailyLimit, totalLimit };
  try {
    if (!src.watchLedger || !fs.existsSync(src.watchLedger)) return { ...base, state: 'waiting', daily: 0, total: 0 };
    const entry: Ledger = JSON.parse(fs.readFileSync(src.watchLedger, 'utf8'));
    if (![entry.total, entry.daily, entry.last].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error();
    const daily = entry.day === new Date(now).toISOString().slice(0, 10) ? entry.daily : 0;
    const state = entry.lastError ? 'error' : entry.total + PAGE > totalLimit ? 'total-limit' : daily + PAGE > dailyLimit ? 'daily-limit'
      : entry.lastSuccess === entry.last ? 'active' : 'unconfirmed';
    return { ...base, state, daily, total: entry.total, last: entry.last,
      handle: entry.lastHandle, batch: entry.lastBatch, count: entry.lastCount, error: entry.lastError };
  } catch {
    return { ...base, state: 'ledger-error', daily: undefined, total: undefined };
  }
}
