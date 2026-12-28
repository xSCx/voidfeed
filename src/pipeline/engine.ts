import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { getSourceAdapter } from '../sources/index.js';
import type { FeedSnapshot, SignalItem, SourceStatus, VoidfeedConfig } from '../types.js';
import { dedupeAndRank } from './dedupe.js';
import { enrichSignalsWithLlm } from './enrich.js';
import { resolveImagesForSignals } from './media.js';

export class FeedEngine extends EventEmitter {
  private snapshot: FeedSnapshot;
  private timer: NodeJS.Timeout | undefined;
  private refreshing = false;

  constructor(private readonly config: VoidfeedConfig) {
    super();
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

  isRefreshing(): boolean {
    return this.refreshing;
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

  async refresh(reason = 'manual'): Promise<FeedSnapshot> {
    if (this.refreshing) return this.snapshot;
    this.refreshing = true;

    try {
      const enabledSources = this.config.sources.filter((s) => s.enabled !== false);
      const statuses: SourceStatus[] = [];
      const freshlyFetched: SignalItem[] = [];

      await Promise.all(
        enabledSources.map(async (src) => {
          const started = Date.now();
          try {
            const adapter = getSourceAdapter(src.type);
            const items = await adapter.fetch(src);
            freshlyFetched.push(...items);
            statuses.push({
              id: src.id,
              label: src.label,
              type: src.type,
              ok: true,
              count: items.length,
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
      const combined = [...freshlyFetched, ...this.snapshot.items];
      let ranked = dedupeAndRank(combined, {
        maxItems: this.config.refresh.maxItems,
        retentionHours: this.config.refresh.retentionHours,
      });

      const [enriched, mediaResolved] = await Promise.all([
        enrichSignalsWithLlm(ranked, this.config.llm),
        this.config.display.showImages
          ? resolveImagesForSignals(ranked, 48)
          : Promise.resolve({ items: ranked, resolvedCount: 0 }),
      ]);

      const imageById = new Map<string, string>();
      for (const it of mediaResolved.items) {
        if (it.imageUrl) imageById.set(it.id, it.imageUrl);
      }
      ranked = dedupeAndRank(
        enriched.items.map((it) => ({
          ...it,
          imageUrl: it.imageUrl ?? imageById.get(it.id),
        })),
        {
          maxItems: this.config.refresh.maxItems,
          retentionHours: this.config.refresh.retentionHours,
        }
      );

      if (enriched.enrichedCount > 0) {
        console.log(`[voidfeed] LLM summarized ${enriched.enrichedCount} signals (${this.config.llm.model})`);
      } else if (this.config.llm.enabled && enriched.skippedReason && enriched.skippedReason !== 'already enriched') {
        console.warn(`[voidfeed] LLM enrich skipped: ${enriched.skippedReason}`);
      }
      if (mediaResolved.resolvedCount > 0) {
        console.log(`[voidfeed] Resolved ${mediaResolved.resolvedCount} post images`);
      }

      const nextSnapshot: FeedSnapshot = {
        version: this.snapshot.version + 1,
        updatedAt: new Date().toISOString(),
        items: ranked,
        sources: statuses,
      };

      this.snapshot = nextSnapshot;
      this.saveCache(nextSnapshot);
      this.emit('update', nextSnapshot, reason);
      return nextSnapshot;
    } finally {
      this.refreshing = false;
    }
  }

  startScheduler(): void {
    if (this.timer) return;
    const ms = Math.max(1, this.config.refresh.intervalMinutes) * 60_000;
    this.timer = setInterval(() => {
      void this.refresh('scheduled');
    }, ms);
    this.timer.unref?.();
  }

  stopScheduler(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
