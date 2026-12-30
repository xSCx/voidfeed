import { isPersonal } from './identity.js';
import { Agent } from 'undici';
import { lookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { PUBLISHERS } from '../sources/publishers.js';
import type { SignalItem } from '../types.js';
import { fetchText } from '../utils/http.js';
import { isXUrl, stripHtml, normalizeUrl, stableId } from '../utils/text.js';
import type { BriefSource } from './brief.js';

// Built-in publishers use the same proxy as the feed. For external links
// submitted on HN, pin the connection to a public IPv4 returned by DNS.
const publishers = new Set([
  ...PUBLISHERS.map(p => new URL(p.url!).hostname),
  'support.claude.com', 'arxiv.org', 'simonwillison.net', 'tldr.tech',
  'www.latent.space', 'latent.space', 'blog.github.com', 'learn.chatgpt.com',
]);
const blocked = new BlockList();
for (const range of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
  '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16',
  '198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3']) {
  const [ip, bits] = range.split('/');
  blocked.addSubnet(ip, Number(bits));
}
const external = new Agent({ connections: 2, connect: {
  family: 4, autoSelectFamily: false,
  lookup(host, _opts, cb) {
    lookup(host, { family: 4 }, (err, address) => {
      if (err || isIP(address) !== 4 || blocked.check(address)) return cb(new Error('Invalid host'), '', 4);
      cb(null, address, 4);
    });
  },
} });

// Keep the conclusion of long reports as well as the opening. Do not send
// a navigation bar or the next release on a shared changelog as evidence.
function excerpt(text: string) {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= 20000) return normalized;
  return sampleText(normalized, 20000);
}

export function sampleText(text: string, max: number) {
  if (text.length <= max) return text;
  const mid = Math.floor(text.length / 2), part = Math.floor((max - 30) / 10);
  return [text.slice(0,4*part),text.slice(mid-part,mid+2*part),text.slice(-3*part)].join(' …[省略]… ');
}

