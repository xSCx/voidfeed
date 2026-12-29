import type { SignalItem } from '../types.js';
import { isPersonal } from './identity.js';
import { rankWeight } from './editor.js';
import type { Preferences } from '../types.js';

export function highlights(items:SignalItem[], since:number, now:number, preferences:Preferences) {
  return items.filter(i=>!isPersonal(i) && Date.parse(i.publishedAt)>since && Date.parse(i.publishedAt)<=now &&
    (i.breaking || (i.value ?? 0)>=75 || (i.value===undefined && i.firstParty && i.alsoOn?.length)))
    .sort((a,b)=>Number(!!b.breaking)-Number(!!a.breaking) ||
      rankWeight(b,now,preferences)-rankWeight(a,now,preferences)).slice(0,3);
}

export class ReturnWindow {
  private away?:number;
  private day='';
  latest?: {since:number; at:number; daily:boolean};
  observe(active:boolean, minMinutes:number, now=Date.now()) {
    if (!active) { this.away ??= now; return; }
    const date = new Date(now).toDateString();
    const daily = this.day !== date;
    const since = this.away ?? now;
    this.away=undefined;
    this.day=date;
    if (!daily && now-since < minMinutes*60000) return;
    this.latest = {since:daily ? now-12*3600000 : since,at:now,daily};
    return this.latest;
  }
}
