import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { collectAgyUsage, parseAgyQuota } from '../src/usage/agy.js';
import { collectCodexUsage, parseCodexQuota } from '../src/usage/codex.js';
import { resolveBinary } from '../src/usage/common.js';
import { estimateCostUsd } from '../src/usage/pricing.js';
import { UsageService } from '../src/usage/service.js';

const hour = 3_600_000;
const month = 30 * 24 * hour;
const now = new Date(2026, 11, 28, 9, 0).getTime();
const iso = (ts: number) => new Date(ts).toISOString();

function fixture(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(process.cwd(), 'src/usage/.fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeLog(file: string, rows: unknown[], time = now): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((row) => typeof row === 'string' ? row : JSON.stringify(row)).join('\n'));
  fs.utimesSync(file, time / 1000, time / 1000);
  return file;
}

function binary(root: string, name: string, program: string): string {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '#!/usr/bin/env node\n' + program, { mode: 0o700 });
  return file;
}

const agyQuota = {
  status: 'SUCCESS',
  command: { name: 'usage', data: { groups: [
    { name: 'Claude and GPT models', buckets: [
      { window: 'weekly', remaining_fraction: 1 }, { window: '5h', remaining_fraction: 0.8 },
    ] },
    { name: 'Gemini Models', buckets: [
      { window: 'weekly', remaining_fraction: 0.9442, reset_time: '2027-01-04T01:00:13Z' },
      { window: '5h', remaining_fraction: 0.8244, reset_time: '2026-12-28T11:41:16Z' },
    ] },
  ] } },
};
const codexQuota = {
  limitId: 'codex', planType: 'pro',
  primary: { usedPercent: 3, windowDurationMins: 10080, resetsAt: 1799022609 },
  secondary: { usedPercent: 17, windowDurationMins: 300, resetsAt: 1798458076 },
};

function transcript(root: string, id = 'a'): string {
  return path.join(root, id, '.system_generated/logs/transcript.jsonl');
}

function agyRow(ts: number, input = 100, model = 'gemini-4-neon-xhigh') {
  return { created_at: iso(ts), model, input_tokens: input, cache_read_tokens: 60, output_tokens: 10 };
}

function turn(model: string) {
  return { type: 'turn_context', payload: { model } };
}

function usage(input: number, cached: number, output: number) {
  return { input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: 2 };
}

function event(ts: number, total?: ReturnType<typeof usage>, extra = {}, rate_limits?: unknown) {
  return {
    type: 'event_msg', timestamp: iso(ts),
    payload: { type: 'token_count', info: total ? { total_token_usage: total, ...extra } : null, rate_limits },
  };
}

test('binary resolution honors explicit paths and checks ~/.local/bin before PATH', (t) => {
  const root = fixture(t);
  for (const name of ['agy', 'codex']) {
    assert.equal(resolveBinary(name, undefined, root), name);
    const local = binary(root, '.local/bin/' + name, '');
    assert.equal(resolveBinary(name, undefined, root), local);
    assert.equal(resolveBinary(name, '~/custom', root), path.join(root, 'custom'));
  }
});

test('AGY runs usage --json, selects Gemini, rounds remaining fractions and keeps other groups', async (t) => {
  const brainDir = fixture(t);
  const binaryPath = binary(brainDir, 'fake agy', `
    if (JSON.stringify(process.argv.slice(2)) !== '["usage","--json"]') process.exit(1);
    console.log(JSON.stringify(${JSON.stringify(agyQuota)}));
  `);
  const result = await collectAgyUsage({ brainDir, binaryPath, now });
  assert.equal(result.quotaSource, 'live');
  assert.equal(result.ok, true);
  assert.deepEqual(result.fiveHour, {
    usedPercent: 17.6, remainingPercent: 82.4, windowMinutes: 300, resetsAt: '2026-12-28T11:41:16Z',
  });
  assert.deepEqual(result.weekly, {
    usedPercent: 5.6, remainingPercent: 94.4, windowMinutes: 10080, resetsAt: '2027-01-04T01:00:13Z',
  });
  assert.equal(result.extraGroups?.[0].name, 'Claude and GPT models');
  assert.equal(result.extraGroups?.[0].weekly?.usedPercent, 0);
  assert.equal(result.extraGroups?.[0].fiveHour?.usedPercent, 20);
});

