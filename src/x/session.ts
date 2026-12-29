import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { findChromeExecutable, launchChromeCdp } from './cdp.js';
import { EXPIRED, loginPage, onX, TimelineCapture, XPage, type PageInfo } from './page.js';
import { defaultProfile, hasProfile, localPath, readState, removeSession, saveState } from './profile.js';
import type { RawXTweet, XAuthStatus, XConfig } from './types.js';

const HOME = 'https://x.com/home';
const LOGIN = 'https://x.com/i/flow/login';
export { EXPIRED };

export type TimelineOptions = Pick<XConfig, 'tab' | 'listUrl' | 'maxScrolls' | 'timeoutMs'>;
export interface TimelineResult {
  tweets: RawXTweet[];
  loggedIn: boolean;
  handle?: string;
}

interface ProfileLock {
  tail: Promise<void>;
  loggingIn: boolean;
}

const locks = new Map<string, ProfileLock>();
const managers = new Map<string, XSessionManager>();

function profilePath(config: XConfig): string {
  return localPath(config.profileDir ?? defaultProfile);
}

function timelineUrl(listUrl?: string): string {
  if (!listUrl) return HOME;
  const url = new URL(listUrl);
  if (url.origin !== 'https://x.com' || url.username || url.password || !/^\/i\/lists\/\d+\/?$/.test(url.pathname)) {
    throw new Error('Expected an X list URL like https://x.com/i/lists/123');
  }
  return url.origin + url.pathname;
}

export class XSessionManager extends EventEmitter {
  readonly profileDir: string;
  readonly stateFile: string;
  private readonly lock: ProfileLock;
  private lastError?: string;

  constructor(private readonly config: XConfig = {}, private readonly launch = launchChromeCdp) {
    super();
    this.profileDir = profilePath(config);
    const defaultState = !config.profileDir || this.profileDir === defaultProfile
      ? join(homedir(), '.voidfeed', 'x-state.json') : this.profileDir + '-state.json';
    this.stateFile = localPath(config.stateFile ?? defaultState);
    if (this.stateFile === this.profileDir) throw new Error('X stateFile must differ from profileDir');
    this.lock = locks.get(this.profileDir) ?? { tail: Promise.resolve(), loggingIn: false };
    locks.set(this.profileDir, this.lock);
  }

  hasProfile(): boolean {
    return hasProfile(this.profileDir);
  }

  getStatus(): XAuthStatus {
    const chromePath = findChromeExecutable(this.config.chromePath);
    const saved = this.hasProfile() ? readState(this.stateFile, this.profileDir) : undefined;
    return {
      loggedIn: false, ...saved, loggingIn: this.lock.loggingIn, chromeAvailable: !!chromePath,
      chromePath, profileDir: this.profileDir, lastError: this.lastError ?? saved?.lastError,
    };
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = this.lock.tail.then(task);
    this.lock.tail = result.then(() => {}, () => {});
    return result;
  }

  private async withPage<T>(headless: boolean, startUrl: string, timeoutMs: number,
    task: (page: XPage) => Promise<T>): Promise<T> {
    const chrome = await this.launch({
      chromePath: this.config.chromePath, profileDir: this.profileDir, headless, startUrl, timeoutMs,
    });
    try {
      return await task(await XPage.attach(chrome.client));
    } finally {
      await chrome.close();
    }
  }

  private save(info?: PageInfo, error?: string): XAuthStatus {
    this.lastError = error;
    saveState(this.stateFile, this.profileDir, {
      loggedIn: !!info, handle: info?.handle, displayName: info?.displayName,
      updatedAt: new Date().toISOString(), lastError: error,
    });
    const status = this.getStatus();
    this.emit('status', status);
    return status;
  }

  private login(task: () => Promise<PageInfo>): Promise<XAuthStatus> {
    if (this.lock.loggingIn) return Promise.resolve(this.getStatus());
    this.lock.loggingIn = true;
    return this.exclusive(async () => {
      try {
        this.emit('status', this.getStatus());
        const info = await task();
        this.lock.loggingIn = false;
        const status = this.save(info);
        this.emit('login', status);
        return status;
      } catch (error) {
        this.lock.loggingIn = false;
        this.lastError = error instanceof Error ? error.message : 'X login failed';
        this.emit('status', this.getStatus());
        throw error;
      }
    });
  }

