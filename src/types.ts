export type SourceKind =
  | 'ainews-twitter'
  | 'hackernews'
  | 'huggingface'
  | 'github'
  | 'rss'
  | 'json';

export type DisplayMode = 'board' | 'stream' | 'spotlight';
export type DisplayTheme = 'editorial' | 'terminal';
export type DisplayLang = 'original' | 'zh' | 'bilingual';
export type DisplayAlign = 'center' | 'left' | 'right';

export interface SignalItem {
  id: string;
  sourceId: string;
  sourceLabel: string;
  title: string;
  summary?: string;
  titleZh?: string;
  summaryZh?: string;
  author?: string;
  url: string;
  discussionUrl?: string;
  imageUrl?: string;
  publishedAt: string;
  fetchedAt: string;
  score: number;
  hot?: boolean;
  tags: string[];
  alsoOn?: string[];
}

export interface JsonFieldMapping {
  itemsPath?: string;
  title: string;
  summary?: string;
  url: string;
  author?: string;
  publishedAt?: string;
  score?: string;
}

export interface SourceConfig {
  id: string;
  type: SourceKind;
  label: string;
  enabled?: boolean;
  weight?: number;
  limit?: number;
  url?: string;
  keywords?: string[];
  minPoints?: number;
  days?: number;
  headers?: Record<string, string>;
  jsonMap?: JsonFieldMapping;
}

export interface SafeMarginConfig {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface DisplayConfig {
  mode: DisplayMode;
  theme: DisplayTheme;
  lang: DisplayLang;
  speed: number;
  pageSize: number;
  rotateSeconds: number;
  alignment: DisplayAlign;
  showStatusBar: boolean;
  showImages: boolean;
  spotlightSeconds: number;
  safeMargin: SafeMarginConfig;
}

export interface LlmConfig {
  enabled: boolean;
  baseUrl: string;
  apiKeyEnv: string;
  model: string;
  maxPerRefresh: number;
  filterNoise: boolean;
}

export interface VoidfeedConfig {
  server: {
    host: string;
    port: number;
  };
  refresh: {
    intervalMinutes: number;
    maxItems: number;
    retentionHours: number;
    cacheFile: string;
  };
  display: DisplayConfig;
  llm: LlmConfig;
  sources: SourceConfig[];
}

export interface SourceStatus {
  id: string;
  label: string;
  type: SourceKind;
  ok: boolean;
  count: number;
  durationMs: number;
  error?: string;
  updatedAt: string;
}

export interface FeedSnapshot {
  version: number;
  updatedAt: string;
  items: SignalItem[];
  sources: SourceStatus[];
}

export interface SourceAdapter {
  readonly kind: SourceKind;
  fetch(config: SourceConfig): Promise<SignalItem[]>;
}