test('AGY falls back to the first group, bounds percentages and rejects invalid responses', () => {
  const groups = [{ name: 'Other', buckets: [
    { window: 'weekly', remaining_fraction: -1 }, { window: '5h', remaining_fraction: 2 },
  ] }];
  const parsed = parseAgyQuota({ status: 'SUCCESS', command: { data: { groups } } });
  assert.equal(parsed?.weekly?.usedPercent, 100);
  assert.equal(parsed?.fiveHour?.usedPercent, 0);
  assert.equal(parsed?.weekly?.remainingPercent, 0);
  assert.equal(parsed?.fiveHour?.remainingPercent, 100);
  assert.equal(parseAgyQuota({ ...agyQuota, status: 'FAILURE' }), undefined);
  assert.equal(parseAgyQuota({ status: 'SUCCESS' }), undefined);
});

test('AGY separates cached reads and includes exact local midnight, 5h and 30d boundaries', async (t) => {
  const brainDir = fixture(t);
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  writeLog(transcript(brainDir), [
    agyRow(now - month - 1), agyRow(now - month), agyRow(midnight - 1), agyRow(midnight),
    agyRow(now - 5 * hour - 1), agyRow(now - 5 * hour), agyRow(now), agyRow(now + 1),
    null, { created_at: 'invalid', input_tokens: 8 }, '{"partial":',
  ]);
  writeLog(transcript(brainDir, 'b'), [agyRow(now, 5, 'claude-opus-5-5-high')], now - month);
  writeLog(transcript(brainDir, 'stale'), [agyRow(now)], now - month - 1000);
  const open = t.mock.method(fs.promises, 'open');
  const result = await collectAgyUsage({ brainDir, now, readQuota: async () => agyQuota });
  assert.equal(open.mock.callCount(), 2);
  assert.equal(result.last30d.totalTokens, 6 * 170 + 75);
  assert.equal(result.today.totalTokens, 4 * 170 + 75);
  assert.equal(result.last5h.totalTokens, 2 * 170 + 75);
  assert.deepEqual(result.last5h.byModel['gemini-4-neon-xhigh'], {
    uncachedInputTokens: 200, cachedInputTokens: 120, outputTokens: 20,
    totalTokens: 340, estimatedCostUsd: 830 / 1e6,
  });
});

test('AGY reuses unchanged files, re-evaluates windows and pricing, and evicts removed files', async (t) => {
  const brainDir = fixture(t);
  const opts = { brainDir, now, readQuota: async () => agyQuota };
  const file = writeLog(transcript(brainDir), [agyRow(now - 5 * hour)]);
  writeLog(transcript(brainDir, 'b'), [agyRow(now)]);
  const open = t.mock.method(fs.promises, 'open');
  assert.equal((await collectAgyUsage(opts)).last5h.totalTokens, 340);
  const pricing = { gemini: { inputPer1M: 1, cacheReadPer1M: 0, outputPer1M: 0 } };
  const next = await collectAgyUsage({ ...opts, now: now + 1, pricing });
  assert.equal(next.last5h.totalTokens, 170);
  assert.equal(next.last5h.estimatedCostUsd, 0.0001);
  assert.equal(open.mock.callCount(), 2);
  writeLog(file, [agyRow(now, 110)], now + 1000);
  assert.equal((await collectAgyUsage(opts)).today.totalTokens, 350);
  assert.equal(open.mock.callCount(), 3);
  fs.unlinkSync(file);
  assert.equal((await collectAgyUsage(opts)).today.totalTokens, 170);
  writeLog(file, [agyRow(now, 120)], now + 1000);
  assert.equal((await collectAgyUsage(opts)).today.totalTokens, 360);
  assert.equal(open.mock.callCount(), 4);
});

