import { dedupeAndRank } from '../pipeline/dedupe.js';
import type { FeedEngine } from '../pipeline/engine.js';
import { screenPersonalPosts } from '../pipeline/enrich.js';
import type { SignalItem, VoidfeedConfig } from '../types.js';
import { extensionSource } from './extension.js';
import { curateTweetsToSignals } from './graphql.js';
import type { RawXTweet } from './types.js';

// Batch scrolling bursts and keep unscreened text only in a bounded memory queue.
export class ExtensionInbox {
  private readonly pending = new Map<string, SignalItem>();
  private readonly seen = new Set<string>();
  private timer?: NodeJS.Timeout;
  private active = 0;
  private revision = 0;
  private failed = false;
  private received = 0;
  private screened = 0;
  private accepted = 0;
  private updatedAt?: string;

  constructor(private readonly config: VoidfeedConfig, private readonly engine: FeedEngine,
    private readonly notify: () => void) {}

  status() {
    return {
      received: this.received, screened: this.screened, accepted: this.accepted,
      pending: this.pending.size + this.active, updatedAt: this.updatedAt, failed: this.failed,
    };
  }

  cancel() {
    this.revision++;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
    this.notify();
  }

  receive(posts: RawXTweet[]) {
    const src = extensionSource(this.config);
    if (!src) throw new Error('X extension disabled');
    this.received += posts.length;
    this.updatedAt = new Date().toISOString();
    const items = curateTweetsToSignals(posts, {
      ...src, sourceId: src.id, sourceLabel: src.label,
    });
    for (const item of items) {
      if (this.seen.has(item.id) || this.engine.isDismissed(item.id) ||
          this.engine.getSnapshot().items.some(old => old.url === item.url)) continue;
      if (Date.parse(item.publishedAt) < Date.now() - this.config.refresh.retentionHours * 3_600_000) continue;
      if (this.pending.size >= 48) break;
      this.pending.set(item.id, { ...item, fromExtension: true });
    }
    this.schedule();
    this.notify();
  }

  private schedule() {
    if (this.timer || this.active || !this.pending.size) return;
    this.timer = setTimeout(() => void this.flush(), this.config.llm.enabled ? 5000 : 0);
    this.timer.unref();
  }

  async flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.active || !this.pending.size) return;
    const revision = this.revision;
    const maxItems = Math.max(1, Math.min(16, this.config.llm.maxPerRefresh));
    const candidates = [...this.pending.values()].slice(0, maxItems);
    const batch = dedupeAndRank(candidates, { ...this.config.refresh, maxItems });
    for (const it of candidates) {
      this.pending.delete(it.id);
      this.seen.add(it.id);
    }
    while (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value!);
    this.active = batch.length;
    try {
      const kept = this.config.llm.enabled ? await screenPersonalPosts(batch, this.config.llm) : batch;
      if (revision !== this.revision) return;
      if (this.config.llm.enabled) this.screened += batch.length;
      this.accepted += this.engine.mergeExtension(kept);
      this.failed = false;
    } catch {
      for (const it of candidates) this.seen.delete(it.id);
      this.failed = true;
    } finally {
      this.active = 0;
      this.notify();
      this.schedule();
    }
  }
}
