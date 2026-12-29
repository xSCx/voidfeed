import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { getSourceAdapter } from '../sources/index.js';
import type { FeedSnapshot, SignalItem, SourceStatus, VoidfeedConfig } from '../types.js';
import { watchMacSession, type SessionObserver, type SessionState } from '../x/session-state.js';
import { extensionSource } from '../x/extension.js';
import { EventGrouper } from './events.js';
import { headlineCandidates, rankHeadlines } from './headline.js';
import { dedupeAndRank } from './dedupe.js';
import { enrichSignalsWithLlm } from './enrich.js';
import { isAcceptableImageUrl, resolveImagesForSignals } from './media.js';

export class FeedEngine extends EventEmitter {
  private snapshot: FeedSnapshot;
  private dismissed: Record<string, number>;
  private readonly dismissedFile: string;
  private timer: NodeJS.Timeout | undefined;
  private refreshing = false;
  private readonly events = new EventGrouper();
  private readonly rejected = new Map<string, number>();

  private readonly gateWatch: boolean;
  private readonly monitorSession: boolean;
  private session: SessionState = 'unknown';
  private stopObserving?: () => void;
  private wakeTimer?: NodeJS.Timeout;
  private wakePending = false;

  constructor(private readonly config: VoidfeedConfig, private readonly observe: SessionObserver = watchMacSession) {
    super();
    this.gateWatch = config.sources.some(src => src.type === 'x-watch' && src.enabled && src.onlyWhenActive);
    this.monitorSession = this.gateWatch || !!(config.usage.enabled && config.usage.onlyWhenActive);
    this.dismissedFile = path.join(path.dirname(this.config.refresh.cacheFile), 'dismissed.json');
    this.dismissed = this.loadDismissed();
    this.snapshot = this.loadCache() ?? {
      version: 1,
      updatedAt: new Date(0).toISOString(),
      items: [],
      sources: [],
    };
  }

  getSnapshot(): FeedSnapshot {
    return this.snapshot;
  }

  getVisibleItems(): SignalItem[] {
    return this.snapshot.items.filter((it) => !this.dismissed[it.id]);
  }

  isDismissed(id: string): boolean {
    return Boolean(this.dismissed[id]);
  }

  getDismissedCount(): number {
    let count = 0;
    for (const it of this.snapshot.items) {
      if (this.dismissed[it.id]) count++;
    }
    return count;
  }

  dismiss(ids: string[]): number {
    const now = Date.now();
    let changed = 0;
    for (const rawId of ids) {
      const id = String(rawId || '').trim();
      if (!id || this.dismissed[id]) continue;
      this.dismissed[id] = now;
      changed++;
    }
    if (changed > 0) {
      this.saveDismissed();
      this.snapshot = { ...this.snapshot, version: this.snapshot.version + 1 };
      this.emit('update', this.snapshot, 'dismiss');
    }
    return changed;
  }

  restore(ids?: string[]): number {
    let changed = 0;
    if (!ids || ids.length === 0) {
      changed = Object.keys(this.dismissed).length;
      this.dismissed = {};
    } else {
      for (const id of ids) {
        if (this.dismissed[id]) {
          delete this.dismissed[id];
          changed++;
        }
      }
    }
    if (changed > 0) {
      this.saveDismissed();
      this.snapshot = { ...this.snapshot, version: this.snapshot.version + 1 };
      this.emit('update', this.snapshot, 'restore');
    }
    return changed;
  }

  sessionState(): SessionState | 'always' {
    return this.monitorSession ? this.session : 'always';
  }

  private onSessionChange(state: SessionState, initial: boolean) {
    if (this.session === state) return;
    this.session = state;
    this.emit('session', state);
    clearTimeout(this.wakeTimer);
    this.wakePending = false;
    if (!this.gateWatch || state !== 'active' || initial) return;
    // Coalesce power, display and unlock notifications before spending credits.
    this.wakeTimer = setTimeout(() => {
      if (this.refreshing) this.wakePending = true;
      else void this.refresh('wake');
    }, 1200);
    this.wakeTimer.unref();
  }

  isRefreshing(): boolean {
    return this.refreshing;
  }

  private loadDismissed(): Record<string, number> {
    try {
      if (!fs.existsSync(this.dismissedFile)) return {};
      const parsed = JSON.parse(fs.readFileSync(this.dismissedFile, 'utf-8')) as Record<string, number>;
      const cutoff = Date.now() - 14 * 86_400_000;
      const pruned: Record<string, number> = {};
      for (const [k, ts] of Object.entries(parsed ?? {})) {
        if (typeof ts === 'number' && ts >= cutoff) {
          pruned[k] = ts;
        }
      }
      return pruned;
    } catch {
      return {};
    }
  }

