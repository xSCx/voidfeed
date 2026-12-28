import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FeedEngine } from '../pipeline/engine.js';
import type { FeedSnapshot, VoidfeedConfig } from '../types.js';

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

  const onUpdate = (snapshot: FeedSnapshot) => {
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
      let items = snap.items;

      if (sourceFilter && sourceFilter !== 'all') {
        items = items.filter(
          (it) =>
            it.sourceId === sourceFilter ||
            it.sourceLabel.toLowerCase() === sourceFilter.toLowerCase()
        );
      }
      if (query) {
        items = items.filter((it) => {
          const hay = `${it.title} ${it.summary ?? ''} ${it.titleZh ?? ''} ${it.author ?? ''} ${it.sourceLabel} ${it.tags.join(' ')}`.toLowerCase();
          return hay.includes(query);
        });
      }

      sendJson(res, 200, {
        version: snap.version,
        updatedAt: snap.updatedAt,
        refreshing: engine.isRefreshing(),
        display: config.display,
        items,
        sources: snap.sources,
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
