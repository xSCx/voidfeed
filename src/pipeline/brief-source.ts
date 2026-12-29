import { Agent } from 'undici';
import { lookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { PUBLISHERS } from '../sources/publishers.js';
import type { SignalItem } from '../types.js';
import { fetchText } from '../utils/http.js';
import { isXUrl, stripHtml } from '../utils/text.js';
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
  return normalized.slice(0, 15000) + ' …[中段省略]… ' + normalized.slice(-4900);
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
    maxBytes: changelog || url.hostname === 'openai.com' ? 7_000_000 : 2_500_000, timeoutMs: 7000, retries: 0, redirect: 'error',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    dispatcher: publishers.has(url.hostname) ? undefined : external,
  });
}

async function primarySource(item: SignalItem, load: typeof loadPage): Promise<BriefSource> {
  const post = item.sourceId === 'x-watch' || !!item.fromExtension;
  const summary = item.sourceId === 'hn-ai' ? '' : item.summary ?? '';
  const fallback: BriefSource = {
    title: item.title, text: [item.title, summary].filter(Boolean).join(' '),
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
    if (text.length >= 140 || (text.length >= 65 && url.pathname.includes('/releases/tag/'))) return { title: item.title, text, basis: item.sourceId === 'hf-papers' ? 'abstract' : 'article' };
  } catch { /* A feed excerpt is still usable, explicitly labelled as such. */ }
  return fallback;
}

async function readDiscussion(id: string): Promise<unknown> {
  const raw = await fetchText('https://hn.algolia.com/api/v1/items/' + id, {
    maxBytes: 2_500_000, timeoutMs: 5000, retries: 0, redirect: 'error',
  });
  return JSON.parse(raw);
}

export async function briefSource(item: SignalItem, load = loadPage, discussion = readDiscussion): Promise<BriefSource> {
  const source = await primarySource(item, load);
  if (source.basis !== 'excerpt' || item.sourceId !== 'hn-ai') return source;
  const id = item.discussionUrl?.match(/^https:\/\/news\.ycombinator\.com\/item\?id=(\d+)$/)?.[1];
  if (!id) return source;
  try {
    const story = await discussion(id) as { id?: number; type?: string; children?: { text?: string }[] };
    if (String(story.id) !== id || story.type !== 'story' || !Array.isArray(story.children)) return source;
    const comments = story.children.map(c => typeof c?.text === 'string' ? stripHtml(c.text) : '')
      .filter(text => text.length >= 80).slice(0, 8).map(text => text.slice(0, 1100));
    if (comments.length >= 2) return { title: item.title, text: comments.join('\n---\n'), basis: 'discussion' };
  } catch { /* Retain the labelled excerpt if the discussion is unavailable. */ }
  return source;
}
