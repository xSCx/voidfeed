import type { SourceAdapter, SourceKind } from '../types.js';
import { AiNewsTwitterAdapter } from './ainews-twitter.js';
import { GitHubVelocityAdapter } from './github.js';
import { HackerNewsAdapter } from './hackernews.js';
import { HuggingFacePapersAdapter } from './huggingface.js';
import { CustomJsonAdapter } from './json.js';
import { RssAdapter } from './rss.js';

const REGISTRY: Record<SourceKind, SourceAdapter> = {
  'ainews-twitter': new AiNewsTwitterAdapter(),
  hackernews: new HackerNewsAdapter(),
  huggingface: new HuggingFacePapersAdapter(),
  github: new GitHubVelocityAdapter(),
  rss: new RssAdapter(),
  json: new CustomJsonAdapter(),
};

export function getSourceAdapter(kind: SourceKind): SourceAdapter {
  const adapter = REGISTRY[kind];
  if (!adapter) {
    throw new Error(`Unknown source adapter kind: ${String(kind)}`);
  }
  return adapter;
}

export function listSourceKinds(): SourceKind[] {
  return Object.keys(REGISTRY) as SourceKind[];
}