test('Codex handshake waits for initialize and handles split frames, notifications and reversed windows', async (t) => {
  const sessionsDir = fixture(t);
  const binaryPath = binary(sessionsDir, 'fake codex', `
    if (process.argv.slice(2).join(' ') !== 'app-server') process.exit(1);
    let initialized = false;
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      for (const line of chunk.trim().split('\\n')) {
        const msg = JSON.parse(line);
        if (msg.jsonrpc !== '2.0') process.exit(2);
        if (msg.id === 1 && msg.method === 'initialize' &&
            msg.params.clientInfo.name === 'voidfeed' && msg.params.clientInfo.version === '0.2.0') {
          console.log('{"id":2,"result":{}}');
          setTimeout(() => {
            initialized = true;
            console.log('{"id":1,"result":{}}');
          }, 10);
        } else if (initialized && msg.id === 2 && msg.method === 'account/rateLimits/read' &&
                   Object.keys(msg.params).length === 0) {
          console.log('{"method":"notify"}');
          const frame = JSON.stringify({id: 2, result: {rateLimits: ${JSON.stringify(codexQuota)}}});
          process.stdout.write(frame.slice(0, 9));
          setTimeout(() => console.log(frame.slice(9)), 10);
        } else process.exit(3);
      }
    });
  `);
  const result = await collectCodexUsage({ sessionsDir, now, binaryPath });
  assert.equal(result.plan, 'pro');
  assert.equal(result.quotaSource, 'live');
  assert.deepEqual(result.weekly, {
    usedPercent: 3, remainingPercent: 97, windowMinutes: 10080, resetsAt: iso(1799022609000),
  });
  assert.deepEqual(result.fiveHour, {
    usedPercent: 17, remainingPercent: 83, windowMinutes: 300, resetsAt: iso(1798458076000),
  });
  const weeklyOnly = parseCodexQuota({ ...codexQuota, secondary: null });
  assert.equal(weeklyOnly?.fiveHour, undefined);
  assert.equal(weeklyOnly?.weekly?.usedPercent, 3);
  assert.equal(parseCodexQuota({ primary: { usedPercent: 0, windowDurationMins: 360 } })?.fiveHour?.usedPercent, 0);
});

test('Codex timeout, missing binary and RPC error use the latest valid session quota by timestamp', async (t) => {
  const root = fixture(t);
  const sessionsDir = path.join(root, 'sessions');
  const latest = {
    plan_type: 'plus',
    primary: { used_percent: 35, window_minutes: 300, resets_at: 1798458076 },
    secondary: { used_percent: 8, window_minutes: 10080, resets_at: 1799022609 },
  };
  writeLog(path.join(sessionsDir, 'nested/a.jsonl'), [
    event(now - hour, undefined, {}, latest), event(now, undefined, {}, { primary: null }),
  ], now - hour);
  writeLog(path.join(sessionsDir, 'z.jsonl'), [event(now - 2 * hour, undefined, {}, codexQuota)]);
  writeLog(path.join(root, 'archived_sessions/archived.jsonl'), [event(now, undefined, {}, codexQuota)]);
  const open = t.mock.method(fs.promises, 'open');
  for (const binaryPath of [
    binary(root, 'slow', 'setInterval(() => {}, 1000);'),
    path.join(root, 'missing'),
    binary(root, 'error', 'console.log(JSON.stringify({id: 1, error: {message: "private"}}));'),
  ]) {
    const result = await collectCodexUsage({
      sessionsDir, now, binaryPath, timeoutMs: binaryPath.endsWith('slow') ? 50 : 2000,
    });
    assert.equal(result.quotaSource, 'cache');
    assert.equal(result.ok, true);
    assert.equal(result.plan, 'plus');
    assert.equal(result.fiveHour?.remainingPercent, 65);
    assert.equal(result.fiveHour?.resetsAt, iso(1798458076000));
    assert.equal(result.weekly?.usedPercent, 8);
    assert.equal(result.weekly?.resetsAt, iso(1799022609000));
  }
  assert.equal(open.mock.callCount(), 3);
  const live = await collectCodexUsage({ sessionsDir, now, readQuota: async () => codexQuota });
  assert.equal(live.quotaSource, 'live');
  assert.equal(live.plan, 'pro');
});

