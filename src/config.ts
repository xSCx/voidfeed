import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import type { SourceConfig, VoidfeedConfig } from './types.js';
import { PUBLISHERS } from './sources/publishers.js';

export const DEFAULT_SOURCES: SourceConfig[] = [
  {
    id: 'x-home',
    type: 'x-timeline',
    label: 'X · FEED',
    enabled: true,
    weight: 1.3,
    limit: 16,
    tab: 'following',
    minLikes: 5,
    includeReplies: false,
    includeRetweets: true,
  },
  ...PUBLISHERS,
  {
    id: 'ainews-x',
    maxAgeHours: 72,
    type: 'ainews-twitter',
    label: 'X · AINEWS',
    enabled: true,
    weight: 1.25,
    limit: 100,
    url: 'https://www.latent.space/feed',
  },
  {
    id: 'hn-ai',
    type: 'hackernews',
    label: 'HN',
    enabled: true,
    weight: 1.15,
    limit: 12,
    minPoints: 70,
    keywords: [
      'ai',
      'llm',
      'agent',
      'claude',
      'openai',
      'anthropic',
      'gemini',
      'deepseek',
      'qwen',
      'gpt',
      'grok',
      'mcp',
      'diffusion',
      'transformer',
      'reasoning',
      'benchmark',
      'inference',
      'vllm',
      'mlx',
      'codex',
      'cursor',
      'open-weight',
    ],
  },
  {
    id: 'hf-papers',
    type: 'huggingface',
    label: 'HF PAPER',
    enabled: true,
    weight: 1.0,
    limit: 8,
    minPoints: 10,
  },
  {
    id: 'tldr-ai',
    maxAgeHours: 72,
    type: 'rss',
    label: 'TLDR AI',
    enabled: true,
    weight: 0.95,
    limit: 6,
    url: 'https://tldr.tech/api/rss/ai',
  },
  {
    id: 'simon-willison',
    type: 'rss',
    label: 'SIMON',
    enabled: true,
    weight: 1.05,
    limit: 6,
    url: 'https://simonwillison.net/atom/everything/',
    keywords: [
      'ai',
      'llm',
      'claude',
      'openai',
      'gpt',
      'gemini',
      'agent',
      'model',
      'prompt',
      'datasette',
      'coding',
      'anthropic',
      'qwen',
      'deepseek',
    ],
  },
  {
    id: 'github-ai',
    type: 'github',
    label: 'GITHUB',
    enabled: true,
    weight: 0.95,
    limit: 6,
    minPoints: 50,
    url: 'https://github.com/trending?since=daily',
  },
];

export function defaultCachePath(): string {
  return path.join(os.homedir(), '.voidfeed', 'cache.json');
}

export function getDefaultConfig(): VoidfeedConfig {
  return {
    server: {
      host: '127.0.0.1',
      port: 4173,
    },
    refresh: {
      intervalMinutes: 15,
      maxItems: 100,
      retentionHours: 168,
      cacheFile: defaultCachePath(),
    },
    display: {
      mode: 'board',
      theme: 'editorial',
      lang: 'original',
      speed: 1.0,
      pageSize: 5,
      rotateSeconds: 45,
      alignment: 'center',
      showStatusBar: true,
      showImages: true,
      showUsage: true,
      spotlightSeconds: 14,
      breakingMaxItems: 2,
      breakingMaxAgeHours: 36,
      safeMargin: { top: 32, bottom: 44, left: 40, right: 40 },
    },
    llm: {
      enabled: false,
      baseUrl: 'https://api.openai.com/v1',
      apiKeyEnv: 'VOIDFEED_LLM_API_KEY',
      model: 'gpt-4o-mini',
      maxPerRefresh: 48,
      filterNoise: true,
    },
    ask: 'copy',
    music: {
      enabled: false,
      port: 26538,
      tokenFile: path.join(os.homedir(), 'youtube-music-bridge', '.auth-token'),
    },
    usage: {
      enabled: false,
      intervalMinutes: 30,
      agy: { enabled: false },
      codex: { enabled: false },
      claude: { enabled: false },
    },
    x: {
      mode: 'extension',
      enabled: false,
      profileDir: path.join(os.homedir(), '.voidfeed', 'x-profile'),
      stateFile: path.join(os.homedir(), '.voidfeed', 'x-state.json'),
      tab: 'following',
      minLikes: 5,
      includeReplies: false,
      includeRetweets: true,
      maxScrolls: 3,
    },
    sources: DEFAULT_SOURCES,
  };
}

