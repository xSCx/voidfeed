#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { FeedEngine } from './pipeline/engine.js';
import { createVoidfeedServer } from './server/http.js';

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
    if (!a.startsWith('-') && command === 'start' && ['start', 'fetch', 'init', 'doctor', 'help'].includes(a)) {
      command = a;
    }
  }

  return { command, configPath, port, host, noInitialFetch };
}

function printHelp(): void {
  console.log(`
voidfeed — Minimalist pitch-black ambient AI & X signal feed for macOS Plash

Usage:
  voidfeed [command] [options]

Commands:
  start                 Start the local server & background refresh scheduler (default)
  fetch                 Run a one-shot fetch across all enabled sources and print summary
  init                  Copy voidfeed.example.yaml to ~/.voidfeed/config.yaml
  doctor                Test every configured source and print diagnostics
  help                  Show this help message

Options:
  -c, --config <path>   Path to YAML configuration file
  -p, --port <number>   Override server port (default: 4173)
      --host <addr>     Override bind host (default: 127.0.0.1)
      --no-initial-fetch  Serve cached items immediately without fetching on boot

Plash URL parameters (override config per wallpaper):
  ?mode=stream|spotlight
  ?theme=editorial|terminal
  ?lang=original|zh|bilingual
  ?align=center|left|right
  ?speed=0.8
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

async function runDoctor(configPath?: string): Promise<void> {
  const { config, configPath: resolved } = loadConfig(configPath);
  console.log(`[voidfeed] Doctor check`);
  console.log(`  Node:   ${process.version}`);
  console.log(`  Config: ${resolved ?? 'built-in defaults'}`);
  console.log(`  Cache:  ${config.refresh.cacheFile}`);
  console.log(`  Proxy:  ${process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || 'direct'}`);
  console.log(`  LLM:    ${config.llm.enabled ? `${config.llm.model} (${process.env[config.llm.apiKeyEnv] ? 'key set' : 'MISSING KEY'})` : 'disabled (zero-key mode)'}`);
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

  const engine = new FeedEngine(config);
  const server = createVoidfeedServer(engine, config);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.server.port, config.server.host, () => resolve());
  });

  const baseUrl = `http://${config.server.host}:${config.server.port}`;
  console.log(`[voidfeed] Listening on ${baseUrl}`);
  console.log(`[voidfeed] Plash URL:   ${baseUrl}/`);
  console.log(`[voidfeed] Archive URL: ${baseUrl}/archive`);
  console.log(`[voidfeed] Config:      ${resolved ?? 'built-in defaults'}`);
  console.log(`[voidfeed] Refresh:     every ${config.refresh.intervalMinutes} min`);

  engine.on('update', (snap, reason) => {
    const okCount = snap.sources.filter((s: { ok: boolean }) => s.ok).length;
    console.log(
      `[voidfeed] Refreshed (${String(reason)}): ${snap.items.length} signals (${okCount}/${snap.sources.length} sources ok)`
    );
  });

  engine.startScheduler();

  if (!cli.noInitialFetch) {
    void engine.refresh('boot');
  }

  const shutdown = () => {
    engine.stopScheduler();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function main(): Promise<void> {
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
