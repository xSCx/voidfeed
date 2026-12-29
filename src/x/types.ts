import type { SourceConfig } from '../types.js';

export interface XConfig {
  mode?: 'extension' | 'isolated';
  enabled?: boolean;
  profileDir?: string;
  stateFile?: string;
  chromePath?: string;
  tab?: 'following' | 'for-you';
  listUrl?: string;
  minLikes?: number;
  includeReplies?: boolean;
  includeRetweets?: boolean;
  maxScrolls?: number;
  timeoutMs?: number;
}

export interface XAuthStatus {
  loggedIn: boolean;
  loggingIn: boolean;
  handle?: string;
  displayName?: string;
  chromeAvailable: boolean;
  chromePath?: string;
  profileDir: string;
  updatedAt?: string;
  lastError?: string;
}

export interface RawXTweet {
  id: string;
  url: string;
  authorHandle: string;
  authorName?: string;
  text: string;
  createdAt: string;
  likes: number;
  retweets: number;
  replies: number;
  bookmarks: number;
  views?: number;
  imageUrls: string[];
  isRetweet: boolean;
  isReply: boolean;
  isAd: boolean;
  quotedText?: string;
  quotedAuthor?: string;
  externalUrl?: string;
}

// Accept the existing source registry's config as well as the new literal kind.
export type XTimelineSourceConfig = Omit<SourceConfig, 'type'> & XConfig & {
  type: SourceConfig['type'] | 'x-timeline';
};
