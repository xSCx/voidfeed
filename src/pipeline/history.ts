import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Preferences, SignalItem, VoidfeedConfig } from '../types.js';
import { defaults, topics, topicsOf } from './editor.js';
import { isPersonal, storyKeys } from './identity.js';
import { eventFeatures, matches } from './match.js';

const DAY = 86400000;
type Feedback = 'open'|'original'|'less'|'undo';
interface Choice { kind: Feedback; time: number }
type Choices = Record<string,Choice>;

function terms(item: SignalItem) {
  const tokens = new Set<string>();
  const text = [item.title,item.titleZh].join(' ').toLowerCase();
  const ignore = new Set('with from open source introduces releases launch launches model agent agents tools using 版本 模型 发布 推出 新增 开源 支持'.split(' '));
  for (const m of text.matchAll(/[a-z][a-z0-9.+-]{2,}|[\u3400-\u9fff]+/g)) {
    if (/^[a-z]/.test(m[0])) {
      if (!ignore.has(m[0])) tokens.add(m[0]);
    } else for (let i=1;i<m[0].length;i++) {
      const token = m[0].slice(i-1,i+1);
      if (!ignore.has(token)) tokens.add(token);
    }
  }
  return tokens;
}

export class History {
  private db?: DatabaseSync;
  private readonly file: string;
  private entries = new Map<string,SignalItem>();
  private choices: Choices = {};
  private manual: Partial<Preferences> = {};
  private readonly privateIds: Set<string>;
  private readonly base: Preferences;
  private readonly fileMode: boolean;

  constructor(config: VoidfeedConfig) {
    this.privateIds = new Set(config.sources.filter(s=>s.type==='x-timeline' || s.headers || s.type==='json').map(s=>s.id));
    this.base = { ...defaults };
    for (const topic of topics) {
      const value = config.interests?.[topic];
      if (typeof value === 'number' && value >= 0 && value <= 100) this.base[topic] = value;
    }
    this.file = config.refresh.cacheFile+'.history';
    let sqlite: typeof import('node:sqlite') | undefined;
    try { sqlite = createRequire(import.meta.url)('node:sqlite'); } catch { /* Older Node runtimes */ }
    this.fileMode = !sqlite;
    try {
      fs.mkdirSync(path.dirname(this.file),{recursive:true});
      let settings, rows: SignalItem[];
      if (sqlite) {
        const file = this.file+'.sqlite';
        const db = this.db = new sqlite.DatabaseSync(file);
        fs.chmodSync(file,0o600);
        db.exec('CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, published INTEGER, data TEXT); CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY, data TEXT)');
        rows = db.prepare('SELECT data FROM events WHERE published >= ?').all(Date.now()-90*DAY).map(r=>JSON.parse(String(r.data)));
        settings = JSON.parse(String(db.prepare('SELECT data FROM settings WHERE id=1').get()?.data ?? '{}'));
      } else {
        const saved = fs.existsSync(this.file+'.json') ? JSON.parse(fs.readFileSync(this.file+'.json','utf8')) : {};
        rows = saved.rows ?? [];
        settings = saved;
      }
      for (const row of rows) if (this.allowed(row) && Date.parse(row.publishedAt)>=Date.now()-90*DAY) this.entries.set(row.id,row);
      this.choices = settings.choices ?? {};
      this.manual = settings.manual ?? {};
    } catch { console.warn('[voidfeed] History unavailable, using current session'); }
  }

  allowed(item: SignalItem) {
    return !isPersonal(item) && !this.privateIds.has(item.sourceId);
  }

  private save(changed: SignalItem[] = [], removed: string[] = []) {
    const settings = {choices:this.choices,manual:this.manual};
    const db=this.db;
    try {
      if (db) {
        db.exec('BEGIN IMMEDIATE');
        db.prepare('DELETE FROM events WHERE published < ?').run(Date.now()-90*DAY);
        const remove = db.prepare('DELETE FROM events WHERE id=?');
        for (const id of removed) remove.run(id);
        const put = db.prepare('INSERT OR REPLACE INTO events VALUES(?,?,?)');
        for (const item of changed) put.run(item.id,Date.parse(item.publishedAt),JSON.stringify(item));
        db.prepare('INSERT OR REPLACE INTO settings VALUES(1,?)').run(JSON.stringify(settings));
        db.exec('COMMIT');
      } else if (this.fileMode) {
        fs.writeFileSync(this.file+'.tmp', JSON.stringify({...settings,rows:[...this.entries.values()]}),{mode:0o600});
        fs.renameSync(this.file+'.tmp',this.file+'.json');
      }
    } catch {
      try { db?.exec('ROLLBACK'); } catch { /* No open transaction. */ }
      console.warn('[voidfeed] Could not persist reading history');
    }
  }

