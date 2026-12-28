import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import type { SourceConfig, VoidfeedConfig } from './types.js';

export const DEFAULT_SOURCES: SourceConfig[] = [
  {
    id: 'ainews-x',
    type: 'ainews-twitter',
    label: 'X · AINEWS',
    enabled: true,
    weight: 1.25,
    limit: 16,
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
      maxItems: 48,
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
      spotlightSeconds: 14,
      safeMargin: {
        top: 56,
        bottom: 84,
        left: 64,
        right: 64,
      },
    },
    llm: {
      enabled: false,
      baseUrl: 'https://api.openai.com/v1',
      apiKeyEnv: 'VOIDFEED_LLM_API_KEY',
      model: 'gpt-4o-mini',
      maxPerRefresh: 48,
      filterNoise: true,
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

  if (!resolvedPath || !fs.existsSync(resolvedPath)) {
    return { config: defaults, configPath: undefined };
  }

  const rawText = fs.readFileSync(resolvedPath, 'utf-8');
  const parsed = (YAML.parse(rawText) ?? {}) as Partial<VoidfeedConfig>;

  const merged: VoidfeedConfig = {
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
    sources: Array.isArray(parsed.sources) && parsed.sources.length > 0 ? parsed.sources : defaults.sources,
  };

  // Environment overrides for quick scripting
  if (process.env.VOIDFEED_PORT) {
    const port = Number.parseInt(process.env.VOIDFEED_PORT, 10);
    if (Number.isFinite(port) && port > 0) merged.server.port = port;
  }
  if (process.env.VOIDFEED_HOST) {
    merged.server.host = process.env.VOIDFEED_HOST;
  }

  return { config: merged, configPath: resolvedPath };
}
