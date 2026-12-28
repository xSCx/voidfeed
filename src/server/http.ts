import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FeedEngine } from '../pipeline/engine.js';
import type { FeedSnapshot, VoidfeedConfig } from '../types.js';
import { fetchBinary } from '../utils/http.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../../public');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > 64 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf-8').trim();
        resolve((text ? JSON.parse(text) : {}) as T);
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function serveStaticFile(res: http.ServerResponse, relPath: string): void {
  const safePath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(fullPath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(fullPath).pipe(res);
}

export function createVoidfeedServer(engine: FeedEngine, config: VoidfeedConfig): http.Server {
  const sseClients = new Set<http.ServerResponse>();
  const imageCache = new Map<string, { buffer: Buffer; contentType: string }>();
  const imageInFlight = new Map<string, Promise<{ buffer: Buffer; contentType: string }>>();
  const MAX_IMAGE_CACHE = 64;

  const loadImageCached = (targetUrl: string): Promise<{ buffer: Buffer; contentType: string }> => {
    const cached = imageCache.get(targetUrl);
    if (cached) return Promise.resolve(cached);
    const pending = imageInFlight.get(targetUrl);
    if (pending) return pending;

    const promise = fetchBinary(targetUrl)
      .then((img) => {
        if (imageCache.size >= MAX_IMAGE_CACHE) {
          const oldestKey = imageCache.keys().next().value;
          if (oldestKey) imageCache.delete(oldestKey);
        }
        imageCache.set(targetUrl, img);
        return img;
      })
      .finally(() => {
        imageInFlight.delete(targetUrl);
      });

    imageInFlight.set(targetUrl, promise);
    return promise;
  };

  const warmTopImages = (snapshot: FeedSnapshot) => {
    if (!config.display.showImages) return;
    const urls = [...new Set(snapshot.items.map((it) => it.imageUrl).filter(Boolean) as string[])].slice(0, 20);
    void Promise.allSettled(urls.map((u) => loadImageCached(u)));
  };

  const onUpdate = (snapshot: FeedSnapshot) => {
    warmTopImages(snapshot);
    const payload = `event: update\ndata: ${JSON.stringify({
      version: snapshot.version,
      updatedAt: snapshot.updatedAt,
      count: snapshot.items.length,
    })}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  engine.on('update', onUpdate);
  warmTopImages(engine.getSnapshot());

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    const pathname = reqUrl.pathname;

    if (pathname === '/api/health') {
      const snap = engine.getSnapshot();
      sendJson(res, 200, {
        ok: true,
        refreshing: engine.isRefreshing(),
        version: snap.version,
        updatedAt: snap.updatedAt,
        itemCount: snap.items.length,
        sources: snap.sources,
      });
      return;
    }

    if (pathname === '/api/feed') {
      const snap = engine.getSnapshot();
      const sourceFilter = reqUrl.searchParams.get('source');
      const query = reqUrl.searchParams.get('q')?.trim().toLowerCase();
      const includeDismissed = reqUrl.searchParams.get('includeDismissed') === '1';

      let items = includeDismissed
        ? snap.items.map((it) => ({ ...it, dismissed: engine.isDismissed(it.id) }))
        : engine.getVisibleItems();

      if (sourceFilter && sourceFilter !== 'all') {
        items = items.filter(
          (it) =>
            it.sourceId === sourceFilter ||
            it.sourceLabel.toLowerCase() === sourceFilter.toLowerCase()
        );
      }
      if (query) {
        items = items.filter((it) => {
          const hay = `${it.title} ${it.summary ?? ''} ${it.titleZh ?? ''} ${it.summaryZh ?? ''} ${it.author ?? ''} ${it.sourceLabel} ${it.tags.join(' ')}`.toLowerCase();
          return hay.includes(query);
        });
      }

      sendJson(res, 200, {
        version: snap.version,
        updatedAt: snap.updatedAt,
        refreshing: engine.isRefreshing(),
        display: config.display,
        totalCount: snap.items.length,
        dismissedCount: engine.getDismissedCount(),
        items,
        sources: snap.sources,
      });
      return;
    }

    if (pathname === '/api/dismiss' && req.method === 'POST') {
      void readJsonBody<{ id?: string; ids?: string[] }>(req)
        .then((body) => {
          const ids = Array.isArray(body.ids) ? body.ids : body.id ? [body.id] : [];
          const changed = engine.dismiss(ids);
          sendJson(res, 200, {
            ok: true,
            changed,
            remaining: engine.getVisibleItems().length,
            dismissedCount: engine.getDismissedCount(),
          });
        })
        .catch((err) => {
          sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        });
      return;
    }

    if (pathname === '/api/restore' && req.method === 'POST') {
      void readJsonBody<{ id?: string; ids?: string[] }>(req)
        .then((body) => {
          const ids = Array.isArray(body.ids) ? body.ids : body.id ? [body.id] : undefined;
          const changed = engine.restore(ids);
          sendJson(res, 200, {
            ok: true,
            changed,
            remaining: engine.getVisibleItems().length,
            dismissedCount: engine.getDismissedCount(),
          });
        })
        .catch((err) => {
          sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        });
      return;
    }

    if (pathname === '/api/image') {
      const targetUrl = reqUrl.searchParams.get('url');
      const allowed = targetUrl && engine.getSnapshot().items.some((it) => it.imageUrl === targetUrl);
      if (!targetUrl || !allowed) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Image not in current feed');
        return;
      }

      void loadImageCached(targetUrl)
        .then((img) => {
          res.writeHead(200, {
            'Content-Type': img.contentType,
            'Cache-Control': 'public, max-age=3600',
          });
          res.end(img.buffer);
        })
        .catch(() => {
          res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Failed to load image');
        });
      return;
    }

    if (pathname === '/api/refresh' && (req.method === 'POST' || req.method === 'GET')) {
      void engine
        .refresh('http-api')
        .then((snap) => {
          sendJson(res, 200, {
            ok: true,
            version: snap.version,
            updatedAt: snap.updatedAt,
            itemCount: snap.items.length,
            sources: snap.sources,
          });
        })
        .catch((err) => {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      return;
    }

    if (pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ version: engine.getSnapshot().version })}\n\n`);
      sseClients.add(res);

      const keepAlive = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(keepAlive);
          sseClients.delete(res);
        }
      }, 25_000);
      keepAlive.unref?.();

      req.on('close', () => {
        clearInterval(keepAlive);
        sseClients.delete(res);
      });
      return;
    }

    if (pathname === '/' || pathname === '/index.html') {
      serveStaticFile(res, 'index.html');
      return;
    }

    if (pathname === '/archive' || pathname === '/archive.html') {
      serveStaticFile(res, 'archive.html');
      return;
    }

    serveStaticFile(res, pathname.replace(/^\/+/, ''));
  });

  server.on('close', () => {
    engine.off('update', onUpdate);
    for (const client of sseClients) {
      client.end();
    }
    sseClients.clear();
  });

  return server;
}