  remember(items: SignalItem[]) {
    const cutoff=Date.now()-90*DAY;
    const removed: string[] = [], changed: SignalItem[] = [];
    for (const [id,row] of this.entries) if (Date.parse(row.publishedAt)<cutoff) this.entries.delete(id);
    for (const [id,choice] of Object.entries(this.choices)) if (choice.time<cutoff) delete this.choices[id];
    for (const item of items) {
      if (!this.allowed(item) || !(Date.parse(item.publishedAt)>=cutoff)) continue;
      for (const key of item.relatedIds ?? []) {
        if (key===item.id) continue;
        if (this.entries.delete(key)) removed.push(key);
        if (this.choices[key]) {
          this.choices[item.id] ??= this.choices[key];
          delete this.choices[key];
        }
      }
      const row = {...item, imageUrl:undefined, reports:item.reports?.filter(r=>!this.privateIds.has(r.sourceId))};
      this.entries.set(row.id,row);
      changed.push(row);
    }
    this.save(changed,removed);
  }

  get(id:string) { return this.entries.get(id); }
  all() { return [...this.entries.values()].sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)); }

  // Return only older, distinct events with sufficiently specific terms.
  related(item: SignalItem) {
    if (!this.allowed(item)) return [];
    const query = terms(item), current = eventFeatures(item);
    return this.all().filter(row=>Date.parse(row.publishedAt)<Date.parse(item.publishedAt))
      .map(row=>{
        const shared = [...terms(row)].filter(t=>query.has(t));
        return {row, score:shared.reduce((s,t)=>s+(/^[a-z]/.test(t)?2:1),0)};
      }).filter(r=>r.score>=4 && !matches(current,eventFeatures(r.row)))
      .sort((a,b)=>b.score-a.score).slice(0,3).map(r=>r.row);
  }

  copies(items: SignalItem[]) {
    const keys = new Set(items.flatMap(storyKeys));
    const ids = new Set(items.map(i=>i.id));
    return this.all().filter(row=>!ids.has(row.id) && storyKeys(row).some(k=>keys.has(k)));
  }

  recent(items:SignalItem[]) {
    const keys = new Set(items.flatMap(storyKeys));
    return this.all().filter(row=>Date.parse(row.publishedAt)>Date.now()-72*3600000 &&
      !storyKeys(row).some(k=>keys.has(k))).slice(0,24);
  }

  get preferences(): Preferences {
    const base = {...this.base,...this.manual};
    const adjusted = {...base};
    for (const [id,choice] of Object.entries(this.choices)) {
      const row = this.entries.get(id);
      if (!row) continue;
      const weight = choice.kind==='less' ? -15 : choice.kind==='original' ? 4 : 2;
      for (const k of topicsOf(row)) adjusted[k] += weight * Math.max(0,1-(Date.now()-choice.time)/(30*DAY));
    }
    for (const k of topics) adjusted[k]=Math.round(Math.min(100,base[k]+12,Math.max(0,base[k]-35,adjusted[k])));
    return adjusted;
  }

  profile() {
    return {base:{...this.base,...this.manual},effective:this.preferences,
      less:Object.keys(this.choices).filter(id=>this.choices[id].kind==='less')};
  }

  change(action:string, id?:string, prefs?:Partial<Preferences>) {
    if (action==='reset') {
      this.manual={}; this.choices={};
    } else if (action==='save' && prefs) {
      if (topics.some(k=>!Number.isInteger(prefs[k]) || prefs[k]!<0 || prefs[k]!>100)) return false;
      this.manual=Object.fromEntries(topics.map(k=>[k,prefs[k]]));
    } else if (id && this.entries.has(id) && ['open','original','less','undo'].includes(action)) {
      const previous = this.choices[id]?.kind;
      if (action==='undo') delete this.choices[id];
      else if (action==='less' || (previous!=='less' && previous!=='original')) {
        this.choices[id]={kind:action as Feedback,time:Date.now()};
      }
    } else return false;
    this.save();
    return true;
  }
}
