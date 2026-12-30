import type { PricingOverrides } from './usage/pricing.js';
import type { XConfig } from './x/types.js';

export type SourceKind =
  | 'ainews-twitter'
  | 'hackernews'
  | 'huggingface'
  | 'github'
  | 'rss'
  | 'json'
  | 'x-watch'
  | 'x-timeline';

export type DisplayMode = 'board' | 'stream' | 'spotlight';
export type DisplayTheme = 'editorial' | 'terminal';
export type DisplayLang = 'original' | 'zh' | 'bilingual';
export type DisplayAlign = 'center' | 'left' | 'right';

export type Topic = 'coding' | 'agents' | 'models' | 'openSource' | 'products' | 'research' | 'industry';
export type Preferences = Record<Topic, number>;
export interface Report {
  id: string;
  sourceId: string;
  sourceLabel: string;
  url: string;
  title: string;
  publishedAt: string;
  discussionUrl?: string;
  summary?: string;
  firstParty?: boolean;
}
export interface SignalItem {
  id: string;
  sourceId: string;
  sourceLabel: string;
  title: string;
  summary?: string;
  editorRevision?: number;
  /** Verbatim public X watch post, independent of the short ranking title. */
  postText?: string;
  translationZh?: string;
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
  breaking?: boolean;
  breakingReason?: string;
  breakingChecked?: boolean;
  tags: string[];
  alsoOn?: string[];
  relatedIds?: string[];
  reports?: Report[];
  privateTimeline?: boolean;
  category?: 'news' | 'project' | 'paper' | 'essay';
  value?: number;
  evidenceBasis?: string;
  citedKeys?: string[];
  fromExtension?: boolean;
  firstParty?: boolean;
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
  poolLimit?: number;
  maxAgeHours?: number;
  firstParty?: boolean;
  releaseProduct?: string;
  handles?: string[];
  aiOnlyHandles?: string[];
  verbatimHandles?: string[];
  verbatimCatchUp?: { until: string; dailyLimit: number };
  accountsPerRefresh?: number;
  onlyWhenActive?: boolean;
  dailyReads?: number;
  totalReads?: number;
  watchLedger?: string;
  listing?: 'anthropic' | 'deepseek';
  days?: number;
  headers?: Record<string, string>;
  jsonMap?: JsonFieldMapping;
  // X timeline specific options
  tab?: 'following' | 'for-you';
  listUrl?: string;
  minLikes?: number;
  includeReplies?: boolean;
  includeRetweets?: boolean;
  maxScrolls?: number;
  timeoutMs?: number;
  profileDir?: string;
  stateFile?: string;
  chromePath?: string;
}

export interface SafeMarginConfig {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface DisplayConfig {
  screen?: number;
  mode: DisplayMode;
  theme: DisplayTheme;
  lang: DisplayLang;
  speed: number;
  pageSize: number;
  rotateSeconds: number;
  alignment: DisplayAlign;
  showStatusBar: boolean;
  showImages: boolean;
  showUsage: boolean;
  spotlightSeconds: number;
  breakingMaxItems: number;
  breakingMaxAgeHours: number;
  safeMargin: SafeMarginConfig;
}

export interface LlmConfig {
  provider?: 'agy' | 'codex' | 'claude' | 'command' | 'openai-compatible';
  binaryPath?: string;
  args?: string[];
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  agyPath?: string;
  briefModel?: string;
  briefEffort?: LlmConfig['effort'];
  enabled: boolean;
  baseUrl: string;
  apiKeyEnv: string;
  model: string;
  maxPerRefresh: number;
  filterNoise: boolean;
}

export interface UsageProviderConfig {
  enabled?: boolean;
  binaryPath?: string;
  brainDir?: string;
  sessionsDir?: string;
  archivedSessionsDir?: string;
}

export interface UsageConfig {
  enabled: boolean;
  onlyWhenActive?: boolean;
  intervalMinutes: number;
  agy: UsageProviderConfig;
  codex: UsageProviderConfig;
  claude: UsageProviderConfig;
  pricingOverrides?: PricingOverrides;
}

export interface VoidfeedConfig {
  interests?: Partial<Preferences>;
  recap?: { enabled?: boolean; awayMinutes?: number };
  ask?: 'copy' | 'ghostty-agy' | 'inline';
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
  music: { enabled: boolean; port: number; tokenFile: string };
  usage: UsageConfig;
  x: XConfig;
  xWatch?: Pick<SourceConfig, 'enabled' | 'handles' | 'aiOnlyHandles' | 'verbatimHandles' | 'verbatimCatchUp' | 'accountsPerRefresh' | 'onlyWhenActive' | 'dailyReads' | 'totalReads'>;
  sources: SourceConfig[];
}

export interface SourceStatus {
  id: string;
  label: string;
  type: SourceKind;
  ok: boolean;
  count: number;
  durationMs: number;
  latestPublishedAt?: string;
  error?: string;
  updatedAt: string;
}

export interface HeadlineRanking {
  signature: string;
  ids: string[];
}

export interface FeedSnapshot {
  headlines?: HeadlineRanking;
  version: number;
  updatedAt: string;
  items: SignalItem[];
  sources: SourceStatus[];
}

export interface SourceAdapter {
  readonly kind: SourceKind;
  fetch(config: SourceConfig, context?: { canPoll: () => boolean; wake: boolean }): Promise<SignalItem[]>;
}
