import type { SignalItem } from '../types.js';
import { cleanSignalText, inferTags, stableId, truncateText } from '../utils/text.js';
import type { RawXTweet } from './types.js';

export function isTimelineGraphqlUrl(url: string): boolean {
  try {
    const { protocol, hostname, pathname } = new URL(url);
    return protocol === 'https:' && /^(?:(?:www|api|mobile)\.)?(x|twitter)\.com$/i.test(hostname)
      && /\/graphql\/(?:[^/]+\/)?(HomeTimeline|HomeLatestTimeline|ListLatestTweetsTimeline|UserTweets)\/?$/.test(pathname);
  } catch {
    return false;
  }
}

type Obj = Record<string, unknown>;
function object(value: unknown): Obj {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Obj : {};
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

function count(value: unknown): number {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
}

function unwrap(value: unknown): Obj {
  const result = object(value);
  return result.__typename === 'TweetWithVisibilityResults' ? object(result.tweet) : result;
}

function author(tweet: Obj) {
  const user = object(object(object(tweet.core).user_results).result);
  const core = object(user.core);
  const legacy = object(user.legacy);
  return {
    handle: string(core.screen_name) ?? string(legacy.screen_name),
    name: string(core.name) ?? string(legacy.name),
  };
}

function note(tweet: Obj): Obj {
  return object(object(object(tweet.note_tweet).note_tweet_results).result);
}

function body(tweet: Obj): string {
  const legacy = object(tweet.legacy);
  return string(note(tweet).text) ?? string(legacy.full_text) ?? string(legacy.text) ?? '';
}

function promoted(node: Obj): boolean {
  return node.promotedMetadata != null || node.promoted_metadata != null
    || /^promoted-/.test(string(node.entryId) ?? '');
}

function parseTweet(result: unknown, isAd: boolean): RawXTweet | undefined {
  const outer = unwrap(result);
  const original = object(object(outer.legacy).retweeted_status_result ?? outer.retweeted_status_result);
  const isRetweet = original.result != null;
  const tweet = isRetweet ? unwrap(original.result) : outer;
  const legacy = object(tweet.legacy);
  const id = string(tweet.rest_id) ?? string(legacy.id_str);
  const { handle, name } = author(tweet);
  if (!id || !handle || !/^\w{1,15}$/.test(handle)) return;

  const quote = unwrap(object(tweet.quoted_status_result ?? legacy.quoted_status_result).result);
  const entities = object(legacy.entities);
  const media = [...array(object(legacy.extended_entities).media), ...array(entities.media)].map(object);
  const photos = media.filter(m => m.type === 'photo')
    .map(m => string(m.media_url_https) ?? string(m.media_url)?.replace(/^http:/, 'https:'))
    .filter((url): url is string => !!url && /^https:\/\//.test(url));
  const links = [...array(object(note(tweet).entity_set).urls), ...array(entities.urls)];
  const externalUrl = links.map(link => string(object(link).expanded_url))
    .find(url => url && /^https?:\/\//.test(url) && !/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i.test(url));
  const created = Date.parse(string(legacy.created_at) ?? '');
  const views = object(tweet.views).count;
  return {
    id, url: `https://x.com/${handle}/status/${id}`, authorHandle: handle, authorName: name,
    text: body(tweet), createdAt: Number.isFinite(created) ? new Date(created).toISOString() : '',
    likes: count(legacy.favorite_count), retweets: count(legacy.retweet_count),
    replies: count(legacy.reply_count), bookmarks: count(legacy.bookmark_count),
    views: views == null ? undefined : count(views),
    imageUrls: [...new Set(photos)], isRetweet,
    isReply: !!(legacy.in_reply_to_status_id_str || legacy.in_reply_to_user_id_str || legacy.in_reply_to_screen_name),
    isAd: isAd || promoted(outer) || promoted(tweet),
    quotedText: body(quote) || undefined, quotedAuthor: author(quote).handle, externalUrl,
  };
}

export function extractTweetsFromGraphqlPayload(payload: unknown): RawXTweet[] {
  const tweets: RawXTweet[] = [];
  // Walk arbitrary data/home/list/user envelopes, then only timeline containers.
  // A quoted or reposted tweet must never become a second, independent entry.
  function visit(value: unknown, inTimeline: boolean, ad: boolean, depth: number): void {
    if (!value || typeof value !== 'object' || depth > 40) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, inTimeline, ad, depth + 1);
      return;
    }
    const node = object(value);
    ad ||= promoted(node);
    if (inTimeline && node.tweet_results) {
      const tweet = parseTweet(object(node.tweet_results).result, ad);
      if (tweet) tweets.push(tweet);
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (inTimeline && !['entries', 'entry', 'content', 'items', 'moduleItems', 'item', 'itemContent'].includes(key)) continue;
      visit(child, inTimeline || key === 'instructions' || key === 'entries', ad, depth + 1);
    }
  }
  visit(payload, false, false, 0);
  return tweets;
}

interface CurationOptions {
  sourceId: string;
  sourceLabel: string;
  weight?: number;
  limit?: number;
  minLikes?: number;
  includeReplies?: boolean;
  includeRetweets?: boolean;
  keywords?: string[];
  nowIso?: string;
}

function photoUrl(raw?: string): string | undefined {
  if (!raw) return;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return;
    if (url.hostname === 'pbs.twimg.com') url.searchParams.set('name', 'medium');
    return url.href;
  } catch {
    return;
  }
}

