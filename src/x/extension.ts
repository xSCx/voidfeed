import { isCli } from '../pipeline/model.js';
import type { IncomingMessage } from 'node:http';
import type { VoidfeedConfig } from '../types.js';
import type { RawXTweet } from './types.js';

// Pinned by the public key in chrome-extension/manifest.json, independent of install path.
export const EXTENSION_ID = 'koammiplhhmmbjombbljoeinaolmckki';

export function extensionSource(config: VoidfeedConfig) {
  if (config.x.mode === 'isolated' || config.x.enabled === false) return;
  return config.sources.find(s => s.type === 'x-timeline' && s.enabled !== false && !s.listUrl);
}

export function isExtensionRequest(req: IncomingMessage): boolean {
  return req.socket.remoteAddress === '127.0.0.1'
    && req.headers.host === '127.0.0.1:' + req.socket.localPort
    && req.headers.origin === 'chrome-extension://' + EXTENSION_ID
    && req.headers['content-type'] === 'application/json';
}

function metric(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? Math.min(value, 1e10) : 0;
}

// Whitelist fields. Do not accept links, media URLs, scores or account data from the page.
export function parseExtensionPosts(body: unknown): RawXTweet[] {
  const posts = (body as { posts?: unknown } | null)?.posts;
  if (!Array.isArray(posts) || !posts.length || posts.length > 12) throw new Error('Invalid batch');
  return posts.map((post) => {
    if (!post || typeof post.id !== 'string' || !/^\d{1,20}$/.test(post.id)
        || typeof post.authorHandle !== 'string' || !/^\w{1,15}$/.test(post.authorHandle)
        || typeof post.text !== 'string' || !post.text.trim() || post.text.length > 1000
        || typeof post.createdAt !== 'string' || post.createdAt.length > 40
        || !Number.isFinite(Date.parse(post.createdAt)) || Date.parse(post.createdAt) > Date.now() + 300_000) {
      throw new Error('Invalid post');
    }
    return {
      id: post.id, authorHandle: post.authorHandle, text: post.text.trim(),
      createdAt: new Date(post.createdAt).toISOString(),
      url: 'https://x.com/' + post.authorHandle + '/status/' + post.id,
      likes: metric(post.likes), replies: metric(post.replies),
      retweets: metric(post.retweets), bookmarks: metric(post.bookmarks),
      isReply: post.isReply === true, isRetweet: post.isRetweet === true,
      isAd: post.isAd === true, imageUrls: [],
    };
  });
}

export function screeningMode(config: VoidfeedConfig): string {
  if (!config.llm.enabled) return 'local';
  if (isCli(config.llm)) return config.llm.provider + ' · ' + (config.llm.model || 'default');
  return config.llm.model + ' · ' + (URL.canParse(config.llm.baseUrl) ? new URL(config.llm.baseUrl).host : 'invalid');
}
