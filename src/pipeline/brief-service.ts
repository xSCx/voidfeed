import fs from 'node:fs';
import path from 'node:path';
import type { LlmConfig, SignalItem, VoidfeedConfig } from '../types.js';
import { stableId } from '../utils/text.js';
import { parseBrief, previewBrief, writeBriefs, type Brief, type BriefSource } from './brief.js';
import { briefSource } from './brief-source.js';

interface SavedBrief extends Brief {
  basis: BriefSource['basis'];
  generatedAt: number;
}
export type BriefProgress =
  | { type: 'source'; basis: BriefSource['basis'] }
  | { type: 'preview'; basis: BriefSource['basis']; brief: Brief };
type Listener = (message: BriefProgress) => void;
interface Pending {
  listeners: Set<Listener>;
  latest?: BriefProgress;
  result: Promise<SavedBrief>;
}

export class BriefService {
  private cache = new Map<string, SavedBrief>();
  private pending = new Map<string, Pending>();
  private file: string;
  private llm: LlmConfig;

  constructor(config: VoidfeedConfig, private readonly read = briefSource, private readonly generate = writeBriefs) {
    this.llm = { ...config.llm, model: config.llm.briefModel ?? config.llm.model,
      effort: config.llm.briefEffort ?? config.llm.effort };
    this.file = config.refresh.cacheFile + '.briefs.json';
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const [id, brief] of saved.slice(-150)) {
        if (typeof id !== 'string' || !this.current(brief)) continue;
        const checked = parseBrief(JSON.stringify({results:[{...brief,id:'0'}]}));
        this.cache.set(id, { ...checked, basis: brief.basis, generatedAt: brief.generatedAt });
      }
    } catch { /* No valid cache yet. */ }
  }

  private current(brief: SavedBrief) {
    const age = Date.now() - brief.generatedAt;
    return age >= 0 && age < (['excerpt', 'discussion'].includes(brief.basis) ? 30 * 60_000 : 24 * 3600_000);
  }

  async get(item: SignalItem, notify?: Listener, signal?: AbortSignal, history: string[] = []) {
    const llm = this.llm;
    const key = stableId(['detail-v3', item.id, item.url, item.title, JSON.stringify(item.reports ?? []),JSON.stringify(history),
      item.sourceId === 'hn-ai' ? '' : item.summary ?? '', llm.provider ?? '', llm.model, llm.effort ?? '']);
    const saved = this.cache.get(key);
    if (saved && this.current(saved)) return { ...saved, cached: true };
    if (!llm.enabled) throw new Error('disabled');
    let job = this.pending.get(key);
    if (!job) {
      if (this.pending.size >= 2) throw new Error('busy');
      const publish = (message: BriefProgress) => {
        const running = this.pending.get(key);
        if (!running) return;
        running.latest = message;
        for (const listener of running.listeners) listener(message);
      };
      const result = this.create(item, key, publish, history).finally(() => this.pending.delete(key));
      job = { result, listeners: new Set() };
      this.pending.set(key, job);
    }
    const listeners = job.listeners;
    const leave = () => { if (notify) listeners.delete(notify); };
    try {
      if (notify && !signal?.aborted) {
        listeners.add(notify);
        signal?.addEventListener('abort', leave, { once: true });
        if (job.latest) notify(job.latest);
      }
      return { ...await job.result, cached: false };
    } finally {
      signal?.removeEventListener('abort', leave);
      leave();
    }
  }

  private async create(item: SignalItem, key: string, publish: Listener, history:string[]): Promise<SavedBrief> {
    const source = await this.read(item);
    publish({ type: 'source', basis: source.basis });
    let raw = '';
    const [brief] = await this.generate([history.length ? {...source, history} : source], this.llm, delta => {
      if (raw.length >= 16000) return;
      raw += delta;
      const preview = previewBrief(raw);
      if (preview) publish({ type: 'preview', basis: source.basis, brief: preview });
    });
    const saved = { ...brief, basis: source.basis, generatedAt: Date.now() };
    this.cache.delete(key);
    this.cache.set(key, saved);
    for (const [id, value] of this.cache) {
      if (this.cache.size > 150 || !this.current(value)) this.cache.delete(id);
    }
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify([...this.cache]), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch { /* A read-only cache must not prevent reading the brief. */ }
    return saved;
  }
}
