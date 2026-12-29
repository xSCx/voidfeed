import type { SourceConfig } from '../types.js';
import { stripHtml } from '../utils/text.js';
import type { ParsedFeedEntry } from '../utils/xml.js';

// Use first-party, dated listings for publishers without an official RSS endpoint.
export function publisherEntries(html: string, format: 'anthropic' | 'deepseek'): ParsedFeedEntry[] {
  const entries: ParsedFeedEntry[] = [];
  if (format === 'anthropic') {
    for (const row of html.matchAll(/<li\b[^>]*\bdata-listing-row[^>]*>([\s\S]*?)<\/li>/gi)) {
      const link = row[1].match(/href="(\/news\/[\w-]+)"/)?.[1];
      const date = row[1].match(/<time[^>]*>([^<]+)<\/time>/i)?.[1];
      const title = row[1].match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)?.[1];
      const summary = row[1].match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? '';
      if (!date || !link || !title) continue;
      const publishedAt = date + ' 00:00:00 GMT';
      if (!Number.isFinite(Date.parse(publishedAt))) continue;
      entries.push({ title: stripHtml(title), summary, publishedAt, link: 'https://www.anthropic.com' + link, contentHtml: '' });
    }
  } else {
    for (const row of html.matchAll(/<h2\b[^>]*id="date-(\d{4}-\d{2}-\d{2})"[^>]*>([\s\S]*?)(?=<h2\b|<\/article>)/gi)) {
      const title = row[2].match(/<h3\b[^>]*>([^<]+)/i)?.[1];
      const summary = row[2].match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? '';
      if (!title || !Number.isFinite(Date.parse(row[1]))) continue;
      entries.push({ title, summary, publishedAt: row[1], link: 'https://api-docs.deepseek.com/updates/#date-' + row[1], contentHtml: '' });
    }
  }
  return entries;
}

function feed(id: string, label: string, url: string, limit: number, weight: number,
  options: Partial<SourceConfig> = {}): SourceConfig {
  return { id, type: 'rss', label, url, limit, weight, ...options };
}

const official = { firstParty: true };
const release = (product: string) => ({ ...official, releaseProduct: product });
const ai = ['AI', 'LLM', 'MCP', 'agent', 'inference', 'GPU', 'language model'];

export const PUBLISHERS: SourceConfig[] = [
  feed('openai-news', 'OPENAI', 'https://openai.com/news/rss.xml', 4, 1.33, official),
  feed('anthropic-news', 'ANTHROPIC', 'https://www.anthropic.com/news', 4, 1.33, { ...official, listing: 'anthropic' }),
  feed('deepmind', 'DEEPMIND', 'https://deepmind.google/blog/rss.xml', 4, 1.33, official),
  feed('deepseek', 'DEEPSEEK', 'https://api-docs.deepseek.com/updates/', 3, 1.33, { ...official, listing: 'deepseek' }),
  feed('claude-blog', 'CLAUDE', 'https://claude.com/blog/rss.xml', 3, 1.22, official),
  feed('hf-blog', 'HF BLOG', 'https://huggingface.co/blog/feed.xml', 3, 1.18, official),
  feed('codex', 'CODEX', 'https://developers.openai.com/codex/changelog/rss.xml', 3, 1.32, official),
  feed('claude-code', 'CLAUDE CODE', 'https://github.com/anthropics/claude-code/releases.atom', 2, 1.27, release('Claude Code')),
  feed('cursor', 'CURSOR', 'https://cursor.com/changelog/rss.xml', 3, 1.26, official),
  feed('gemini-cli', 'GEMINI CLI', 'https://github.com/google-gemini/gemini-cli/releases.atom', 2, 1.22, release('Gemini CLI')),
  feed('opencode', 'OPENCODE', 'https://github.com/anomalyco/opencode/releases.atom', 2, 1.17, release('OpenCode')),
  feed('ollama', 'OLLAMA', 'https://github.com/ollama/ollama/releases.atom', 2, 1.16, release('Ollama')),
  feed('copilot', 'COPILOT', 'https://github.blog/changelog/feed/', 3, 1.20, { ...official, keywords: ['copilot'] }),
  feed('vercel', 'VERCEL', 'https://vercel.com/atom', 3, 1.15, { ...official, keywords: ai }),
  feed('cloudflare', 'CLOUDFLARE', 'https://blog.cloudflare.com/rss/', 2, 1.12, { ...official, keywords: ai }),
  feed('karpathy', 'KARPATHY', 'https://karpathy.bearblog.dev/feed/', 2, 1.25),
  feed('armin', 'ARMIN', 'https://lucumr.pocoo.org/feed.atom', 2, 1.15, { keywords: ai }),
  feed('raschka', 'RASCHKA', 'https://magazine.sebastianraschka.com/feed', 2, 1.17),
  feed('interconnects', 'INTERCONNECTS', 'https://www.interconnects.ai/feed', 2, 1.18),
  feed('qbit', '量子位', 'https://www.qbitai.com/feed', 5, 1.02, { poolLimit: 3 }),
  feed('techcrunch-ai', 'TC AI', 'https://techcrunch.com/category/artificial-intelligence/feed/', 5, 1.03, { poolLimit: 3, keywords: [...ai, 'Anthropic', 'ChatGPT', 'Gemini', 'OpenAI', 'Claude', 'inference', 'chip'] }),
];
