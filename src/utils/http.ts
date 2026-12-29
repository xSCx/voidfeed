import { ProxyAgent, fetch as undiciFetch, type Dispatcher } from 'undici';

let cachedProxyUrl: string | undefined;
let cachedDispatcher: Dispatcher | undefined;

function resolveProxyUrl(targetUrl: string): string | undefined {
  const noProxy = process.env.NO_PROXY || process.env.no_proxy || '';
  if (noProxy) {
    try {
      const host = new URL(targetUrl).hostname.toLowerCase();
      const bypass = noProxy
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      for (const rule of bypass) {
        if (rule === '*') return undefined;
        if (rule.startsWith('.') && host.endsWith(rule)) return undefined;
        if (host === rule || host.endsWith(`.${rule}`)) return undefined;
      }
    } catch {
      // ignore malformed URL here
    }
  }

  const isHttps = targetUrl.startsWith('https://');
  const candidate = isHttps
    ? process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy
    : process.env.HTTP_PROXY || process.env.http_proxy;

  if (!candidate || candidate.startsWith('socks')) {
    return undefined;
  }
  return candidate;
}

function getDispatcher(targetUrl: string): Dispatcher | undefined {
  const proxyUrl = resolveProxyUrl(targetUrl);
  if (!proxyUrl) return undefined;
  if (proxyUrl !== cachedProxyUrl || !cachedDispatcher) {
    cachedProxyUrl = proxyUrl;
    cachedDispatcher = new ProxyAgent(proxyUrl);
  }
  return cachedDispatcher;
}

export interface HttpOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
  redirect?: 'follow' | 'error';
  maxBytes?: number;
  dispatcher?: Dispatcher;
}

export async function fetchText(url: string, opts: HttpOptions = {}): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const retries = opts.retries ?? 1;

  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await undiciFetch(url, {
        method: 'GET',
        redirect: opts.redirect ?? 'follow',
        signal: controller.signal,
        dispatcher: opts.dispatcher ?? getDispatcher(url),
        headers: {
          'User-Agent': 'voidfeed/0.2 (+https://github.com/xSCx/voidfeed)',
          Accept: 'application/json, application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
          ...opts.headers,
        },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      if (!opts.maxBytes) return await res.text();
      const chunks: Buffer[] = [];
      let size = 0;
      if (!res.body) return '';
      for await (const chunk of res.body) {
        size += chunk.byteLength;
        if (size > opts.maxBytes) throw new Error('Response too large');
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks).toString('utf8');
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export async function fetchJson<T>(url: string, opts: HttpOptions = {}): Promise<T> {
  const text = await fetchText(url, opts);
  return JSON.parse(text) as T;
}

export async function fetchBinary(
  url: string,
  opts: HttpOptions = {}
): Promise<{ buffer: Buffer; contentType: string }> {
  const timeoutMs = opts.timeoutMs ?? 12_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await undiciFetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      dispatcher: getDispatcher(url),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        ...opts.headers,
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const contentType = res.headers.get('content-type') || 'application/octet-stream';
    if (!contentType.toLowerCase().startsWith('image/')) {
      throw new Error(`Not an image: ${contentType}`);
    }
    const ab = await res.arrayBuffer();
    if (ab.byteLength > 5 * 1024 * 1024) {
      throw new Error('Image too large');
    }
    return { buffer: Buffer.from(ab), contentType };
  } finally {
    clearTimeout(timer);
  }
}

export async function postJson<T>(
  url: string,
  body: unknown,
  opts: HttpOptions = {}
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? 25_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await undiciFetch(url, {
      method: 'POST',
      redirect: opts.redirect ?? 'error',
      signal: controller.signal,
      dispatcher: getDispatcher(url),
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'voidfeed/0.2 (+https://github.com/xSCx/voidfeed)',
        ...opts.headers,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}