function clean(text: string): string {
  // Avoid malformed numeric HTML entities aborting an entire timeline.
  return cleanSignalText(text.replace(/&#(x[\da-f]+|\d+);/gi, (entity, code: string) =>
    Number(code.replace(/^x/i, '0x')) > 0x10ffff ? '' : entity));
}

function score(tweet: RawXTweet, length: number, weight: number): number {
  const actions = tweet.likes + 3 * tweet.bookmarks + 2 * tweet.retweets;
  const reach = Math.min(7, 1.5 * Math.log10(1 + (tweet.views ?? 0)));
  const depth = (tweet.imageUrls.length ? 2 : 0) + Math.min(4, Math.floor(length / 180));
  const base = Math.min(96, 50 + 9 * Math.log10(1 + actions) + reach + depth);
  return Math.min(100, Math.max(0, Math.round(base * weight)));
}

export function curateTweetsToSignals(tweets: RawXTweet[], opts: CurationOptions): SignalItem[] {
  const fetchedAt = opts.nowIso ?? new Date().toISOString();
  const keywords = opts.keywords?.map(k => k.trim().toLowerCase()).filter(Boolean) ?? [];
  const signals = new Map<string, SignalItem>();
  for (const tweet of tweets) {
    if (tweet.isAd || (tweet.isReply && !opts.includeReplies) || (tweet.isRetweet && !opts.includeRetweets)) continue;
    if (tweet.likes < (opts.minLikes ?? 5) && tweet.bookmarks < 5 && tweet.retweets < 5) continue;
    const lines = tweet.text.split(/\r?\n/).map(clean).filter(Boolean);
    const text = lines.join(' ');
    const imageUrl = photoUrl(tweet.imageUrls[0]);
    if ([...text].length < 20 && !(imageUrl && tweet.externalUrl)) continue;
    const quote = clean(tweet.quotedText ?? '');
    const searchable = `${text} ${quote}`;
    if (keywords.length && !keywords.some(k => searchable.toLowerCase().includes(k))) continue;

    const handle = tweet.authorHandle.replace(/^@/, '');
    const first = lines[0]?.match(/^.*?(?:[。？！]|[.!?](?=\s|$))/u)?.[0] ?? lines[0];
    const title = truncateText(first || quote || tweet.externalUrl || `@${handle}`, 115);
    const consumed = title === first ? title.length : title.replace(/…$/, '').length;
    const rest = text.slice(consumed).trim();
    const quoted = quote && tweet.quotedAuthor ? `@${tweet.quotedAuthor.replace(/^@/, '')}: ${quote}` : quote;
    const published = Date.parse(tweet.createdAt);
    const item: SignalItem = {
      id: stableId([opts.sourceId, tweet.id]), sourceId: opts.sourceId, sourceLabel: opts.sourceLabel,
      title, summary: truncateText(rest || (first && quoted) || '', 200) || undefined,
      author: `@${handle}`, url: `https://x.com/${handle}/status/${tweet.id}`, imageUrl,
      publishedAt: Number.isFinite(published) ? new Date(published).toISOString() : fetchedAt, fetchedAt,
      score: score(tweet, text.length, opts.weight ?? 1), tags: inferTags(searchable, ['X']),
    };
    const prior = signals.get(tweet.id);
    if (!prior || prior.score < item.score) signals.set(tweet.id, item);
  }
  return [...signals.values()].sort((a, b) => b.score - a.score || b.publishedAt.localeCompare(a.publishedAt))
    .slice(0, Math.max(0, opts.limit ?? signals.size));
}
