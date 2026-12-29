import type { SignalItem } from '../types.js';
import { fetchJson, fetchText } from '../utils/http.js';
import { decodeHtmlEntities, isXUrl } from '../utils/text.js';

interface FxTwitterMedia {
  photos?: Array<{ url?: string; width?: number; height?: number }>;
  videos?: Array<{ thumbnail_url?: string }>;
  external?: { url?: string };
}

interface FxTwitterResponse {
  tweet?: {
    media?: FxTwitterMedia;
    quote?: {
      media?: FxTwitterMedia;
    };
  };
}

const IGNORED_IMAGE_PATTERNS = [
  /opengraph\.githubassets\.com/i,
  /avatars\.githubusercontent\.com/i,
  /favicon/i,
  /sprite/i,
  /emoji/i,
  /icon[-_.]?\d*\.(?:png|svg|ico)/i,
  /(?:-logo(?:-\d+)?|social-card|\/og\/docs\/changelog)\.(?:png|jpe?g|webp)(?:\?|$)/i,
  /logo[-_.]?(?:dark|light|small)?\.(?:png|svg|jpg|webp)/i,
  /default[-_]?og/i,
  /placeholder/i,
  /\.svg(?:\?|$)/i,
  /news\.ycombinator\.com/i,
  /gravatar\.com/i,
  /badge|shields\.io/i,
  /subscribe-card/i,
];

export function isAcceptableImageUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = decodeHtmlEntities(raw.trim());
  if (!/^https?:\/\//i.test(cleaned)) return undefined;
  if (IGNORED_IMAGE_PATTERNS.some((re) => re.test(cleaned))) return undefined;
  return cleaned;
}

export function extractHtmlImage(html: string, baseUrl: string): string | undefined {
  const metaPatterns = [
    /<meta[^>]+(?:property|name)=["'](?:og:image|og:image:secure_url|twitter:image|twitter:image:src)["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image|og:image:secure_url|twitter:image|twitter:image:src)["']/i,
  ];

  for (const re of metaPatterns) {
    const match = re.exec(html);
    if (match?.[1]) {
      try {
        const resolved = new URL(decodeHtmlEntities(match[1].trim()), baseUrl).toString();
        const valid = isAcceptableImageUrl(resolved);
        if (valid) return valid;
      } catch {
        // ignore invalid URL
      }
    }
  }
  return undefined;
}

export function extractFirstInlineImg(html: string, baseUrl: string): string | undefined {
  const regex = /<img\b[^>]*src=["']([^"']+)["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    try {
      const resolved = new URL(decodeHtmlEntities(match[1].trim()), baseUrl).toString();
      const valid = isAcceptableImageUrl(resolved);
      if (valid) return valid;
    } catch {
      // skip
    }
  }
  return undefined;
}

async function resolveXStatusImage(url: string): Promise<string | undefined> {
  const match = /\/([^/?#]+)\/status\/(\d+)/.exec(url);
  if (!match) return undefined;
  const apiUrl = `https://api.fxtwitter.com/${match[1]}/status/${match[2]}`;
  try {
    const data = await fetchJson<FxTwitterResponse>(apiUrl, { timeoutMs: 6_000, retries: 0 });
    const media = data.tweet?.media ?? data.tweet?.quote?.media;
    const photo = media?.photos?.[0]?.url;
    if (photo) {
      // Use medium size on pbs.twimg.com so desktop thumbnails stay fast & crisp
      const sized = photo.includes('pbs.twimg.com')
        ? photo.replace(/([?&])name=orig\b/, '$1name=medium')
        : photo;
      return isAcceptableImageUrl(sized);
    }
    const videoThumb = media?.videos?.[0]?.thumbnail_url;
    return isAcceptableImageUrl(videoThumb);
  } catch {
    return undefined;
  }
}

async function resolveArticleOgImage(url: string): Promise<string | undefined> {
  // Skip GitHub repos (their default OG cards are bright white text boxes) & HN self-posts
  if (/^https?:\/\/(?:github\.com|news\.ycombinator\.com|arxiv\.org)/i.test(url)) {
    return undefined;
  }
  try {
    const html = await fetchText(url, {
      timeoutMs: 5_500,
      retries: 0,
      headers: {
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    return extractHtmlImage(html.slice(0, 48_000), url);
  } catch {
    return undefined;
  }
}

// Track URLs already probed in this process so we never waste requests on text-only posts
const probedNoImage = new Set<string>();

export async function resolveImagesForSignals(
  items: SignalItem[],
  maxProbes = 20
): Promise<{ items: SignalItem[]; resolvedCount: number }> {
  const candidates = items
    .filter((it) => !it.imageUrl && !probedNoImage.has(it.url))
    .slice(0, maxProbes);

  if (candidates.length === 0) {
    return { items, resolvedCount: 0 };
  }

  const resolvedMap = new Map<string, string>();
  const concurrency = 5;

  for (let i = 0; i < candidates.length; i += concurrency) {
    const slice = candidates.slice(i, i + concurrency);
    await Promise.all(
      slice.map(async (item) => {
        const img = isXUrl(item.url)
          ? await resolveXStatusImage(item.url)
          : await resolveArticleOgImage(item.url);
        if (img) {
          resolvedMap.set(item.id, img);
        } else {
          probedNoImage.add(item.url);
        }
      })
    );
  }

  let resolvedCount = 0;
  const next = items.map((item) => {
    const img = resolvedMap.get(item.id);
    if (img) {
      resolvedCount++;
      return { ...item, imageUrl: img };
    }
    return item;
  });

  return { items: next, resolvedCount };
}