test('Codex deltas span midnight, ignore repeats and preserve per-file and per-model accounting', async (t) => {
  const root = fixture(t);
  const sessionsDir = path.join(root, 'sessions');
  const opts = { sessionsDir, now, readQuota: async () => codexQuota };
  const file = writeLog(path.join(sessionsDir, '2026/12/a.jsonl'), [
    turn('gpt-6'), event(now - month - 1, usage(100, 30, 15)),
    event(now - 24 * hour, usage(150, 50, 20)),
    event(now - 24 * hour, usage(150, 50, 20), { last_token_usage: usage(50, 20, 5) }),
    'not json', turn('gpt-5-mini'), event(now - 6 * hour, usage(250, 120, 25)),
    event(now - 6 * hour, usage(250, 120, 25)), event(now, usage(300, 170, 32)),
  ]);
  writeLog(path.join(root, 'archived_sessions/nested/a.jsonl'), [turn('gpt-6'), event(now, usage(50, 20, 5))]);
  writeLog(path.join(sessionsDir, 'old.jsonl'), [event(now, usage(12, 0, 2))], now - month - 1000);
  writeLog(path.join(sessionsDir, 'skip.txt'), [event(now, usage(12, 0, 2))]);
  const open = t.mock.method(fs.promises, 'open');
  const result = await collectCodexUsage(opts);
  assert.equal(result.last30d.totalTokens, 55 + 105 + 57 + 55);
  assert.equal(result.today.totalTokens, 105 + 57 + 55);
  assert.equal(result.last5h.totalTokens, 57 + 55);
  const mini = result.today.byModel['gpt-5-mini'];
  assert.equal(mini.uncachedInputTokens, 30);
  assert.equal(mini.cachedInputTokens, 120);
  assert.equal(mini.outputTokens, 12);
  assert.equal(result.last30d.byModel['gpt-6'].totalTokens, 110);
  assert.equal((await collectCodexUsage(opts)).today.totalTokens, result.today.totalTokens);
  assert.equal(open.mock.callCount(), 2);
  fs.appendFileSync(file, '\n' + JSON.stringify(event(now, usage(310, 174, 35))));
  fs.utimesSync(file, now / 1000, now / 1000);
  assert.equal((await collectCodexUsage(opts)).today.totalTokens, result.today.totalTokens + 13);
  assert.equal(open.mock.callCount(), 3);
});

test('Codex bounds cached deltas and uses last usage or the new total on counter resets', async (t) => {
  const sessionsDir = fixture(t);
  writeLog(path.join(sessionsDir, 'reset.jsonl'), [
    turn('codex'), event(now, usage(1000, 20, 100)),
    turn('o3'), event(now, usage(80, 60, 20), { last_token_usage: usage(30, 10, 5) }),
    event(now, usage(80, 60, 20)), event(now, usage(90, 85, 25)),
    turn('gpt-6'), event(now, usage(10, 2, 3)),
  ]);
  writeLog(path.join(sessionsDir, 'reason.jsonl'), [
    turn('separate'), event(now, usage(10, 2, 3), { last_usage_includes_reasoning: false }),
  ]);
  const { today } = await collectCodexUsage({ sessionsDir, now, readQuota: async () => codexQuota });
  assert.equal(today.byModel.codex.totalTokens, 1100);
  assert.equal(today.byModel.o3.totalTokens, 50);
  assert.equal(today.byModel.o3.cachedInputTokens, 20);
  assert.equal(today.byModel.o3.uncachedInputTokens, 20);
  assert.equal(today.byModel['gpt-6'].totalTokens, 13);
  assert.equal(today.byModel.separate.totalTokens, 15);
});

