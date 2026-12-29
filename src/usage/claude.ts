import os from 'node:os';
import path from 'node:path';
import { count, listSessions, monthMs, parseObject, scanLogs, summarize,
  type CollectorOptions, type Entry, type FileCache } from './common.js';
import type { ProviderUsageSnapshot } from './types.js';

export interface ClaudeOptions extends CollectorOptions { sessionsDir?: string }
type Turn = Entry & { key: string };
const cache: FileCache = new Map();

// Claude can repeat a message across blocks, subagent logs and session copies.
// Keep only accounting fields. Never store a prompt, completion or project path in the response.
async function parse(lines: AsyncIterable<string>) {
  const entries: Turn[] = [];
  for await (const line of lines) {
    const row = parseObject(line);
    if (row?.type !== 'assistant' || typeof row.timestamp !== 'string') continue;
    const msg = row.message as { id?: string; model?: string; usage?: Record<string, unknown> };
    const usage = msg?.usage;
    const ts = Date.parse(row.timestamp);
    if (!usage || !msg.id || !Number.isFinite(ts) || typeof msg.model !== 'string' || msg.model === '<synthetic>') continue;
    entries.push({
      key: msg.id, ts, model: msg.model,
      uncachedInput: count(usage.input_tokens) + count(usage.cache_creation_input_tokens),
      cachedInput: count(usage.cache_read_input_tokens), output: count(usage.output_tokens),
    });
  }
  return { entries };
}

export async function collectClaudeUsage(opts: ClaudeOptions = {}): Promise<ProviderUsageSnapshot> {
  const now = opts.now ?? Date.now();
  const root = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const files: string[] = [];
  await listSessions(opts.sessionsDir ?? path.join(root, 'projects'), files);
  const data = await scanLogs(files, cache, now - monthMs, parse);
  const unique = new Map<string, Turn>();
  for (const entry of data.entries as Turn[]) {
    const prior = unique.get(entry.key);
    if (!prior || entry.output >= prior.output) unique.set(entry.key, entry);
  }
  return {
    id: 'claude', name: 'Claude Code', updatedAt: new Date(now).toISOString(),
    ok: !data.incomplete, error: data.incomplete ? 'Usage logs incomplete' : undefined,
    quotaSource: 'none', ...summarize([...unique.values()], now, opts.pricing),
  };
}