export function extractArticle(html: string, url: URL): string {
  const clean = html.replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|nav|aside|footer|form|svg|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const section = url.hash.slice(1);
  if (section) {
    if (!/^[\w-]+$/.test(section)) return '';
    if (url.hostname === 'developers.openai.com') {
      const rows = clean.split(/<li\b(?=[^>]*\bdata-product=)/i);
      const match = rows.find(s => s.split('>', 1)[0].includes('id="' + section + '"'));
      return match ? excerpt(stripHtml(match.slice(match.indexOf('>') + 1).split('</article>')[0])) : '';
    }
    const heading = new RegExp('<h([1-4])[^>]*\\bid=["\']' + section + '["\'][^>]*>', 'i').exec(clean);
    if (!heading) return '';
    const body = clean.slice(heading.index + heading[0].length);
    return stripHtml(body.split(new RegExp('<h[1-' + heading[1] + ']\\b', 'i'))[0]).slice(0,6500);
  }
  if (url.hostname === 'github.com' && /^\/[^/]+\/[^/]+\/?$/.test(url.pathname)) {
    // The repository header and file browser are not README content.
    const readme = clean.match(/<article\b[^>]*class=["'][^"']*markdown-body[^"']*["'][^>]*>([\s\S]*?)<\/article>/i);
    return readme ? excerpt(stripHtml(readme[1])) : '';
  }
  if (url.hostname === 'github.com' && url.pathname.includes('/releases/tag/')) {
    const note = clean.match(/<div\b[^>]*data-test-selector="body-content"[^>]*>([\s\S]*?)<\/div>/i);
    return note ? excerpt(stripHtml(note[1])) : '';
  }
  if (url.hostname === 'tldr.tech') {
    return excerpt([...clean.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)]
      .map(m => stripHtml(m[1])).join(' '));
  }
  const abstract = /<blockquote\b[^>]*class=["'][^"']*abstract[^"']*["'][^>]*>([\s\S]*?)<\/blockquote>/i.exec(clean);
  if (abstract) return stripHtml(abstract[1]).slice(0,6500);
  if (url.hostname === 'techcrunch.com') {
    const body = clean.split(/<div\b[^>]*class="entry-content\b[^"]*">/i)[1];
    if (body) {
      const story = body.split(/<div[^>]*class="wp-block-tc23-post-relevant-terms|<p[^>]*class="affiliate-disclaimer/i)[0];
      return excerpt([...story.matchAll(/<(p|h[2-4]|li)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map(m => stripHtml(m[2])).join(' '));
    }
  }
  const article = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(clean);
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(clean);
  // Related-story cards can be the only <article> tags on a publisher page.
  const isCard = article && /^<article[^>]*class="[^"]*\bcard\b/i.test(article[0]);
  const text = article && !isCard ? stripHtml(article[1]) :
    [...(main?.[1] ?? clean).matchAll(/<(p|h[1-4]|li)\b[^>]*>([\s\S]*?)<\/\1>/gi)]
      .map(m => stripHtml(m[2])).filter(s => s.length > 15).join(' ');
  if (/enable javascript and cookies|verify you are human|checking your browser/i.test(text)) return '';
  return excerpt(text);
}

async function loadPage(url: URL) {
  // Map only the known Codex changelog redirect. Keep the original hash for section selection.
  const changelog = url.hostname === 'developers.openai.com' && /^\/codex\/changelog\/?$/.test(url.pathname);
  return fetchText(changelog ? 'https://learn.chatgpt.com/docs/changelog' : url.href, {
    maxBytes: changelog || ['openai.com','www.qbitai.com','techcrunch.com'].includes(url.hostname) ? 7_000_000 : 2_500_000, timeoutMs: 7000, retries: 0, redirect: 'error',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    dispatcher: publishers.has(url.hostname) ? undefined : external,
  });
}

// Citation evidence is limited to official article links inside the story.
// Store opaque match keys only. Never visit links extracted from the page.
const officialHosts = new Set(PUBLISHERS.filter(p=>p.firstParty && p.url).map(p=>new URL(p.url!).hostname));
export function citations(html:string) {
  const body = html.replace(/<(script|style|aside|nav|footer|header)\b[^>]*>[\s\S]*?<\/\1>/gi,' ');
  const keys = new Set<string>();
  for (const match of body.matchAll(/https:\/\/[a-z0-9.-]+\/[^\s<>"'）【】]+/gi)) {
    try {
      const link = new URL(match[0].replace(/&amp;/g,'&'));
      if (!officialHosts.has(link.hostname) || link.pathname.split('/').filter(Boolean).length<2 ||
          link.port || link.username || link.password) continue;
      keys.add('url:'+stableId([normalizeUrl(link.href)]));
    } catch { /* Malformed citation */ }
  }
  return [...keys].slice(0,12);
}

async function primarySource(item: SignalItem, load: typeof loadPage): Promise<BriefSource> {
  const post = item.sourceId === 'x-watch' || isPersonal(item);
  const summary = item.sourceId === 'hn-ai' ? '' : item.summary ?? '';
  const fallback: BriefSource = {
    title: item.title, text: item.postText || [item.title, summary].filter(Boolean).join(' '),
    basis: post ? 'post' : 'excerpt',
  };
  if (post || isXUrl(item.url)) return fallback;
  try {
    const url = new URL(item.sourceId === 'hf-papers' && item.discussionUrl ? item.discussionUrl : item.url);
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        !url.hostname.includes('.') || isIP(url.hostname) || url.hostname.startsWith('[') ||
        /(?:^|\.)(localhost|local|internal|lan|home|arpa)\.?$/i.test(url.hostname) ||
        /(?:^|\.)(x|twitter)\.com\.?$/i.test(url.hostname)) return fallback;
    let html: string;
    try { html = await load(url); }
    catch {
      // Some RSS links are normalized without the publisher's trailing slash.
      if (!publishers.has(url.hostname) || url.pathname.endsWith('/')) return fallback;
      url.pathname += '/';
      html = await load(url);
    }
    const text = extractArticle(html, url);
    if (text.length >= 140 || (text.length >= 65 && url.pathname.includes('/releases/tag/'))) return {
      title: item.title, text, basis: item.sourceId === 'hf-papers' ? 'abstract' : 'article',
      citedKeys: ['qbit','techcrunch-ai'].includes(item.sourceId) ? citations(html) : undefined,
    };
  } catch { /* A feed excerpt is still usable, explicitly labelled as such. */ }
  return fallback;
}

async function readDiscussion(id: string): Promise<unknown> {
  const raw = await fetchText('https://hn.algolia.com/api/v1/items/' + id, {
    maxBytes: 2_500_000, timeoutMs: 5000, retries: 0, redirect: 'error',
  });
  return JSON.parse(raw);
}

async function hnComments(item: SignalItem, discussion: typeof readDiscussion) {
  const id = [item.discussionUrl, ...(item.reports ?? []).map(r => r.discussionUrl)]
    .map(u => u?.match(/^https:\/\/news\.ycombinator\.com\/item\?id=(\d+)$/)?.[1]).find(Boolean);
  if (!id) return;
  try {
    const story = await discussion(id) as { id?: number; type?: string; children?: { text?: string }[] };
    if (String(story.id) !== id || story.type !== 'story' || !Array.isArray(story.children)) return;
    const comments = [...new Set(story.children.map(c => typeof c?.text === 'string' ? stripHtml(c.text) : '')
      .filter(text => text.length >= 80).slice(0, 8).map(text => text.slice(0, 1100)))];
    if (comments.length >= 2) return comments.join('\n---\n');
  } catch { /* A missing discussion shouldn't prevent reading the original. */ }
}

export async function briefSource(item: SignalItem, load = loadPage, discussion = readDiscussion): Promise<BriefSource> {
  if (isPersonal(item)) return primarySource(item,load);
  const [source, comments] = await Promise.all([primarySource(item, load), hnComments(item, discussion)]);
  const reports = item.reports?.filter(r=>r.sourceId!=='hn-ai').slice(0,5)
    .map(r=>[r.sourceLabel,r.publishedAt.slice(0,10),r.title,r.summary].filter(Boolean).join(' · '));
  if (reports?.length) source.reports = reports;
  if (comments && source.basis === 'excerpt' && item.sourceId === 'hn-ai') {
    return {...source,text:comments,basis:'discussion'};
  }
  return comments ? {...source, comments} : source;
}
