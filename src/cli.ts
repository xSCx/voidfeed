#!/usr/bin/env node
import { isCli } from './pipeline/model.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { FeedEngine } from './pipeline/engine.js';
import { createVoidfeedServer } from './server/http.js';
import type { VoidfeedConfig } from './types.js';
import { UsageService } from './usage/service.js';
import { defaultXSessionManager } from './x/session.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE_CONFIG = path.resolve(__dirname, '../voidfeed.example.yaml');

interface CliArgs {
  command: string;
  configPath?: string;
  port?: number;
  host?: string;
  noInitialFetch: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args = argv.slice(2);
  let command = 'start';
  let configPath: string | undefined;
  let port: number | undefined;
  let host: string | undefined;
  let noInitialFetch = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-h' || a === '--help') {
      command = 'help';
      break;
    }
    if (a === '-c' || a === '--config') {
      configPath = args[++i];
      continue;
    }
    if (a === '-p' || a === '--port') {
      const parsed = Number.parseInt(args[++i] ?? '', 10);
      if (Number.isFinite(parsed) && parsed > 0) port = parsed;
      continue;
    }
    if (a === '--host') {
      host = args[++i];
      continue;
    }
    if (a === '--no-initial-fetch') {
      noInitialFetch = true;
      continue;
    }
    if (!a.startsWith('-') && command === 'start' && ['start', 'fetch', 'init', 'doctor', 'usage', 'x-login', 'help'].includes(a)) {
      command = a;
    }
  }

  return { command, configPath, port, host, noInitialFetch };
}

function buildUsageService(config: VoidfeedConfig): UsageService {
  return new UsageService({
    agy: config.usage.agy,
    codex: config.usage.codex,
    claude: config.usage.claude,
    pricing: config.usage.pricingOverrides,
    intervalMinutes: config.usage.intervalMinutes,
  });
}

function printHelp(): void {
  console.log(`
voidfeed — Minimalist pitch-black ambient AI, X & Usage desk for macOS Plash

Usage:
  voidfeed [command] [options]

Commands:
  start                 Start the local server & background refresh scheduler (default)
  fetch                 Run a one-shot fetch across all enabled sources and print summary
  usage                 Print usage from enabled agents (5h/weekly quotas, tokens & USD)
  x-login               Show the X extension setup page (or sign in with x.mode: isolated)
  init                  Copy voidfeed.example.yaml to ~/.voidfeed/config.yaml
  doctor                Test every configured source, AI Usage, and X login diagnostics
  help                  Show this help message

Options:
  -c, --config <path>   Path to YAML configuration file
  -p, --port <number>   Override server port (default: 4173)
      --host <addr>     Override bind host (default: 127.0.0.1)
      --no-initial-fetch  Serve cached items immediately without fetching on boot

Plash URL parameters (override config per wallpaper):
  ?mode=board|spotlight|stream
  ?theme=editorial|terminal
  ?lang=original|zh|bilingual
  ?usage=1|0
  ?align=center|left|right
  ?safeLeft=196&safeBottom=112
  ?status=0
`);
}

function printSourceReport(statuses: Array<{ label: string; ok: boolean; count: number; durationMs: number; error?: string }>): void {
  for (const s of statuses) {
    const mark = s.ok ? '✓' : '✗';
    const detail = s.ok ? `${String(s.count).padStart(2)} items (${s.durationMs}ms)` : `ERROR: ${s.error}`;
    console.log(`  ${mark} ${s.label.padEnd(12)} ${detail}`);
  }
}

