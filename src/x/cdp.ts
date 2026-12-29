import { spawn } from 'node:child_process';
import { constants, accessSync, statSync } from 'node:fs';
import { prepareProfile } from './profile.js';

export function findChromeExecutable(configuredPath?: string): string | undefined {
  return [
    configuredPath,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Arc.app/Contents/MacOS/Arc',
  ].find(candidate => {
    if (!candidate) return false;
    try {
      accessSync(candidate, constants.X_OK);
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
}

type Params = Record<string, unknown>;
type Listener = (params: Params, sessionId?: string) => void;
export interface CdpConnection {
  send<T = Params>(method: string, params?: Params, sessionId?: string): Promise<T>;
  onEvent(method: string, handler: Listener): () => void;
  close(): void;
}

function timed<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export class CdpClient implements CdpConnection {
  private sequence = 0;
  private readonly pending = new Map<number, {
    resolve: (value: unknown) => void;
    reject: (err: Error) => void;
    method: string;
  }>();
  private readonly listeners = new Map<string, Set<Listener>>();

  private constructor(private socket: WebSocket, private timeoutMs: number) {
    socket.addEventListener('message', event => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg?.id != null) {
        const call = this.pending.get(msg.id);
        if (!call) return;
        // Protocol errors may echo cookie arguments. Keep only the method and code.
        if (msg.error) call.reject(new Error(`CDP ${call.method} failed (${msg.error.code})`));
        else call.resolve(msg.result);
      } else if (msg?.method) {
        this.listeners.get(msg.method)?.forEach(fn => fn(msg.params ?? {}, msg.sessionId));
      }
    });
    socket.addEventListener('close', () => this.disconnect());
    socket.addEventListener('error', () => this.disconnect());
  }

  static async connect(url: string, timeoutMs = 10_000): Promise<CdpClient> {
    if (typeof globalThis.WebSocket !== 'function') throw new Error('X requires Node.js 22+ with WebSocket');
    if (!/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/[\w/-]+$/.test(url)) throw new Error('Invalid local CDP address');
    const socket = new WebSocket(url);
    const client = new CdpClient(socket, timeoutMs);
    try {
      await timed(new Promise<void>((resolve, reject) => {
        socket.addEventListener('open', () => resolve(), { once: true });
        socket.addEventListener('error', () => reject(new Error('Chrome connection failed')), { once: true });
      }), timeoutMs, 'Chrome connection');
      return client;
    } catch (error) {
      client.close();
      throw error;
    }
  }

  async send<T = Params>(method: string, params: Params = {}, sessionId?: string): Promise<T> {
    if (this.socket.readyState !== WebSocket.OPEN) throw new Error('Chrome disconnected');
    const id = ++this.sequence;
    try {
      return await timed(new Promise<T>((resolve, reject) => {
        this.pending.set(id, { method, resolve: value => resolve(value as T), reject });
        this.socket.send(JSON.stringify({ id, method, params, sessionId }));
      }), this.timeoutMs, method);
    } finally {
      this.pending.delete(id);
    }
  }

  onEvent(method: string, handler: Listener): () => void {
    const group = this.listeners.get(method) ?? new Set<Listener>();
    group.add(handler);
    this.listeners.set(method, group);
    return () => group.delete(handler);
  }

  private disconnect(): void {
    this.pending.forEach(call => call.reject(new Error('Chrome disconnected')));
    this.pending.clear();
    this.listeners.clear();
  }

  close(): void {
    this.disconnect();
    this.socket.close();
  }
}

export interface ChromeOptions {
  chromePath?: string;
  profileDir: string;
  headless: boolean;
  startUrl: string;
  proxyUrl?: string;
  timeoutMs?: number;
}

export interface ChromeCdp {
  client: CdpConnection;
  close(): Promise<void>;
}

export async function launchChromeCdp(opts: ChromeOptions): Promise<ChromeCdp> {
  if (opts.startUrl !== 'about:blank' && !/^https:\/\/(?:www\.)?x\.com\//.test(opts.startUrl)) {
    throw new Error('Invalid X start URL');
  }
  const chrome = findChromeExecutable(opts.chromePath);
  if (!chrome) throw new Error('Chrome not found. Configure chromePath for X.');
  const proxy = opts.proxyUrl ?? (process.env.HTTPS_PROXY || process.env.https_proxy
    || process.env.HTTP_PROXY || process.env.http_proxy);
  if (proxy && proxy.includes('@')) throw new Error('Chrome requires a proxy URL without credentials');
  const profile = prepareProfile(opts.profileDir);
  const timeout = Math.min(opts.timeoutMs ?? 15_000, 15_000);
  const child = spawn(chrome, [
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--use-mock-keychain', '--password-store=basic', '--disable-sync',
    ...(opts.headless ? ['--headless=new', '--disable-gpu'] : []),
    ...(proxy ? [`--proxy-server=${proxy}`] : []), opts.startUrl,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  let client: CdpClient | undefined;
  let finished = false;
  const exited = new Promise<void>(resolve => {
    const done = () => { finished = true; resolve(); };
    child.once('exit', done);
    child.once('error', () => { if (!child.pid) done(); });
  });

  async function close(): Promise<void> {
    if (client) {
      if (!finished) await timed(client.send('Browser.close'), 1000, 'Browser.close').catch(() => {});
      client.close();
    }
    for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
      if (!finished) await timed(exited, 1500, 'Chrome shutdown').catch(() => {});
      if (finished) return;
      child.kill(signal);
    }
    await timed(exited, 3000, 'Chrome shutdown');
  }

  try {
    const address = await timed(new Promise<string>((resolve, reject) => {
      let tail = '';
      child.stderr.setEncoding('utf8');
      const onData = (chunk: string) => {
        tail = (tail + chunk).slice(-8192);
        const match = /DevTools listening on (ws:\/\/\S+)\s/.exec(tail);
        if (match) {
          child.stderr.off('data', onData);
          child.stderr.resume();
          resolve(match[1]);
        }
      };
      child.stderr.on('data', onData);
      exited.then(() => reject(new Error('Chrome exited before CDP was ready')));
    }), timeout, 'Chrome startup');
    client = await CdpClient.connect(address, Math.min(timeout, 10_000));
    return { client, close };
  } catch (error) {
    await close();
    throw error;
  }
}
