import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { getSourceAdapter } from '../sources/index.js';
import type { FeedSnapshot, SignalItem, SourceStatus, VoidfeedConfig } from '../types.js';
import { watchMacSession, type SessionObserver, type SessionState } from '../x/session-state.js';
import { extensionSource } from '../x/extension.js';
import { History } from './history.js';
import { ReturnWindow, highlights } from './recap.js';
import { isPersonal, storyKeys } from './identity.js';
import { EventGrouper } from './events.js';
import { headlineCandidates, rankHeadlines } from './headline.js';
import { dedupeAndRank, rankDistinct } from './dedupe.js';
import { enrichSignalsWithLlm, hasEditorialCopy, screenPersonalPosts } from './enrich.js';
import { isAcceptableImageUrl, resolveImagesForSignals } from './media.js';

export class FeedEngine extends EventEmitter {
  private snapshot: FeedSnapshot;
  // Screened overflow can fill a dismissal immediately, even between network polls.
  private reserve: SignalItem[] = [];
  readonly history: History;
  private readonly returns = new ReturnWindow();
  private readonly dismissed = new Map<string, { at: number; keys: Set<string> }>();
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
    this.history = new History(config);
    this.gateWatch = config.sources.some(src => src.type === 'x-watch' && src.enabled && src.onlyWhenActive);
    this.monitorSession = (process.platform === 'darwin' && config.recap?.enabled !== false) || this.gateWatch || !!(config.usage.enabled && config.usage.onlyWhenActive);
    this.dismissedFile = path.join(path.dirname(this.config.refresh.cacheFile), 'dismissed.json');
    this.loadDismissed();
    this.snapshot = this.loadCache() ?? {
      version: 1,
      updatedAt: new Date(0).toISOString(),
      items: [],
      sources: [],
    };
    for (const row of [...this.snapshot.items, ...this.reserve]) {
      if (config.sources.some(s=>s.id===row.sourceId && s.type==='x-timeline')) row.privateTimeline=true;
    }
    if (this.reserve.length) this.snapshot.items = this.selectDesktop([...this.snapshot.items, ...this.reserve]);
    else this.linkDismissals();
    if (this.snapshot.items.length) this.history.remember(this.snapshot.items);
  }

  lookup(id: string) {
    return this.snapshot.items.find(i=>i.id===id) ?? this.history.get(id);
  }

  recap(manual=false) {
    const now = Date.now();
    const window = manual ? {since:now-86400000,at:now,daily:true} : this.returns.latest;
    if (!window || (!manual && (this.session!=='active' || now-window.at>5*60000))) return;
    const items = highlights(this.getVisibleItems(),window.since,now,this.history.preferences);
    return { ...window, ids:items.map(i=>i.id) };
  }

  private selectDesktop(grouped: SignalItem[]) {
    this.linkDismissals(grouped);
    const read = grouped.filter(i => this.isDismissed(i.id));
    const unread = grouped.filter(i => !this.isDismissed(i.id));
    const freshSince = Date.now() - 6 * 3600_000;
    const visible = rankDistinct(unread, { ...this.config.refresh, sources:this.config.sources,
      interests:this.history.preferences, explore:true,
      priority: i => i.postText ? 2 : Number(Date.parse(i.publishedAt) >= freshSince) });
    const selected = new Set(visible);
    this.reserve = unread.filter(i => !selected.has(i));
    // Keep the archive and restore controls available outside the visible quotas.
    return [...visible, ...read];
  }

  private updateSelection(reason: string) {
    const items = this.selectDesktop([...this.snapshot.items, ...this.reserve]);
    this.snapshot = { ...this.snapshot, items, version:this.snapshot.version + 1 };
    this.saveCache(this.snapshot);
    this.emit('update', this.snapshot, reason);
  }

  rerank() {
    this.updateSelection('preferences');
  }

  getSnapshot(): FeedSnapshot {
    return this.snapshot;
  }

  getVisibleItems(): SignalItem[] {
    return this.snapshot.items.filter((it) => !this.isDismissed(it.id));
  }

  isDismissed(id: string): boolean {
    return this.dismissed.has(id);
  }

  getDismissedCount(): number {
    let count = 0;
    for (const it of this.snapshot.items) {
      if (this.isDismissed(it.id)) count++;
    }
    return count;
  }

  // A later official report can replace the dismissed community submission.
  // Keep the whole group restorable through either ID, even after a restart.
  private linkDismissals(items = this.snapshot.items): void {
    let changed = false;
    for (const item of items) {
      const keys = storyKeys(item);
      const matches = new Set(keys.map(key => this.dismissed.get(key)).filter(entry => !!entry));
      if (!matches.size) continue;
      const [group] = matches;
      for (const other of matches) {
        if (other === group) continue;
        group.at = Math.max(group.at, other.at);
        for (const key of other.keys) keys.push(key);
      }
      for (const key of keys) {
        if (group.keys.has(key)) continue;
        group.keys.add(key);
        this.dismissed.set(key, group);
        changed = true;
      }
    }
    if (changed) this.saveDismissed();
  }

  dismiss(ids: string[]): number {
    const now = Date.now();
    let changed = 0;
    for (const rawId of ids) {
      const id = String(rawId || '').trim();
      if (!id || this.isDismissed(id)) continue;
      const item = this.snapshot.items.find(it => it.id === id || it.relatedIds?.includes(id)) ?? this.history.get(id);
      const group = { at: now, keys: new Set(item ? storyKeys(item) : [id]) };
      for (const key of group.keys) this.dismissed.set(key, group);
      changed++;
    }
    if (changed > 0) {
      this.saveDismissed();
      this.updateSelection('dismiss');
    }
    return changed;
  }

  restore(ids?: string[]): number {
    const groups = ids?.length ? new Set(ids.map(id => this.dismissed.get(id)).filter(entry => !!entry))
      : new Set(this.dismissed.values());
    for (const group of groups) {
      for (const key of group.keys) this.dismissed.delete(key);
    }
    if (groups.size) {
      this.saveDismissed();
      this.updateSelection('restore');
    }
    return groups.size;
  }

  sessionState(): SessionState | 'always' {
    return this.monitorSession ? this.session : 'always';
  }

  private onSessionChange(state: SessionState, initial: boolean) {
    if (this.session === state) return;
    this.session = state;
    this.emit('session', state);
    if (this.config.recap?.enabled !== false && this.returns.observe(state==='active',this.config.recap?.awayMinutes ?? 90)) {
      this.emit('update',this.snapshot,'recap');
    }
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

  private loadDismissed(): void {
    try {
      if (!fs.existsSync(this.dismissedFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.dismissedFile, 'utf-8'));
      // Legacy files map each ID directly to its timestamp.
      for (const [id, value] of Object.entries(parsed ?? {})) {
        if (typeof value !== 'number' || !Number.isFinite(value)) continue;
        const at = value;
        const aliases = parsed._aliases?.[id];
        const keys = new Set<string>([id]);
        if (Array.isArray(aliases)) for (const key of aliases) if (typeof key === 'string') keys.add(key);
        const group = { at, keys };
        for (const key of keys) this.dismissed.set(key, group);
      }
    } catch { /* No usable history. */ }
  }

  private saveDismissed(): void {
    try {
      const dir = path.dirname(this.dismissedFile);
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${this.dismissedFile}.tmp`;
      // Retain the original numeric timestamps for older clients.
      const records: Record<string, number> = Object.create(null);
      const aliases: Record<string, string[]> = Object.create(null);
      for (const { at, keys } of new Set(this.dismissed.values())) {
        const [id, ...rest] = keys;
        records[id] = at;
        if (rest.length) aliases[id] = rest;
      }
      fs.writeFileSync(tmpPath, JSON.stringify({ ...records, _aliases: aliases }, null, 2), { mode: 0o600 });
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
        const { reserve, ...snapshot } = parsed as FeedSnapshot & { reserve?: SignalItem[] };
        if (Array.isArray(reserve)) this.reserve = reserve;
        return snapshot;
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
      fs.writeFileSync(tmpPath, JSON.stringify({ ...snapshot, reserve: this.reserve }, null, 2), 'utf-8');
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
    if (!source) return { items:this.selectDesktop(items), sources };
    const cached = [...this.snapshot.items, ...this.reserve].filter(it => it.fromExtension && it.sourceId === source.id &&
      (!this.config.llm.enabled || it.summaryZh));
    const personal = dedupeAndRank([...incoming, ...cached], {
      maxItems: source.limit ?? 16, retentionHours: this.config.refresh.retentionHours,
    });
    const ranked = this.selectDesktop(dedupeAndRank([...personal, ...items], {
      ...this.config.refresh, maxItems:personal.length+items.length,
      sources:this.config.sources.map(s=>({...s,poolLimit:undefined})),
    }));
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
    const previousReserve = this.reserve;
    const { items, sources } = this.withExtension(
      [...this.snapshot.items, ...this.reserve].filter(it => !it.fromExtension), this.snapshot.sources, incoming
    );
    const accepted = incoming.filter(it => items.some(row => row.id === it.id)).length;
    if (!accepted) { this.reserve = previousReserve; return 0; }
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
            if (src.type === 'x-timeline') {
              const personal = items.map(it=>({...it,privateTimeline:true}));
              freshlyFetched.push(...(this.config.llm.enabled ? await screenPersonalPosts(personal,this.config.llm) : personal));
            } else {
              freshlyFetched.push(...items.map(it => src.firstParty ? { ...it, firstParty:true } : it));
            }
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
      const ranking = { ...this.config.refresh, sources: this.config.sources, interests:this.history.preferences, explore:true };
      const active = new Set(configured.map(s => s.id));
      const cached = [...this.snapshot.items, ...this.reserve].filter(it => !it.fromExtension && active.has(it.sourceId));
      for (const [id, until] of this.rejected) if (until <= Date.now()) this.rejected.delete(id);
      const combined = [...freshlyFetched, ...cached].filter(it => !this.rejected.has(it.id));
      // Reuse prior decisions for items that fell off the desktop. Keep a buffer
      // for rejected items, and apply final publisher caps only after merging.
      const past = freshlyFetched.flatMap(item => {
        const prior = this.history.get(item.id);
        return prior && prior.editorRevision===3 ? [prior] : [];
      });
      // Incremental results cannot be fetched again once the API cursor advances.
      const watches = new Set(configured.filter(s => s.type === 'x-watch').map(s => s.id));
      const incoming = new Set(freshlyFetched.filter(i=>watches.has(i.sourceId)).map(i=>i.id));
      const watched = (i: SignalItem) => incoming.has(i.id) || !!i.relatedIds?.some(id=>incoming.has(id));
      const freshSince = Date.now() - 6 * 3600_000;
      const priority = (i: SignalItem) => i.postText ? 4 : watched(i) ? 3 : watches.has(i.sourceId) ? 2 :
        Number(Date.parse(i.publishedAt) >= freshSince);
      const pool = { ...ranking, maxItems:ranking.maxItems+12,
        sources:ranking.sources.map(s=>({...s,poolLimit:undefined})) };
      const copies = this.history.copies(combined).filter(i=>active.has(i.sourceId));
      const inputs = [...combined,...past,...copies];
      const distinct = dedupeAndRank(inputs, {...pool, maxItems:inputs.length});
      this.linkDismissals(distinct);
      const read = distinct.filter(i=>this.isDismissed(i.id)).slice(0,ranking.maxItems);
      let ranked = rankDistinct(distinct.filter(i=>!this.isDismissed(i.id)), {...pool,priority});
      if (incoming.size) ranked.sort((a,b)=>Number(!!b.postText)-Number(!!a.postText) || Number(watched(b))-Number(watched(a)));
      ranked.push(...read);
      if (this.config.llm.enabled) {
        let budget = Math.max(1,this.config.llm.maxPerRefresh);
        ranked = ranked.filter(i=>isPersonal(i) || (i.editorRevision===3 && hasEditorialCopy(i)) || budget-- > 0 || i.postText || hasEditorialCopy(i));
      }
      const [enriched, mediaResolved] = await Promise.all([
        enrichSignalsWithLlm(ranked, this.config.llm),
        this.config.display.showImages
          ? resolveImagesForSignals(ranked.filter(it => !watches.has(it.sourceId) && !isPersonal(it)), 48)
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
      const screened = enriched.items.map(it => ({
        ...it, imageUrl: isAcceptableImageUrl(it.imageUrl ?? imageById.get(it.id)),
      }));
      const liveIds = new Set(screened.map(i=>i.id));
      const recent = this.history.recent(screened).filter(i=>active.has(i.sourceId));
      const candidatesWithHistory = dedupeAndRank([...screened,...recent], {...pool,maxItems:screened.length+recent.length});
      const grouped = await this.events.merge(candidatesWithHistory, this.config.llm);
      // Historical comparisons may supply aliases, never republish an unrelated article.
      const live = grouped.filter(i=>liveIds.has(i.id) || i.relatedIds?.some(id=>liveIds.has(id)));
      this.history.remember(live);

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
        ...this.withExtension(live, statuses),
      };

      this.snapshot = nextSnapshot;
      if (incoming.size) {
        const count = (items:SignalItem[]) => items.filter(watched).length;
        console.log(`[voidfeed] X watch ${nextSnapshot.updatedAt}: candidates=${incoming.size} beforeFilter=${count(ranked)} kept=${count(screened)} grouped=${count(live)} visible=${count(this.getVisibleItems())}`);
      }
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