async function runInit(explicitPath?: string): Promise<void> {
  const dest = explicitPath
    ? path.resolve(explicitPath)
    : path.join(os.homedir(), '.voidfeed', 'config.yaml');

  if (fs.existsSync(dest)) {
    console.log(`[voidfeed] Config already exists at ${dest}`);
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(EXAMPLE_CONFIG, dest);
  console.log(`[voidfeed] Created config at ${dest}`);
}

async function runFetch(configPath?: string): Promise<void> {
  const { config, configPath: resolved } = loadConfig(configPath);
  console.log(`[voidfeed] Fetching sources${resolved ? ` (${resolved})` : ' (built-in defaults)'}...`);
  const engine = new FeedEngine(config);
  const snap = await engine.refresh('cli-fetch');
  printSourceReport(snap.sources);
  console.log(`\n[voidfeed] Cached ${snap.items.length} ranked signals -> ${config.refresh.cacheFile}`);
  if (snap.items.length > 0) {
    console.log('\nTop 5 signals:');
    for (const item of snap.items.slice(0, 5)) {
      const also = item.alsoOn && item.alsoOn.length > 0 ? ` +${item.alsoOn.join(',')}` : '';
      console.log(`  [${item.sourceLabel}${also}] ${item.title}`);
    }
  }
}

async function runUsage(configPath?: string): Promise<void> {
  const { config } = loadConfig(configPath);
  if (!config.usage.enabled) return console.log('[voidfeed] Enable usage and select providers in config.yaml first.');
  const service = buildUsageService(config);
  const snap = await service.refresh();
  const fmtTok = (n: number) =>
    n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n);
  console.log(`[voidfeed] AI Usage (${snap.updatedAt})`);
  for (const p of snap.providers) {
    const h5 = p.fiveHour ? `${p.fiveHour.usedPercent}% used (reset ${p.fiveHour.resetsAt ?? 'n/a'})` : 'no 5h cap';
    const wk = p.weekly ? `${p.weekly.usedPercent}% used (reset ${p.weekly.resetsAt ?? 'n/a'})` : 'n/a';
    console.log(`  ${p.ok ? '✓' : '✗'} ${p.name.padEnd(7)} [${p.quotaSource}] 5h: ${h5} | 7d: ${wk}`);
    console.log(`            Today: ${fmtTok(p.today.totalTokens)} tok (~$${p.today.estimatedCostUsd.toFixed(2)}) | 30d: ${fmtTok(p.last30d.totalTokens)} tok (~$${p.last30d.estimatedCostUsd.toFixed(2)})`);
  }
  console.log(`  Total     Today: ${fmtTok(snap.totals.today.totalTokens)} tok (~$${snap.totals.today.estimatedCostUsd.toFixed(2)}) | 30d: ${fmtTok(snap.totals.last30d.totalTokens)} tok (~$${snap.totals.last30d.estimatedCostUsd.toFixed(2)})`);
}

async function runXLogin(configPath?: string): Promise<void> {
  const { config } = loadConfig(configPath);
  if (config.x.mode !== 'isolated') {
    console.log('[voidfeed] Load unpacked extension:', path.resolve(__dirname, '../chrome-extension'));
    console.log('[voidfeed] Connect in Chrome: http://127.0.0.1:4173/archive#x');
    return;
  }
  const xSession = defaultXSessionManager(config.x);
  console.log(`[voidfeed] Launching isolated Chrome window for X login (${xSession.profileDir})...`);
  console.log(`[voidfeed] Sign in to X in the browser window; voidfeed will detect completion automatically.`);
  const status = await xSession.startInteractiveLogin();
  console.log(`[voidfeed] X login complete: ${status.handle ?? 'authenticated'} (loggedIn=${status.loggedIn})`);
}

