import { setTimeout as delay } from 'node:timers/promises';
import type { CdpConnection } from './cdp.js';
import { extractTweetsFromGraphqlPayload, isTimelineGraphqlUrl } from './graphql.js';
import type { RawXTweet, XConfig } from './types.js';

// Serialized into the attached page. These functions must not capture Node values.
function inspectPage() {
  const account = document.querySelector<HTMLElement>('[data-testid="SideNav_AccountSwitcher_Button"]');
  const profile = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
  const lines = account?.innerText.split('\n').map(line => line.trim()).filter(Boolean);
  const name = lines?.find(line => !line.startsWith('@'));
  const handle = profile?.getAttribute('href')?.match(/^\/(\w{1,15})\/?$/)?.[1]
    ?? lines?.join(' ').match(/@(\w{1,15})\b/)?.[1];
  return {
    url: location.href, ready: document.readyState !== 'loading',
    account: !!(profile || account || document.querySelector('[data-testid="SideNav_NewTweet_Button"]')),
    handle: handle ? '@' + handle : undefined, displayName: name?.slice(0, 100),
  };
}

function selectTab(following: boolean): boolean {
  const tabs = Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]'));
  const tab = tabs.find(el => (following ? /^(following|正在关注|关注中|正在關注|跟隨中|フォロー中)$/i
    : /^(for you|推荐|為你推薦|おすすめ)$/i).test(el.innerText.trim()));
  if (!tab) return false;
  if (tab.getAttribute('aria-selected') !== 'true') {
    tab.click();
    return false;
  }
  return true;
}

function articleTweets(): RawXTweet[] {
  const result: RawXTweet[] = [];
  for (const article of Array.from(document.querySelectorAll<HTMLElement>('article[data-testid="tweet"]'))) {
    const time = article.querySelector('time');
    const status = time?.closest('a')?.getAttribute('href')?.match(/^\/(\w+)\/status\/(\d+)/);
    if (!status) continue;
    const [, authorHandle, id] = status;
    const text = article.querySelector<HTMLElement>('[data-testid="tweetText"]')?.innerText ?? '';
    const context = article.querySelector<HTMLElement>('[data-testid="socialContext"]')?.innerText ?? '';
    const metric = (selector: string) => {
      const element = article.querySelector<HTMLElement>(selector);
      const parts = (element?.innerText || element?.getAttribute('aria-label') || '')
        .replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*([KMB万萬亿億]?)/i);
      const units: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9, 万: 1e4, 萬: 1e4, 亿: 1e8, 億: 1e8 };
      return parts ? Math.round(Number(parts[1]) * (units[parts[2].toUpperCase()] ?? 1)) : 0;
    };
    const imageUrls = Array.from(article.querySelectorAll<HTMLImageElement>('[data-testid="tweetPhoto"] img'))
      .map(img => img.src).filter(url => url.startsWith('https://pbs.twimg.com/media/'));
    result.push({
      id, authorHandle, url: 'https://x.com/' + authorHandle + '/status/' + id, text,
      createdAt: time?.dateTime ?? '', imageUrls,
      likes: metric('[data-testid="like"], [data-testid="unlike"]'),
      retweets: metric('[data-testid="retweet"], [data-testid="unretweet"]'),
      replies: metric('[data-testid="reply"]'), views: metric('a[href$="/analytics"]'),
      bookmarks: metric('[data-testid="bookmark"], [data-testid="removeBookmark"]'),
      isRetweet: /reposted|retweeted|转帖|转推|轉推|リポスト/i.test(context),
      isReply: /^(Replying to |正在回复|回复 |回覆 |返信先:)/im.test(article.innerText),
      isAd: !!article.closest('[data-testid="placementTracking"]') || /^(Ad|Promoted|广告|廣告|プロモーション)$/im.test(article.innerText),
      externalUrl: article.querySelector<HTMLAnchorElement>('[data-testid="tweetText"] a[href^="https://t.co/"]')?.href,
    });
  }
  return result;
}

export type PageInfo = ReturnType<typeof inspectPage>;
export const EXPIRED = 'X session expired — please re-login';

export function onX(page: PageInfo): boolean {
  return /^https:\/\/(?:www\.)?x\.com\//.test(page.url);
}

export function loginPage(page: PageInfo): boolean {
  return onX(page) && /^\/(?:i\/flow\/login|login|account\/access)(?:\/|$)/.test(new URL(page.url).pathname);
}

export class XPage {
  private constructor(readonly client: CdpConnection, readonly sessionId: string) {}

