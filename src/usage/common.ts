import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { estimateCostUsd, type PricingOverrides, type TokenCounts } from './pricing.js';
import type { ProviderUsageSnapshot, TokenCost, TokenCostSummary } from './types.js';

export interface CollectorOptions {
  enabled?: boolean;
  binaryPath?: string;
  now?: number;
  pricing?: PricingOverrides;
  readQuota?: () => Promise<unknown>;
}

export type Quotas = Pick<ProviderUsageSnapshot, 'fiveHour' | 'weekly' | 'plan' | 'extraGroups'>;

export function resolveBinary(name: string, configured?: string, home = os.homedir()): string {
  if (configured) return configured.startsWith('~/') ? path.join(home, configured.slice(2)) : configured;
  const local = path.join(home, '.local', 'bin', name);
  try {
    fs.accessSync(local, fs.constants.X_OK);
    return local;
  } catch {
    return name;
  }
}

export function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

export function parseObject(line: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(line);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // A running session may still be writing the last line.
  }
}

export function count(raw: unknown): number {
  const value = typeof raw === 'string' ? Number(raw) : raw;
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export interface Entry extends TokenCounts {
  ts: number;
  model: string;
}

export interface FileUsage {
  entries: Entry[];
  latest?: { ts: number; quotas: Quotas };
  incomplete?: boolean;
}

export type FileCache = Map<string, FileUsage & { mtimeMs: number; size: number }>;

export async function listDir(dir: string): Promise<fs.Dirent[]> {
  try {
    return await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

export async function listSessions(dir: string, files: string[]): Promise<void> {
  for (const entry of await listDir(dir)) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) await listSessions(file, files);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(file);
  }
}

export const monthMs = 30 * 86_400_000;

// Cache parsed events, never prompts or precomputed time windows. Each parser
// starts fresh per file, even when only the tail of a session changed.
export async function scanLogs(
  files: string[],
  cache: FileCache,
  cutoff: number,
  parse: (lines: AsyncIterable<string>) => Promise<FileUsage>
): Promise<FileUsage> {
  const result: FileUsage = { entries: [] };
  const retained = new Set<string>();
  for (const file of files) {
    try {
      const stat = await fs.promises.lstat(file);
      if (!stat.isFile() || stat.mtimeMs < cutoff) continue;
      const { mtimeMs, size } = stat;
      let data = cache.get(file);
      if (!data || data.mtimeMs !== mtimeMs || data.size !== size) {
        const handle = await fs.promises.open(file, 'r');
        try {
          data = { ...await parse(handle.readLines()), mtimeMs, size };
          cache.set(file, data);
        } finally {
          await handle.close();
        }
      }
      retained.add(file);
      for (const entry of data.entries) result.entries.push(entry);
      if (data.latest && (!result.latest || data.latest.ts >= result.latest.ts)) result.latest = data.latest;
    } catch (err) {
      // Files may move to the archive during a poll. Keep other sessions
      // usable and signal any unexpected read failure without leaking paths.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') result.incomplete = true;
    }
  }
  for (const file of cache.keys()) {
    if (!retained.has(file)) cache.delete(file);
  }
  return result;
}

function emptyCost(): TokenCost {
  return { uncachedInputTokens: 0, cachedInputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0 };
}

function emptySummary(): TokenCostSummary {
  return { ...emptyCost(), byModel: Object.create(null) };
}

function add(summary: TokenCostSummary, model: string, cost: TokenCost): void {
  const row = summary.byModel[model] ??= emptyCost();
  for (const target of [summary, row]) {
    target.uncachedInputTokens += cost.uncachedInputTokens;
    target.cachedInputTokens += cost.cachedInputTokens;
    target.outputTokens += cost.outputTokens;
    target.totalTokens += cost.totalTokens;
    target.estimatedCostUsd += cost.estimatedCostUsd;
  }
}

export function combine(summaries: TokenCostSummary[]): TokenCostSummary {
  const total = emptySummary();
  for (const summary of summaries) {
    for (const [model, cost] of Object.entries(summary.byModel)) add(total, model, cost);
  }
  return total;
}

export function summarize(entries: Entry[], now: number, pricing?: PricingOverrides) {
  const today = emptySummary();
  const last5h = emptySummary();
  const last30d = emptySummary();
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  for (const entry of entries) {
    if (!Number.isFinite(entry.ts) || entry.ts < now - monthMs || entry.ts > now) continue;
    const { model, uncachedInput, cachedInput, output } = entry;
    const cost = {
      uncachedInputTokens: uncachedInput,
      cachedInputTokens: cachedInput,
      outputTokens: output,
      totalTokens: uncachedInput + cachedInput + output,
      estimatedCostUsd: estimateCostUsd(model, entry, pricing),
    };
    add(last30d, model, cost);
    if (entry.ts >= midnight) add(today, model, cost);
    if (entry.ts >= now - 5 * 3_600_000) add(last5h, model, cost);
  }
  return { today, last5h, last30d };
}

export async function collect(
  id: ProviderUsageSnapshot['id'],
  opts: CollectorOptions,
  readLive: () => Promise<Quotas | undefined>,
  readLogs: (cutoff: number) => Promise<FileUsage>
): Promise<ProviderUsageSnapshot> {
  const now = opts.now ?? Date.now();
  const [live, logs] = await Promise.allSettled([readLive(), readLogs(now - monthMs)]);
  const current = live.status === 'fulfilled' ? live.value : undefined;
  const data = logs.status === 'fulfilled' ? logs.value : undefined;
  const quotas = current ?? data?.latest?.quotas;
  // Never expose CLI stderr, log contents or local paths in the snapshot.
  const error = !data || data.incomplete ? 'Usage logs incomplete' : !quotas ? 'Quota unavailable' : undefined;
  return {
    id, name: id === 'agy' ? 'AGY' : 'Codex',
    updatedAt: new Date(now).toISOString(),
    ok: !error, error,
    quotaSource: current ? 'live' : quotas ? 'cache' : 'none',
    ...quotas,
    ...summarize(data?.entries ?? [], now, opts.pricing),
  };
}