async function runDoctor(configPath?: string): Promise<void> {
  const { config, configPath: resolved } = loadConfig(configPath);
  const xSession = defaultXSessionManager(config.x);
  const xStatus = xSession.getStatus();
  console.log(`[voidfeed] Doctor check`);
  console.log(`  Node:   ${process.version}`);
  console.log(`  Config: ${resolved ?? 'built-in defaults'}`);
  console.log(`  Cache:  ${config.refresh.cacheFile}`);
  console.log(`  Proxy:  ${process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY ? 'configured' : 'direct'}`);
  const llm = config.llm;
  const detail = isCli(llm) ? llm.provider
    : process.env[llm.apiKeyEnv] ? 'key set' : 'MISSING KEY';
  console.log(`  LLM:    ${llm.enabled ? `${llm.model} (${detail})` : 'disabled (zero-key mode)'}`);
  if (config.x.mode !== 'isolated') {
    console.log('  X: Chrome extension · http://127.0.0.1:4173/archive#x');
  } else console.log(`  X Auth: ${xStatus.loggedIn ? `signed in (${xStatus.handle ?? 'ok'})` : 'not signed in'} | Chrome: ${xStatus.chromeAvailable ? 'found' : 'missing'}`);
  console.log('\nChecking AI Usage telemetry...');
  if (config.usage.enabled) {
    const usageSnap = await buildUsageService(config).refresh();
    for (const p of usageSnap.providers) {
      console.log(`  ${p.ok ? '✓' : '✗'} ${p.name.padEnd(10)} quota=${p.quotaSource} today=$${p.today.estimatedCostUsd.toFixed(2)} 30d=$${p.last30d.estimatedCostUsd.toFixed(2)}${p.error ? ` (${p.error})` : ''}`);
    }
  } else {
    console.log('  (disabled)');
  }
  console.log('\nTesting enabled sources...');
  const engine = new FeedEngine(config);
  const snap = await engine.refresh('doctor');
  printSourceReport(snap.sources);
  const okCount = snap.sources.filter((s) => s.ok).length;
  console.log(`\nSummary: ${okCount}/${snap.sources.length} sources healthy, ${snap.items.length} signals in pool.`);
  if (okCount === 0) process.exitCode = 1;
}

async function runStart(cli: CliArgs): Promise<void> {
  const { config, configPath: resolved } = loadConfig(cli.configPath);
  if (cli.port) config.server.port = cli.port;
  if (cli.host) config.server.host = cli.host;
  if (!['127.0.0.1', 'localhost', '::1'].includes(config.server.host)) {
    throw new Error('Voidfeed requires a loopback host');
  }

  const engine = new FeedEngine(config);
  const usageService = config.usage.enabled ? buildUsageService(config) : undefined;
  const xSession = defaultXSessionManager(config.x);
  const server = createVoidfeedServer(engine, config, { usageService, xSession });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.server.port, config.server.host, () => resolve());
  });

  process.send?.('listening');
  const baseUrl = `http://${config.server.host}:${config.server.port}`;
  console.log(`[voidfeed] Listening on ${baseUrl}`);
  console.log(`[voidfeed] Plash URL:   ${baseUrl}/`);
  console.log(`[voidfeed] Archive URL: ${baseUrl}/archive`);
  console.log(`[voidfeed] Config:      ${resolved ?? 'built-in defaults'}`);
  console.log(`[voidfeed] Refresh:     every ${config.refresh.intervalMinutes} min`);
  if (usageService) {
    console.log(`[voidfeed] AI Usage:    enabled (every ${config.usage.intervalMinutes} min)`);
  }

  if (config.llm.enabled && config.llm.provider === 'agy') {
    console.log(`[voidfeed] Screening via agy: ${config.llm.model}, effort=${config.llm.effort ?? 'low'}`);
  }

  engine.on('update', (snap, reason) => {
    const okCount = snap.sources.filter((s: { ok: boolean }) => s.ok).length;
    console.log(
      `[voidfeed] Refreshed (${String(reason)}): ${snap.items.length} signals (${okCount}/${snap.sources.length} sources ok)`
    );
  });

  await engine.startScheduler();
  usageService?.startScheduler();

  if (!cli.noInitialFetch) {
    void engine.refresh('boot');
  }

  const shutdown = () => {
    engine.stopScheduler();
    usageService?.stopScheduler();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('disconnect', shutdown);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function main(): Promise<void> {
  process.umask(0o077);
  const cli = parseArgs(process.argv);
  if (cli.command === 'help') {
    printHelp();
    return;
  }
  if (cli.command === 'init') {
    await runInit(cli.configPath);
    return;
  }
  if (cli.command === 'fetch') {
    await runFetch(cli.configPath);
    return;
  }
  if (cli.command === 'usage') {
    await runUsage(cli.configPath);
    return;
  }
  if (cli.command === 'x-login') {
    await runXLogin(cli.configPath);
    return;
  }
  if (cli.command === 'doctor') {
    await runDoctor(cli.configPath);
    return;
  }
  await runStart(cli);
}

main().catch((err) => {
  console.error('[voidfeed] Fatal error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
