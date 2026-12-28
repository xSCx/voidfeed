import { isAcceptableImageUrl } from '../pipeline/media.js';
import type { SignalItem, SourceAdapter, SourceConfig } from '../types.js';
import { fetchJson } from '../utils/http.js';
import {
  cleanSignalText,
  inferTags,
  parseIsoDate,
  stableId,
  truncateText,
} from '../utils/text.js';

interface HfPaperEntry {
  title?: string;
  summary?: string;
  publishedAt?: string;
  thumbnail?: string;
  mediaUrls?: string[];
  organization?: { fullname?: string; name?: string };
  paper?: {
    id?: string;
    title?: string;
    summary?: string;
    ai_summary?: string;
    mediaUrls?: string[];
    upvotes?: number;
    publishedAt?: string;
    submittedOnDailyAt?: string;
    organization?: { fullname?: string; name?: string };
  };
}

export class HuggingFacePapersAdapter implements SourceAdapter {
  readonly kind = 'huggingface' as const;

  async fetch(config: SourceConfig): Promise<SignalItem[]> {
    const limit = config.limit ?? 8;
    const minUpvotes = config.minPoints ?? 10;
    const weight = config.weight ?? 1.0;

    const endpoint = config.url ?? 'https://huggingface.co/api/daily_papers?limit=30';
    const raw = await fetchJson<HfPaperEntry[]>(endpoint);
    const now = new Date().toISOString();

    const sorted = [...(raw ?? [])].sort(
      (a, b) => (b.paper?.upvotes ?? 0) - (a.paper?.upvotes ?? 0)
    );

    const items: SignalItem[] = [];
    for (const entry of sorted) {
      const paperId = entry.paper?.id;
      const title = cleanSignalText(entry.title ?? entry.paper?.title ?? '');
      if (!paperId || !title) continue;

      const upvotes = entry.paper?.upvotes ?? 0;
      if (upvotes < minUpvotes && items.length >= 3) continue;

      const rawSummary = cleanSignalText(
        entry.paper?.ai_summary ?? entry.summary ?? entry.paper?.summary ?? ''
      );
      const firstSentence = /^(.{24,200}?[.!?])(?:\s|$)/.exec(rawSummary);
      const summary = truncateText(firstSentence ? firstSentence[1] : rawSummary, 165);

      const org =
        entry.organization?.fullname ??
        entry.organization?.name ??
        entry.paper?.organization?.fullname ??
        entry.paper?.organization?.name;

      const score = Math.min(
        100,
        Math.round(Math.min(92, 48 + Math.log10(Math.max(5, upvotes + 5)) * 24) * weight)
      );

      const allMedia = [...(entry.mediaUrls ?? []), ...(entry.paper?.mediaUrls ?? [])];
      const staticMedia = allMedia.find((u) => /\.(?:png|jpe?g|webp|gif)(?:\?|$)/i.test(u));
      const imageUrl = isAcceptableImageUrl(staticMedia ?? entry.thumbnail);

      items.push({
        id: stableId([config.id, paperId]),
        sourceId: config.id,
        sourceLabel: config.label,
        title: truncateText(title, 125),
        summary: summary || undefined,
        author: org ? `${org} · ▲${upvotes}` : `▲${upvotes}`,
        url: `https://huggingface.co/papers/${paperId}`,
        discussionUrl: `https://arxiv.org/abs/${paperId}`,
        imageUrl,
        publishedAt: parseIsoDate(entry.paper?.submittedOnDailyAt ?? entry.publishedAt ?? entry.paper?.publishedAt),
        fetchedAt: now,
        score,
        hot: upvotes >= 45,
        tags: inferTags(`${title} ${summary}`, ['PAPER']),
      });

      if (items.length >= limit) break;
    }

    return items;
  }
}
