export interface QuotaWindow {
  usedPercent: number;
  remainingPercent: number;
  windowMinutes: number;
  resetsAt?: string;
}

export interface QuotaGroup {
  name: string;
  fiveHour?: QuotaWindow;
  weekly?: QuotaWindow;
}

export interface TokenCost {
  uncachedInputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface TokenCostSummary extends TokenCost {
  byModel: Record<string, TokenCost>;
}

export interface ProviderUsageSnapshot {
  id: 'agy' | 'codex' | 'claude';
  name: string;
  plan?: string;
  ok: boolean;
  error?: string;
  updatedAt: string;
  quotaSource: 'live' | 'cache' | 'none';
  fiveHour?: QuotaWindow;
  weekly?: QuotaWindow;
  extraGroups?: QuotaGroup[];
  today: TokenCostSummary;
  last5h: TokenCostSummary;
  last30d: TokenCostSummary;
}

export interface UsageSnapshot {
  updatedAt: string;
  providers: ProviderUsageSnapshot[];
  totals: {
    today: TokenCostSummary;
    last30d: TokenCostSummary;
  };
}
