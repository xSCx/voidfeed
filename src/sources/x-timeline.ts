import type { SignalItem } from '../types.js';
import { curateTweetsToSignals } from '../x/graphql.js';
import { defaultXSessionManager, EXPIRED, type XSessionManager } from '../x/session.js';
import type { XTimelineSourceConfig } from '../x/types.js';

export { defaultXSessionManager };
export type { XTimelineSourceConfig };

type Session = Pick<XSessionManager, 'getStatus' | 'fetchTimelineTweets'> & Partial<Pick<XSessionManager, 'hasProfile'>>;

export class XTimelineAdapter {
  readonly kind = 'x-timeline' as const;

  constructor(private readonly session?: Session) {}

  async fetch(config: XTimelineSourceConfig): Promise<SignalItem[]> {
    const { profileDir, stateFile, chromePath } = config;
    const manager = this.session ?? defaultXSessionManager({ profileDir, stateFile, chromePath });
    const status = manager.getStatus();
    if (status.loggingIn || (!status.loggedIn && (status.updatedAt || !manager.hasProfile?.()))) return [];
    const { tweets, loggedIn } = await manager.fetchTimelineTweets({
      tab: config.tab, listUrl: config.listUrl, maxScrolls: config.maxScrolls, timeoutMs: config.timeoutMs,
    });
    if (!loggedIn) {
      if (status.loggedIn && !manager.getStatus().loggingIn) throw new Error(EXPIRED);
      return [];
    }
    return curateTweetsToSignals(tweets, {
      sourceId: config.id, sourceLabel: config.label, weight: config.weight, limit: config.limit,
      minLikes: config.minLikes, keywords: config.keywords,
      includeReplies: config.includeReplies, includeRetweets: config.includeRetweets,
    });
  }
}