test('Codex ignores malformed counters without losing the previous cumulative snapshot', async (t) => {
  const sessionsDir = fixture(t);
  writeLog(path.join(sessionsDir, 'partial.jsonl'), [
    turn('gpt-6'), event(now, usage(100, 40, 12)),
    event(now, usage(0, 0, 0), { total_token_usage: {} }),
    event(now, usage(-1, 0, 0)), event(now, usage(120, 45, 15)),
  ]);
  const result = await collectCodexUsage({ sessionsDir, now, readQuota: async () => codexQuota });
  assert.equal(result.today.totalTokens, 135);
  assert.equal(result.today.cachedInputTokens, 45);
});

test('an unreadable transcript leaves other sessions and live quotas available', async (t) => {
  const brainDir = fixture(t);
  writeLog(transcript(brainDir), [agyRow(now)]);
  writeLog(path.join(brainDir, 'broken/.system_generated'), []);
  const result = await collectAgyUsage({ brainDir, now, readQuota: async () => agyQuota });
  assert.equal(result.ok, false);
  assert.equal(result.quotaSource, 'live');
  assert.equal(result.today.totalTokens, 170);
  assert.ok(!result.error?.includes(brainDir));
});

test('pricing uses all default model families and individual rates per million tokens', () => {
  const cases: [string[], number, number, number][] = [
    [['gemini-4-neon-xhigh', 'gemini-4-carbon', 'gemini-3-pro', 'gemini-2.5-pro',
      'gpt-6', 'gpt-5.4', 'codex-large'], 2.5, 0.25, 15],
    [['gemini-4-helium', 'gemini-4-hydrogen-tiered-high', 'gemini-2.5-flash', 'gemini-flash'], 0.3, 0.03, 2.5],
    [['claude-opus-5-5-high'], 15, 1.5, 75],
    [['claude-sonnet-4'], 3, 0.3, 15],
    [['claude-haiku'], 0.8, 0.08, 4],
    [['codex-auto-review-x', 'gpt-6-mini', 'o4-mini', 'o3-mini'], 1.1, 0.275, 4.4],
    [['o3-pro'], 2, 0.5, 8],
    [['unknown', 'gemini-unknown'], 2, 0.2, 10],
  ];
  for (const [models, input, cached, output] of cases) {
    for (const model of models) {
      assert.equal(estimateCostUsd(model, { uncachedInput: 1e6, cachedInput: 0, output: 0 }), input, model);
      assert.equal(estimateCostUsd(model, { uncachedInput: 0, cachedInput: 1e6, output: 0 }), cached, model);
      assert.equal(estimateCostUsd(model, { uncachedInput: 0, cachedInput: 0, output: 1e6 }), output, model);
    }
  }
});

test('pricing overrides prefer an exact model, then the longest matching prefix', () => {
  const tokens = { uncachedInput: 500000, cachedInput: 200000, output: 100000 };
  const price = { inputPer1M: 3, cacheReadPer1M: 1, outputPer1M: 5 };
  const overrides = {
    'gpt-6-mini*': { ...price, outputPer1M: 10 },
    'gpt-6-mini': { ...price, outputPer1M: 0 },
    'gpt-': price,
  };
  assert.equal(estimateCostUsd('gpt-6-mini', tokens, overrides), 1.7);
  assert.equal(estimateCostUsd('gpt-6-mini-high', tokens, overrides), 2.7);
  assert.equal(estimateCostUsd('gpt-6', tokens, overrides), 2.2);
});