  startInteractiveLogin(opts: { timeoutMs?: number } = {}): Promise<XAuthStatus> {
    const timeout = opts.timeoutMs ?? this.config.timeoutMs ?? 300_000;
    return this.login(() => this.withPage(false, this.getStatus().loggedIn ? HOME : LOGIN, timeout, async page => {
      const deadline = Date.now() + timeout;
      let cookies = false;
      while (Date.now() < deadline) {
        try {
          cookies = await page.hasCookies();
          if (cookies) {
            const info = await page.inspect();
            if (onX(info) && !loginPage(info) && !info.url.includes('/i/flow/') && info.ready) {
              if (info.handle || Date.now() + 800 >= deadline) return info;
              await delay(800);
              const settled = await page.inspect();
              if (onX(settled) && !loginPage(settled) && !settled.url.includes('/i/flow/')) return settled;
            }
          }
        } catch (error) {
          // Navigation can destroy a Runtime context. A user may also close the window after login.
          if (error instanceof Error && error.message.includes('Chrome disconnected')) {
            if (cookies) return { url: HOME, account: false, ready: true, handle: undefined, displayName: undefined };
            throw new Error('X login window closed before sign-in');
          }
          if (!(error instanceof Error && error.message.startsWith('CDP Runtime.evaluate'))) throw error;
        }
        await delay(Math.min(500, Math.max(0, deadline - Date.now())));
      }
      throw new Error('X login timed out');
    }));
  }

  private async verify(page: XPage, deadline: number): Promise<PageInfo> {
    while (Date.now() < deadline) {
      const info = await page.inspect().catch(error => {
        if (error instanceof Error && error.message.startsWith('CDP Runtime.evaluate')) return undefined;
        throw error;
      });
      if (info && loginPage(info)) throw new Error(EXPIRED);
      if (info && onX(info) && info.ready && info.account) {
        if (!await page.hasCookies()) throw new Error(EXPIRED);
        return info;
      }
      await delay(Math.min(300, Math.max(0, deadline - Date.now())));
    }
    throw new Error('Timed out verifying X session');
  }

  importCookies({ authToken, ct0 }: { authToken: string; ct0: string }): Promise<XAuthStatus> {
    if (!authToken?.trim() || !ct0?.trim()) return Promise.reject(new Error('Both X cookies are required'));
    const timeout = this.config.timeoutMs ?? 30_000;
    return this.login(async () => {
      let changed = false;
      try {
        return await this.withPage(true, 'about:blank', timeout, async page => {
          for (const [name, value] of [['auth_token', authToken], ['ct0', ct0]]) {
            const { success } = await page.send<{ success: boolean }>('Network.setCookie', {
              name, value, domain: '.x.com', path: '/', secure: true, httpOnly: name === 'auth_token',
              expires: Math.floor(Date.now() / 1000) + 365 * 86400,
            });
            if (!success) throw new Error('Unable to set X session cookie');
            changed = true;
          }
          await page.navigate(HOME);
          return this.verify(page, Date.now() + timeout);
        });
      } catch (error) {
        if (changed) this.save(undefined, 'X cookie verification failed');
        throw error;
      }
    });
  }

  logout(): Promise<XAuthStatus> {
    return this.exclusive(async () => {
      removeSession(this.profileDir, this.stateFile);
      this.lastError = undefined;
      const status = this.getStatus();
      this.emit('status', status);
      return status;
    });
  }

  async fetchTimelineTweets(opts: TimelineOptions = {}): Promise<TimelineResult> {
    if (this.lock.loggingIn) return { tweets: [], loggedIn: this.getStatus().loggedIn };
    return this.exclusive(async () => {
      const previous = this.getStatus();
      if (!this.hasProfile() || (!previous.loggedIn && previous.updatedAt)) return { tweets: [], loggedIn: false };
      const listUrl = opts.listUrl ?? this.config.listUrl;
      const tab = opts.tab ?? this.config.tab;
      const url = timelineUrl(listUrl);
      const timeout = opts.timeoutMs ?? this.config.timeoutMs ?? 30_000;
      const operation = listUrl ? 'ListLatestTweetsTimeline'
        : tab === 'following' ? 'HomeLatestTimeline' : tab === 'for-you' ? 'HomeTimeline' : undefined;
      try {
        const { info, tweets } = await this.withPage(true, 'about:blank', timeout, async page => {
          const capture = new TimelineCapture(page, operation);
          try {
            const deadline = Date.now() + timeout;
            await page.navigate(url);
            const info = await this.verify(page, deadline);
            const tweets = await capture.collect({ tab, listUrl, maxScrolls: opts.maxScrolls ?? this.config.maxScrolls }, deadline);
            if (loginPage(await page.inspect())) throw new Error(EXPIRED);
            return { info, tweets };
          } finally {
            capture.stop();
          }
        });
        info.handle ??= previous.handle;
        info.displayName ??= previous.displayName;
        this.save(info);
        return { tweets, loggedIn: true, handle: info.handle };
      } catch (error) {
        if (error instanceof Error && error.message === EXPIRED) {
          this.save(undefined, EXPIRED);
          if (!previous.loggedIn) return { tweets: [], loggedIn: false };
        }
        throw error;
      }
    });
  }
}

export function defaultXSessionManager(config: XConfig = {}): XSessionManager {
  const key = profilePath(config);
  let manager = managers.get(key);
  if (!manager) {
    manager = new XSessionManager(config);
    managers.set(key, manager);
  }
  return manager;
}
