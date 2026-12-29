import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {
  clampPercent, collect, count, listSessions, parseObject, resolveBinary, scanLogs,
  type CollectorOptions, type FileCache, type FileUsage, type Quotas,
} from './common.js';
import type { ProviderUsageSnapshot } from './types.js';

export interface CodexOptions extends CollectorOptions {
  sessionsDir?: string;
  archivedSessionsDir?: string;
  timeoutMs?: number;
}

interface RateWindow {
  usedPercent?: number;
  used_percent?: number;
  windowDurationMins?: number;
  window_minutes?: number;
  resetsAt?: number;
  resets_at?: number;
}

export function parseCodexQuota(raw: unknown): Quotas | undefined {
  const limits = raw as { primary?: RateWindow; secondary?: RateWindow; planType?: string; plan_type?: string };
  if (!limits) return;
  const plan = limits.planType ?? limits.plan_type;
  const quotas: Quotas = { plan: typeof plan === 'string' ? plan : undefined };
  for (const window of [limits.primary, limits.secondary]) {
    if (!window) continue;
    const minutes = count(window.windowDurationMins ?? window.window_minutes);
    const percent = window.usedPercent ?? window.used_percent;
    if (!minutes || typeof percent !== 'number' || !Number.isFinite(percent)) continue;
    const usedPercent = clampPercent(percent);
    const seconds = window.resetsAt ?? window.resets_at;
    const date = typeof seconds === 'number' ? new Date(seconds * 1000) : undefined;
    quotas[minutes <= 360 ? 'fiveHour' : 'weekly'] = {
      usedPercent,
      remainingPercent: 100 - usedPercent,
      windowMinutes: minutes,
      resetsAt: date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined,
    };
  }
  if (quotas.fiveHour || quotas.weekly) return quotas;
}

function readQuota(binary: string, timeoutMs = 10_000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let done = false;
    let initialized = false;
    let buffer = '';
    const timeout = setTimeout(() => finish(), timeoutMs);

    function finish(result?: unknown): void {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      child.stdin.end();
      if (child.kill()) {
        const force = setTimeout(() => child.kill('SIGKILL'), 500);
        force.unref();
        child.once('close', () => clearTimeout(force));
      }
      if (result) resolve(result);
      else reject(new Error('Codex quota request failed'));
    }

    function send(id: number, method: string, params: object): void {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    }

    child.once('error', () => finish());
    child.once('close', () => finish());
    child.stdin.on('error', () => finish());
    child.stdout.on('error', () => finish());
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (done) return;
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const message = parseObject(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (message?.id !== (initialized ? 2 : 1)) continue;
        if (message.error) return finish();
        if (initialized) return finish((message.result as { rateLimits?: unknown })?.rateLimits);
        initialized = true;
        send(2, 'account/rateLimits/read', {});
      }
      if (buffer.length > 1_048_576) finish();
    });
    send(1, 'initialize', { clientInfo: { name: 'voidfeed', version: '0.2.0' } });
  });
}

interface Usage {
  input_tokens: number;
  cached_input_tokens?: number;
  output_tokens: number;
  reasoning_output_tokens?: number;
  total_tokens?: number;
}

interface Payload {
  type?: string;
  model?: string;
  rate_limits?: unknown;
  last_usage_includes_reasoning?: boolean;
  info?: {
    total_token_usage?: Usage;
    last_token_usage?: Usage;
    last_usage_includes_reasoning?: boolean;
  };
}

function validUsage(raw: Usage | undefined): raw is Usage {
  return !!raw
    && Number.isSafeInteger(raw.input_tokens) && raw.input_tokens >= 0
    && Number.isSafeInteger(raw.output_tokens) && raw.output_tokens >= 0;
}

function counters(raw: Usage, includesReasoning: boolean) {
  const input = count(raw.input_tokens);
  const cached = count(raw.cached_input_tokens);
  const output = count(raw.output_tokens) + (includesReasoning ? 0 : count(raw.reasoning_output_tokens));
  return { input, cached, output, total: count(raw.total_tokens) || input + output };
}

async function parseSession(lines: AsyncIterable<string>): Promise<FileUsage> {
  const data: FileUsage = { entries: [] };
  let model = 'unknown';
  let previous = { input: 0, cached: 0, output: 0, total: 0 };
  for await (const line of lines) {
    if (!line.includes('"turn_context"') && !line.includes('"token_count"')) continue;
    const row = parseObject(line);
    const payload = row?.payload as Payload | undefined;
    if (!row || !payload) continue;
    if (row.type === 'turn_context' && typeof payload.model === 'string') model = payload.model;
    if (row.type !== 'event_msg' || payload.type !== 'token_count') continue;
    const ts = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
    const quotas = parseCodexQuota(payload.rate_limits);
    if (quotas && Number.isFinite(ts) && (!data.latest || ts >= data.latest.ts)) data.latest = { ts, quotas };

    const info = payload.info;
    // A partial snapshot must not reset the baseline and charge the whole file twice.
    if (!info || !validUsage(info.total_token_usage)) continue;
    const includesReasoning = (info.last_usage_includes_reasoning ?? payload.last_usage_includes_reasoning) !== false;
    const current = counters(info.total_token_usage, includesReasoning);
    const reset = current.total < previous.total;
    const end = reset && validUsage(info.last_token_usage) ? counters(info.last_token_usage, includesReasoning) : current;
    const input = Math.max(0, end.input - (reset ? 0 : previous.input));
    const cachedInput = Math.min(input, Math.max(0, end.cached - (reset ? 0 : previous.cached)));
    const output = Math.max(0, end.output - (reset ? 0 : previous.output));
    previous = current;
    if (!Number.isFinite(ts) || !(input + output)) continue;
    // Cached input is a subset of input. Reasoning normally belongs to output.
    data.entries.push({ ts, model, uncachedInput: input - cachedInput, cachedInput, output });
  }
  return data;
}

const cache: FileCache = new Map();
const archiveCache: FileCache = new Map();

async function scanSessions(dir: string, cache: FileCache, cutoff: number): Promise<FileUsage> {
  const files: string[] = [];
  await listSessions(dir, files);
  return scanLogs(files, cache, cutoff, parseSession);
}

export function collectCodexUsage(opts: CodexOptions = {}): Promise<ProviderUsageSnapshot> {
  return collect('codex', opts, async () => {
    const raw = opts.readQuota
      ? await opts.readQuota()
      : await readQuota(resolveBinary('codex', opts.binaryPath), opts.timeoutMs);
    return parseCodexQuota(raw);
  }, async (cutoff) => {
    const dir = opts.sessionsDir ?? path.join(os.homedir(), '.codex', 'sessions');
    const archive = opts.archivedSessionsDir ?? (path.basename(dir) === 'sessions'
      ? path.join(path.dirname(dir), 'archived_sessions') : undefined);
    const sessions = await scanSessions(dir, cache, cutoff);
    if (archive && path.resolve(archive) !== path.resolve(dir)) {
      // Archived sessions contribute tokens, but only active sessions supply quota fallback.
      const archived = await scanSessions(archive, archiveCache, cutoff);
      sessions.entries = sessions.entries.concat(archived.entries);
      if (archived.incomplete) sessions.incomplete = true;
    }
    return sessions;
  });
}
