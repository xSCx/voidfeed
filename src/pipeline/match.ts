import type { SignalItem } from '../types.js';
import { tokenizeForSimilarity, jaccardSimilarity } from '../utils/text.js';
import { isPersonal, storyKeys } from './identity.js';

function version(title: string) {
  return title.match(/\bv?(\d+\.\d+(?:\.\d+)?)\b/i)?.[1];
}

export function sameVersion(a: string, b: string) {
  const left = version(a), right = version(b);
  return !left || !right || left === right;
}

// A launch, availability through a distributor, a benchmark and a price cut
// are different developments, even if all mention the same model.
export function stage(title: string) {
  const cases: [string, RegExp][] = [
    ['rumor', /rumou?r|reportedly|传闻|据传|或将|疑似/i],
    ['price', /price cut|cuts? pric|reduces? pric|cheaper|降价|涨价|调价|价格下调/i],
    ['benchmark', /benchmarks?|independent test|实测|测评|评测|跑分/i],
    ['restored', /restored|恢复服务|故障恢复/i],
    ['outage', /outage|宕机|服务中断/i],
    ['withdraw', /withdraws?|rolls? back|撤回|撤销|下架|回滚/i],
    ['distribution', /gateway|token pass|接入|入驻/i],
    ['api', /api\s*(?:availability|access|launch|上线|开放)|(?:opens?|launches?|releases?) (?:the )?api|available (?:via|in|on) (?:the )?api|开放\s*api|上线\s*api/i],
    ['preview', /preview|beta|预览|公测|内测/i],
    ['release', /\b(?:launch\w*|introduc\w*|releas\w*|unveil\w*|open[- ]sources?|ships?|announc\w*)\b|发布|开源|上线|推出/i],
  ];
  return cases.find(([,re]) => re.test(title))?.[0];
}

function product(title: string) {
  const found = title.toLowerCase().match(/\b((?:[a-z][a-z0-9]{1,24})(?:[- ](?:opus|sonnet|haiku|flash|pro|k|r|v))?)[ -]?v?(\d+(?:\.\d+){0,2})\b(?:[ -](flash|pro|max|mini|nano|base|lite|plus|turbo|ultra)\b)?/);
  if (!found || /^(?:in|on|with|over|under|top|from|for|to|at|version|up|and|the)$/.test(found[1])) return;
  return [found[1].replace(/[ -]/g,''), found[2], found[3] ?? ''];
}

export function compatible(a: SignalItem, b: SignalItem) {
  if (Math.abs(Date.parse(a.publishedAt)-Date.parse(b.publishedAt)) > 72*3600000 ||
      !sameVersion(a.title,b.title)) return false;
  if (a.sourceId === b.sourceId && ['hf-papers','github-ai'].includes(a.sourceId) && a.id !== b.id) return false;
  const x = stage(a.title), y = stage(b.title);
  if (x && y && x !== y) return false;
  const p = product(a.title), q = product(b.title);
  if (p && q && (p[0] === q[0] || (x==='release' && y==='release')) && p.join('/') !== q.join('/')) return false;
  return true;
}

export function eventFeatures(item: SignalItem) {
  const titles = [item.title, item.titleZh].filter((s): s is string => !!s);
  return { item, keys: new Set(storyKeys(item)), tokens: tokenizeForSimilarity(item.title),
    titles: titles.map(t => t.toLowerCase().replace(/[^a-z0-9\u3400-\u9fff]+/g,'')),
    product: product(item.title), stage: stage(item.title) };
}

type Features = ReturnType<typeof eventFeatures>;

// A citation alone may be background. Require a shared named subject, an
// official target, a close date and no distinct follow-up action.
function citesAnnouncement(media: Features, original: Features) {
  if (!original.item.firstParty || !media.item.citedKeys?.length || isPersonal(media.item)) return false;
  if (!media.item.citedKeys.includes([...original.keys][1])) return false;
  if (media.stage && media.stage!=='release' && media.stage!==original.stage) return false;
  const names = original.item.title.match(/[A-Za-z][A-Za-z0-9-]{3,}/g) ?? [];
  const headline = media.item.title.toLowerCase();
  return names.some(name=>/^[A-Z]/.test(name) && !/^(?:Introducing|Announcing|Release|Update|New|Google|Microsoft|OpenAI|Anthropic|Apple)$/.test(name)
    && headline.includes(name.toLowerCase()));
}
export function matches(a: Features, b: Features) {
  if (a.item.id === b.item.id) return true;
  if ([...a.keys].some(k=>b.keys.has(k))) return true;
  // Similar wording from two watched authors does not make them the same post.
  if (a.item.postText || b.item.postText) return false;
  if (!compatible(a.item,b.item)) return false;
  if (citesAnnouncement(a,b) || citesAnnouncement(b,a)) return true;
  if (a.titles.some(t => t.length >= 10 && b.titles.includes(t))) return true;
  if (a.product && b.product && a.product.join('/') === b.product.join('/') &&
      a.stage === 'release' && b.stage === 'release' &&
      /\d+\.\d+/.test(a.product[1]) && !/plugin|feature|support|支持|插件|新增|功能/i.test(a.item.title+' '+b.item.title)) return true;
  const sim = jaccardSimilarity(a.tokens,b.tokens);
  // One shared English name in two otherwise Chinese headlines is insufficient.
  if (Math.min(a.tokens.size,b.tokens.size) < 3) return false;
  if (isPersonal(a.item) || isPersonal(b.item)) return sim >= .88;
  return sim >= (a.item.sourceId === b.item.sourceId ? .8 : .65);
}
