import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {
  clampPercent, collect, count, listDir, parseObject, resolveBinary, scanLogs,
  type CollectorOptions, type FileCache, type FileUsage, type Quotas,
} from './common.js';
import type { ProviderUsageSnapshot, QuotaGroup } from './types.js';

export interface AgyOptions extends CollectorOptions {
  brainDir?: string;
}

interface AgyGroup {
  name?: string;
  buckets?: { window: string; remaining_fraction: number; reset_time?: string }[];
}

function parseGroup(raw: AgyGroup): QuotaGroup {
  const group: QuotaGroup = { name: typeof raw?.name === 'string' ? raw.name : 'AGY' };
  if (!Array.isArray(raw?.buckets)) return group;
  for (const bucket of raw.buckets) {
    const fraction = bucket?.remaining_fraction;
    if (!Number.isFinite(fraction) || !['5h', 'weekly'].includes(bucket.window)) continue;
    const short = bucket.window === '5h';
    const reset = bucket.reset_time;
    group[short ? 'fiveHour' : 'weekly'] = {
      usedPercent: clampPercent(Math.round((1 - fraction) * 1000) / 10),
      remainingPercent: clampPercent(Math.round(fraction * 1000) / 10),
      windowMinutes: short ? 300 : 10080,
      resetsAt: typeof reset === 'string' && Number.isFinite(Date.parse(reset)) ? reset : undefined,
    };
  }
  return group;
}

export function parseAgyQuota(raw: unknown): Quotas | undefined {
  const response = raw as { status?: string; command?: { data?: { groups?: AgyGroup[] } } };
  const groups = response?.command?.data?.groups;
  if (response?.status !== 'SUCCESS' || !Array.isArray(groups) || !groups.length) return;
  const parsed = groups.map(parseGroup);
  const primary = parsed.find((group) => /gemini/i.test(group.name)) ?? parsed[0];
  if (!primary.fiveHour && !primary.weekly) return;
  return {
    fiveHour: primary.fiveHour,
    weekly: primary.weekly,
    extraGroups: parsed.filter((group) => group !== primary),
  };
}

function readQuota(binary: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(binary, ['usage', '--json'], { timeout: 18_000 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(parseObject(stdout));
    });
  });
}

async function parseTranscript(lines: AsyncIterable<string>): Promise<FileUsage> {
  const entries = [];
  for await (const line of lines) {
    const row = parseObject(line);
    if (typeof row?.created_at !== 'string') continue;
    const ts = Date.parse(row.created_at);
    const uncachedInput = count(row.input_tokens);
    const cachedInput = count(row.cache_read_tokens);
    const output = count(row.output_tokens);
    if (!Number.isFinite(ts) || !(uncachedInput + cachedInput + output)) continue;
    const model = typeof row.model === 'string' && row.model ? row.model : 'unknown';
    entries.push({ ts, model, uncachedInput, cachedInput, output });
  }
  return { entries };
}

const cache: FileCache = new Map();

export function collectAgyUsage(opts: AgyOptions = {}): Promise<ProviderUsageSnapshot> {
  return collect('agy', opts, async () => {
    const raw = opts.readQuota ? await opts.readQuota() : await readQuota(resolveBinary('agy', opts.binaryPath));
    return parseAgyQuota(raw);
  }, async (cutoff) => {
    const root = opts.brainDir ?? path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
    const files = (await listDir(root))
      .filter((dir) => dir.isDirectory())
      .map((dir) => path.join(root, dir.name, '.system_generated', 'logs', 'transcript.jsonl'));
    return scanLogs(files, cache, cutoff, parseTranscript);
  });
}
