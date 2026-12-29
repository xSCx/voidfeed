import { collectClaudeUsage, type ClaudeOptions } from './claude.js';
import { EventEmitter } from 'node:events';
import { collectAgyUsage, type AgyOptions } from './agy.js';
import { collectCodexUsage, type CodexOptions } from './codex.js';
import { combine, summarize } from './common.js';
import type { PricingOverrides } from './pricing.js';
import type { ProviderUsageSnapshot, UsageSnapshot } from './types.js';

export interface UsageServiceOptions {
  agy?: Omit<AgyOptions, 'now'>;
  codex?: Omit<CodexOptions, 'now'>;
  claude?: Omit<ClaudeOptions, 'now'>;
  pricing?: PricingOverrides;
  intervalMinutes?: number;
  now?: () => number;
}

function snapshot(now: number, providers: ProviderUsageSnapshot[]): UsageSnapshot {
  return {
    updatedAt: new Date(now).toISOString(),
    providers,
    totals: {
      today: combine(providers.map((provider) => provider.today)),
      last30d: combine(providers.map((provider) => provider.last30d)),
    },
  };
}

export class UsageService extends EventEmitter {
  private snapshot = snapshot(0, []);
  private pending?: Promise<UsageSnapshot>;
  private timer?: NodeJS.Timeout;
  private running = false;
  private paused = false;

  constructor(private readonly options: UsageServiceOptions = {}) {
    super();
  }

  getSnapshot(): UsageSnapshot {
    return this.snapshot;
  }

  isPaused(): boolean {
    return this.paused;
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.scheduleNext();
  }

  refresh(): Promise<UsageSnapshot> {
    if (this.paused) return Promise.resolve(this.snapshot);
    this.pending ??= this.refreshOnce().finally(() => {
      this.pending = undefined;
      this.scheduleNext();
    });
    return this.pending;
  }

  private async refreshOnce(): Promise<UsageSnapshot> {
    const { agy, codex, pricing } = this.options;
    const now = this.options.now?.() ?? Date.now();
    const enabled = (['agy', 'codex', 'claude'] as const).filter((id) =>
      id === 'claude' ? this.options.claude?.enabled : this.options[id]?.enabled !== false);
    const providers = await Promise.all(enabled.map(async (id): Promise<ProviderUsageSnapshot> => {
      try {
        if (id === 'claude') return await collectClaudeUsage({ pricing, ...this.options.claude, now });
        return id === 'agy'
          ? await collectAgyUsage({ pricing, ...agy, now })
          : await collectCodexUsage({ pricing, ...codex, now });
      } catch {
        return {
          id, name: { agy: 'AGY', codex: 'Codex', claude: 'Claude Code' }[id],
          ok: false, error: 'Usage unavailable', quotaSource: 'none',
          updatedAt: new Date(now).toISOString(),
          ...summarize([], now),
        };
      }
    }));
    this.snapshot = snapshot(now, providers);
    this.emit('update', this.snapshot);
    return this.snapshot;
  }

  // On unlock use the remaining interval, or catch up once if overdue.
  private scheduleNext(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.running || this.paused || this.pending) return;
    const minutes = this.options.intervalMinutes ?? 30;
    const interval = (Number.isFinite(minutes) && minutes > 0 ? minutes : 30) * 60_000;
    const now = this.options.now?.() ?? Date.now();
    const last = Date.parse(this.snapshot.updatedAt);
    const wait = last === 0 ? 0 : Math.min(interval, Math.max(0, last + interval - now));
    this.timer = setTimeout(() => void this.refresh(), wait);
    this.timer.unref();
  }

  startScheduler(): void {
    if (this.running) return;
    this.running = true;
    this.scheduleNext();
  }

  stopScheduler(): void {
    this.running = false;
    this.scheduleNext();
  }
}