test('UsageService runs providers concurrently, coalesces refreshes and combines per-model USD totals', async (t) => {
  const root = fixture(t);
  const sessionsDir = path.join(root, 'sessions');
  writeLog(transcript(root), [agyRow(now, 10, 'shared'), agyRow(now - 48 * hour, 20, 'shared')]);
  writeLog(path.join(sessionsDir, 'one.jsonl'), [
    turn('shared'), event(now - 24 * hour, usage(100, 10, 10)), event(now, usage(200, 40, 30)),
  ]);
  let release!: (value: unknown) => void;
  const pending = new Promise((resolve) => { release = resolve; });
  const calls: string[] = [];
  const service = new UsageService({
    now: () => now,
    agy: { brainDir: root, readQuota: async () => { calls.push('agy'); return pending; } },
    codex: { sessionsDir, readQuota: async () => { calls.push('codex'); return codexQuota; } },
    pricing: { shared: { inputPer1M: 1e6, cacheReadPer1M: 2e6, outputPer1M: 3e6 } },
  });
  assert.equal(service.getSnapshot().providers.length, 0);
  const update = t.mock.fn();
  service.on('update', update);
  const first = service.refresh();
  assert.equal(first, service.refresh());
  assert.deepEqual(calls, ['agy', 'codex']);
  release(agyQuota);
  const snapshot = await first;
  assert.equal(snapshot, service.getSnapshot());
  assert.equal(snapshot.updatedAt, iso(now));
  assert.deepEqual(snapshot.providers.map((p) => p.id), ['agy', 'codex']);
  assert.equal(update.mock.callCount(), 1);
  assert.equal(update.mock.calls[0].arguments[0], snapshot);
  assert.equal(snapshot.totals.today.totalTokens, 200);
  assert.equal(snapshot.totals.today.estimatedCostUsd, 350);
  assert.equal(snapshot.totals.last30d.totalTokens, 400);
  assert.equal(snapshot.totals.last30d.byModel.shared.estimatedCostUsd, 660);
  await service.refresh();
  assert.equal(update.mock.callCount(), 2);
});

test('quota failure retains local counts, protects private errors and leaves the other provider live', async (t) => {
  const root = fixture(t);
  writeLog(transcript(root), [agyRow(now, 10, '__proto__')]);
  const service = new UsageService({
    now: () => now,
    agy: { brainDir: root, readQuota: async () => { throw new Error('private details'); } },
    codex: { sessionsDir: root, readQuota: async () => codexQuota },
  });
  const result = await service.refresh();
  assert.equal(result.providers[0].quotaSource, 'none');
  assert.equal(result.providers[0].ok, false);
  assert.equal(result.providers[1].ok, true);
  assert.equal(result.totals.today.byModel['__proto__'].totalTokens, 80);
  assert.ok(!JSON.stringify(result).includes('private details'));
});

test('scheduler starts once, stops, and skips disabled providers', async (t) => {
  const root = fixture(t);
  const readQuota = t.mock.fn(async () => agyQuota);
  const service = new UsageService({
    intervalMinutes: 0.0005,
    agy: { enabled: false, readQuota },
    codex: { sessionsDir: root, readQuota: async () => codexQuota },
  });
  t.after(() => service.stopScheduler());
  const first = new Promise<void>((resolve) => service.once('update', () => {
    service.stopScheduler();
    resolve();
  }));
  const update = t.mock.fn();
  service.on('update', update);
  service.startScheduler();
  service.startScheduler();
  const timeout = setTimeout(() => assert.fail('scheduler did not refresh'), 2000);
  t.after(() => clearTimeout(timeout));
  await first;
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(readQuota.mock.callCount(), 0);
  assert.equal(update.mock.callCount(), 1);
  assert.deepEqual(service.getSnapshot().providers.map((p) => p.id), ['codex']);
});