  static async attach(client: CdpConnection): Promise<XPage> {
    const { targetInfos } = await client.send<{ targetInfos: { type: string; targetId: string }[] }>('Target.getTargets');
    const target = targetInfos.find(t => t.type === 'page');
    if (!target) throw new Error('Chrome did not open an X page');
    const { sessionId } = await client.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId: target.targetId, flatten: true,
    });
    const page = new XPage(client, sessionId);
    await page.send('Network.enable');
    return page;
  }

  send<T>(method: string, params?: Record<string, unknown>) {
    return this.client.send<T>(method, params, this.sessionId);
  }

  async evaluate<T>(expression: string): Promise<T> {
    const { result, exceptionDetails } = await this.send<{ result: { value: T }; exceptionDetails?: unknown }>(
      'Runtime.evaluate', { expression, returnByValue: true });
    if (exceptionDetails) throw new Error('X page evaluation failed');
    return result.value;
  }

  inspect() {
    return this.evaluate<PageInfo>(`(${inspectPage})()`);
  }

  async hasCookies(): Promise<boolean> {
    const { cookies } = await this.send<{ cookies: { name: string }[] }>('Network.getCookies', { urls: ['https://x.com/'] });
    return ['auth_token', 'ct0'].every(name => cookies.some(cookie => cookie.name === name));
  }

  async navigate(url: string): Promise<void> {
    const { errorText } = await this.send<{ errorText?: string }>('Page.navigate', { url });
    if (errorText) throw new Error('Could not load X in Chrome');
  }
}

export class TimelineCapture {
  private readonly requests = new Set<string>();
  private readonly pending = new Set<Promise<void>>();
  private readonly tweets: RawXTweet[] = [];
  private readonly unsubscribe: (() => void)[];

  constructor(private page: XPage, operation?: string) {
    const listen = (method: string, fn: (id: string, params: Record<string, unknown>) => void) =>
      page.client.onEvent('Network.' + method, (params, session) => {
        if (session === page.sessionId && typeof params.requestId === 'string') fn(params.requestId, params);
      });
    this.unsubscribe = [
      listen('responseReceived', (id, params) => {
        const response = params.response as { url?: string; status?: number } | undefined;
        if (!response?.url || !isTimelineGraphqlUrl(response.url)) return;
        if (operation && !new URL(response.url).pathname.replace(/\/$/, '').endsWith('/' + operation)) return;
        if (response.status === 200) this.requests.add(id);
      }),
      listen('loadingFailed', id => this.requests.delete(id)),
      listen('loadingFinished', id => {
        if (!this.requests.delete(id)) return;
        // Buffers may be evicted by Chrome. A missed body must not discard other responses.
        const task = this.readBody(id).catch(() => {}).finally(() => this.pending.delete(task));
        this.pending.add(task);
      }),
    ];
  }

  private async readBody(requestId: string): Promise<void> {
    const { body, base64Encoded } = await this.page.send<{ body: string; base64Encoded: boolean }>(
      'Network.getResponseBody', { requestId });
    const data = JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body);
    this.tweets.push(...extractTweetsFromGraphqlPayload(data));
  }

  stop(): void {
    for (const off of this.unsubscribe) off();
  }

  async collect(opts: XConfig, deadline: number): Promise<RawXTweet[]> {
    if (opts.tab && !opts.listUrl) {
      while (!await this.page.evaluate<boolean>(`(${selectTab})(${opts.tab === 'following'})`)) {
        if (loginPage(await this.page.inspect())) throw new Error(EXPIRED);
        if (Date.now() >= deadline) throw new Error(`Could not select X ${opts.tab} tab`);
        await delay(Math.min(300, Math.max(0, deadline - Date.now())));
      }
    }
    const fallback = new Map<string, RawXTweet>();
    const scrolls = Math.max(0, Math.floor(opts.maxScrolls ?? 3));
    for (let i = 0; i <= scrolls; i++) {
      if (i > 0) await this.page.evaluate('window.scrollBy({top: innerHeight * 1.6, behavior: "smooth"})');
      await delay(Math.min(1400, Math.max(0, deadline - Date.now())));
      // Virtualized articles disappear on scroll, so keep each viewport until CDP succeeds.
      if (!this.tweets.length) {
        const rows = await this.page.evaluate<RawXTweet[]>(`(${articleTweets})()`);
        for (const row of rows) fallback.set(row.id, row);
      }
      if (this.tweets.length >= 45 || Date.now() >= deadline) break;
    }
    this.stop();
    await Promise.all(this.pending);
    return this.tweets.length ? this.tweets : [...fallback.values()];
  }
}