export function expandEnvPlaceholders(value: string): string {
  return value.replace(/\$\{([A-Z0-9_]+)\}/g, (_, key: string) => process.env[key] ?? '');
}

function expandHome(filePath: string): string {
  if (filePath.startsWith('~/')) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

export function resolveConfigPath(explicitPath?: string): string | undefined {
  if (explicitPath) {
    return path.resolve(expandHome(explicitPath));
  }
  const candidates = [
    path.resolve(process.cwd(), 'voidfeed.yaml'),
    path.resolve(process.cwd(), 'voidfeed.yml'),
    path.join(os.homedir(), '.voidfeed', 'config.yaml'),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

export function loadConfig(explicitPath?: string): { config: VoidfeedConfig; configPath?: string } {
  const defaults = getDefaultConfig();
  const resolvedPath = resolveConfigPath(explicitPath);

  if (explicitPath && resolvedPath && !fs.existsSync(resolvedPath)) throw new Error('Config file not found');
  const rawText = resolvedPath ? fs.readFileSync(resolvedPath, 'utf-8') : '';
  const parsed = (YAML.parse(rawText) ?? {}) as Partial<VoidfeedConfig>;

  const mergedX = {
    ...defaults.x,
    ...(parsed.x ?? {}),
    profileDir: expandHome(parsed.x?.profileDir ?? defaults.x.profileDir ?? path.join(os.homedir(), '.voidfeed', 'x-profile')),
    stateFile: expandHome(parsed.x?.stateFile ?? defaults.x.stateFile ?? path.join(os.homedir(), '.voidfeed', 'x-state.json')),
  };

  const rawSources = Array.isArray(parsed.sources) && parsed.sources.length > 0 ? parsed.sources : defaults.sources;
  const mergedSources = rawSources.map((src) => {
    if (src.type !== 'x-timeline') return src;
    return {
      ...src,
      enabled: src.enabled ?? mergedX.enabled,
      profileDir: src.profileDir ? expandHome(src.profileDir) : mergedX.profileDir,
      stateFile: src.stateFile ? expandHome(src.stateFile) : mergedX.stateFile,
      chromePath: src.chromePath ?? mergedX.chromePath,
      tab: src.tab ?? mergedX.tab,
      listUrl: src.listUrl ?? mergedX.listUrl,
      minLikes: src.minLikes ?? mergedX.minLikes,
      includeReplies: src.includeReplies ?? mergedX.includeReplies,
      includeRetweets: src.includeRetweets ?? mergedX.includeRetweets,
      maxScrolls: src.maxScrolls ?? mergedX.maxScrolls,
      timeoutMs: src.timeoutMs ?? mergedX.timeoutMs,
    };
  });

  const music = { ...defaults.music, ...parsed.music };
  if (typeof music.enabled !== 'boolean') throw new Error('Invalid music.enabled');
  if (!Number.isInteger(music.port) || music.port < 1 || music.port > 65535) throw new Error('Invalid music.port');
  if (typeof music.tokenFile !== 'string' || !music.tokenFile.trim()) throw new Error('Invalid music.tokenFile');
  music.tokenFile = expandHome(music.tokenFile);

  const merged: VoidfeedConfig = {
    music,
    interests: parsed.interests,
    recap: parsed.recap,
    server: {
      ...defaults.server,
      ...(parsed.server ?? {}),
    },
    refresh: {
      ...defaults.refresh,
      ...(parsed.refresh ?? {}),
      cacheFile: expandHome(parsed.refresh?.cacheFile ?? defaults.refresh.cacheFile),
    },
    display: {
      ...defaults.display,
      ...(parsed.display ?? {}),
      safeMargin: {
        ...defaults.display.safeMargin,
        ...(parsed.display?.safeMargin ?? {}),
      },
    },
    llm: {
      ...defaults.llm,
      ...(parsed.llm ?? {}),
    },
    ask: parsed.ask ?? defaults.ask,
    usage: {
      ...defaults.usage,
      ...(parsed.usage ?? {}),
      claude: {
        ...defaults.usage.claude,
        ...parsed.usage?.claude,
        sessionsDir: parsed.usage?.claude?.sessionsDir ? expandHome(parsed.usage.claude.sessionsDir) : undefined,
      },
      agy: {
        ...defaults.usage.agy,
        ...(parsed.usage?.agy ?? {}),
        brainDir: parsed.usage?.agy?.brainDir ? expandHome(parsed.usage.agy.brainDir) : defaults.usage.agy.brainDir,
      },
      codex: {
        ...defaults.usage.codex,
        ...(parsed.usage?.codex ?? {}),
        sessionsDir: parsed.usage?.codex?.sessionsDir
          ? expandHome(parsed.usage.codex.sessionsDir)
          : defaults.usage.codex.sessionsDir,
        archivedSessionsDir: parsed.usage?.codex?.archivedSessionsDir
          ? expandHome(parsed.usage.codex.archivedSessionsDir)
          : defaults.usage.codex.archivedSessionsDir,
      },
    },
    x: mergedX,
    sources: mergedSources,
  };

  if (parsed.xWatch?.enabled === true) {
    if (merged.sources.some(s => s.type === 'x-watch' || s.id === 'x-watch')) throw new Error('Duplicate x-watch source');
    merged.sources.push({
      id: 'x-watch', type: 'x-watch', label: 'X · WATCH', enabled: true,
      onlyWhenActive: parsed.xWatch.onlyWhenActive,
      aiOnlyHandles: parsed.xWatch.aiOnlyHandles, accountsPerRefresh: parsed.xWatch.accountsPerRefresh,
      handles: parsed.xWatch.handles, verbatimHandles: parsed.xWatch.verbatimHandles,
      verbatimCatchUp: parsed.xWatch.verbatimCatchUp,
      dailyReads: parsed.xWatch.dailyReads, totalReads: parsed.xWatch.totalReads,
      firstParty: true, maxAgeHours: 48,
    });
  }
  if (merged.sources.filter(s => s.type === 'x-watch').length > 1) throw new Error('Use one X watch list');
  for (const source of merged.sources) {
    if (source.type === 'x-watch') {
      source.enabled = source.enabled === true;
      source.watchLedger = path.join(path.dirname(merged.refresh.cacheFile), 'x-watch-reads.json');
    }
  }
  if (merged.llm.provider && !['agy', 'codex', 'claude', 'command', 'openai-compatible'].includes(merged.llm.provider)) {
    throw new Error('Unsupported llm.provider');
  }
  if (!['copy', 'inline', 'ghostty-agy'].includes(merged.ask!)) throw new Error('Unsupported ask mode');
  if (merged.llm.provider === 'command') {
    if (!merged.llm.binaryPath || (merged.llm.args !== undefined &&
        (!Array.isArray(merged.llm.args) || merged.llm.args.some(arg => typeof arg !== 'string')))) {
      throw new Error('Set llm.binaryPath and use a list of strings for llm.args');
    }
  }
  if (['codex', 'claude', 'command'].includes(merged.llm.provider ?? '')) {
    merged.llm.model = parsed.llm?.model ?? '';
  }
  if (merged.llm.provider === 'agy') {
    merged.llm.agyPath ??= merged.llm.binaryPath ?? merged.usage.agy.binaryPath;
    if (merged.llm.enabled && !parsed.llm?.model) throw new Error('Set llm.model to an available agy model');
  }

  if (!merged.usage.enabled || ![merged.usage.agy, merged.usage.codex, merged.usage.claude].some(p => p.enabled)) {
    merged.usage.enabled = false;
    if (!music.enabled) merged.display.showUsage = false;
  }

  // Environment overrides for quick scripting
  if (process.env.VOIDFEED_PORT) {
    const port = Number.parseInt(process.env.VOIDFEED_PORT, 10);
    if (Number.isFinite(port) && port > 0) merged.server.port = port;
  }
  if (process.env.VOIDFEED_HOST) {
    merged.server.host = process.env.VOIDFEED_HOST;
  }

  if (!Number.isInteger(merged.server.port) || merged.server.port < 1 || merged.server.port > 65535) {
    throw new Error('Invalid server.port');
  }
  if (merged.display.screen !== undefined && (!Number.isSafeInteger(merged.display.screen) || merged.display.screen < 1)) {
    throw new Error('display.screen must be a positive integer');
  }
  return { config: merged, configPath: resolvedPath };
}