  private saveDismissed(): void {
    try {
      const dir = path.dirname(this.dismissedFile);
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${this.dismissedFile}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.dismissed, null, 2), 'utf-8');
      fs.renameSync(tmpPath, this.dismissedFile);
    } catch (err) {
      console.error('[voidfeed] failed to persist dismissed state:', err instanceof Error ? err.message : err);
    }
  }

  private loadCache(): FeedSnapshot | undefined {
    try {
      if (!fs.existsSync(this.config.refresh.cacheFile)) return undefined;
      const raw = fs.readFileSync(this.config.refresh.cacheFile, 'utf-8');
      const parsed = JSON.parse(raw) as FeedSnapshot;
      if (Array.isArray(parsed.items)) {
        return parsed;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  private saveCache(snapshot: FeedSnapshot): void {
    try {
      const dir = path.dirname(this.config.refresh.cacheFile);
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${this.config.refresh.cacheFile}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2), 'utf-8');
      fs.renameSync(tmpPath, this.config.refresh.cacheFile);
    } catch (err) {
      console.error('[voidfeed] failed to persist cache:', err instanceof Error ? err.message : err);
    }
  }

  // Extension data arrives independently of scheduled network refreshes.
  // Keep it out of the public enrichment pass and merge it last, including any posts
  // that arrived while public sources were being fetched.
  private withExtension(items: SignalItem[], sources: SourceStatus[], incoming: SignalItem[] = []) {
    const source = extensionSource(this.config);
    if (!source) return { items, sources };
    const cached = this.snapshot.items.filter(it => it.fromExtension && it.sourceId === source.id &&
      (!this.config.llm.enabled || it.summaryZh));
    const personal = dedupeAndRank([...incoming, ...cached], {
      maxItems: source.limit ?? 16, retentionHours: this.config.refresh.retentionHours,
    });
    const ranked = dedupeAndRank([...personal, ...items], { ...this.config.refresh, sources: this.config.sources });
    const previous = this.snapshot.sources.find(s => s.id === source.id);
    const status: SourceStatus = {
      id: source.id, type: source.type, label: source.label, durationMs: 0,
      ok: true, count: ranked.filter(it => it.sourceId === source.id).length,
      updatedAt: incoming.length ? new Date().toISOString() : previous?.updatedAt ?? new Date(0).toISOString(),
    };
    return { items: ranked, sources: [status, ...sources.filter(s => s.id !== source.id)] };
  }

  mergeExtension(incoming: SignalItem[]): number {
    if (!incoming.length) return 0;
    const { items, sources } = this.withExtension(
      this.snapshot.items.filter(it => !it.fromExtension), this.snapshot.sources, incoming
    );
    const accepted = incoming.filter(it => items.some(row => row.id === it.id)).length;
    if (!accepted) return 0;
    this.snapshot = { ...this.snapshot, version: this.snapshot.version + 1, updatedAt: new Date().toISOString(), items, sources };
    this.saveCache(this.snapshot);
    this.emit('update', this.snapshot, 'x-extension');
    return accepted;
  }

  async refresh(reason = 'manual'): Promise<FeedSnapshot> {
    if (this.refreshing) return this.snapshot;
    const wake = reason === 'wake';
    const canPoll = () => !this.gateWatch || this.session === 'active';
    if (wake && (!this.gateWatch || !canPoll())) return this.snapshot;
    this.refreshing = true;

    try {
      const configured = this.config.sources.filter(s => {
        if (s.type === 'x-watch') return s.enabled === true;
        if (s.type === 'x-timeline') return s.enabled !== false &&
          this.config.x.enabled !== false && this.config.x.mode === 'isolated';
        return s.enabled !== false;
      });
      // Never let diagnostics or a refresh from a web page spend X credits.
      const enabledSources = configured.filter(s => s.type === 'x-watch'
        ? canPoll() && (reason === 'scheduled' || reason === 'boot' || wake)
        : !wake);
      const statuses: SourceStatus[] = this.snapshot.sources.filter(previous =>
        configured.some(src => src.id === previous.id) && !enabledSources.some(src => src.id === previous.id));
      const freshlyFetched: SignalItem[] = [];

      await Promise.all(
        enabledSources.map(async (src) => {
          const started = Date.now();
          try {
            const adapter = getSourceAdapter(src.type);
            const items = await adapter.fetch(src, { canPoll, wake });
            const latestPublishedAt = items.map(it => it.publishedAt).sort().at(-1);
            freshlyFetched.push(...items.map(it => src.firstParty ? { ...it, firstParty: true } : it));
            statuses.push({
              id: src.id,
              label: src.label,
              type: src.type,
              ok: true,
              count: items.length,
              latestPublishedAt,
              durationMs: Date.now() - started,
              updatedAt: new Date().toISOString(),
            });
          } catch (err) {
            statuses.push({
              id: src.id,
              label: src.label,
              type: src.type,
              ok: false,
              count: 0,
              durationMs: Date.now() - started,
              error: err instanceof Error ? err.message : String(err),
              updatedAt: new Date().toISOString(),
            });
          }
        })
      );

      // Merge fresh signals with existing cache so transient source failures never blank the desktop
      const ranking = { ...this.config.refresh, sources: this.config.sources };
      const active = new Set(configured.map(s => s.id));
      const cached = this.snapshot.items.filter(it => !it.fromExtension && active.has(it.sourceId));
      for (const [id, until] of this.rejected) if (until <= Date.now()) this.rejected.delete(id);
      const combined = [...freshlyFetched, ...cached].filter(it => !this.rejected.has(it.id));
      // Give duplicate groups room for replacements before enforcing the final cap.
      const shortlist = dedupeAndRank(combined, { ...ranking, maxItems: ranking.maxItems + 12 });
      const grouped = await this.events.merge(shortlist, this.config.llm);
      let ranked = dedupeAndRank(grouped, ranking);

      const watches = new Set(configured.filter(s => s.type === 'x-watch').map(s => s.id));
      const [enriched, mediaResolved] = await Promise.all([
        enrichSignalsWithLlm(ranked, this.config.llm),
        this.config.display.showImages
          ? resolveImagesForSignals(ranked.filter(it => !watches.has(it.sourceId)), 48)
          : Promise.resolve({ items: ranked, resolvedCount: 0 }),
      ]);

      const keptIds = new Set(enriched.items.map(it => it.id));
      for (const it of ranked) {
        if (!keptIds.has(it.id)) this.rejected.set(it.id, Date.now() + 24 * 3600_000);
      }
      const imageById = new Map<string, string>();
      for (const it of mediaResolved.items) {
        if (it.imageUrl) imageById.set(it.id, it.imageUrl);
      }
      ranked = dedupeAndRank(
        enriched.items.map((it) => ({
          ...it,
          imageUrl: isAcceptableImageUrl(it.imageUrl ?? imageById.get(it.id)),
        })),
        ranking
      );

      if (enriched.enrichedCount > 0) {
        console.log(`[voidfeed] LLM summarized ${enriched.enrichedCount} signals (${this.config.llm.model})`);
      } else if (this.config.llm.enabled && enriched.skippedReason && enriched.skippedReason !== 'already enriched') {
        console.warn(`[voidfeed] LLM enrich skipped: ${enriched.skippedReason}`);
      }
      if (mediaResolved.resolvedCount > 0) {
        console.log(`[voidfeed] Resolved ${mediaResolved.resolvedCount} post images`);
      }

      // Publish new stories (especially breaking news) before waiting for
      // editorial comparison. The previous selection remains usable if fresh.
      const previous = this.config.llm.enabled ? this.snapshot.headlines : undefined;
      const nextSnapshot: FeedSnapshot = {
        headlines: previous,
        version: this.snapshot.version + 1,
        updatedAt: new Date().toISOString(),
        ...this.withExtension(ranked, statuses),
      };

      this.snapshot = nextSnapshot;
      this.saveCache(nextSnapshot);
      this.emit('update', nextSnapshot, reason);
      const candidates = headlineCandidates(this.getVisibleItems(), this.config.sources);
      try {
        const headlines = await rankHeadlines(candidates, this.config.llm, previous);
        if (headlines !== previous) {
          // Dismissals and extension imports may have arrived while awaiting the model.
          this.snapshot = { ...this.snapshot, headlines, version: this.snapshot.version + 1 };
          this.saveCache(this.snapshot);
          this.emit('update', this.snapshot, 'headline');
        }
      } catch {
        console.warn('[voidfeed] Headline editor unavailable, retaining eligible picks');
      }
      return this.snapshot;
    } finally {
      this.refreshing = false;
      if (this.wakePending && this.session === 'active') {
        this.wakePending = false;
        void this.refresh('wake');
      }
    }
  }

  async startScheduler(): Promise<void> {
    if (this.timer) return;
    const ms = Math.max(1, this.config.refresh.intervalMinutes) * 60_000;
    this.timer = setInterval(() => {
      void this.refresh('scheduled');
    }, ms);
    this.timer.unref?.();
    if (!this.monitorSession) return;
    await new Promise<void>(resolve => {
      let initial = true;
      const ready = () => { initial = false; resolve(); };
      const timeout = setTimeout(ready, 3000);
      this.stopObserving = this.observe(state => {
        this.onSessionChange(state, initial);
        if (initial) {
          clearTimeout(timeout);
          ready();
        }
      });
    });
  }

  stopScheduler(): void {
    this.stopObserving?.();
    this.stopObserving = undefined;
    clearTimeout(this.wakeTimer);
    this.wakePending = false;
    this.session = 'unknown';
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
