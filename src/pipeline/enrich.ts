import type { LlmConfig, SignalItem } from '../types.js';
import { postJson } from '../utils/http.js';

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
}

interface EnrichDecision {
  id: string;
  keep?: boolean;
  titleZh?: string;
  summaryZh?: string;
}

export async function enrichSignalsWithLlm(
  items: SignalItem[],
  llm: LlmConfig
): Promise<{ items: SignalItem[]; enrichedCount: number; skippedReason?: string }> {
  if (!llm.enabled) {
    return { items, enrichedCount: 0, skippedReason: 'disabled' };
  }

  const apiKey = process.env[llm.apiKeyEnv];
  if (!apiKey) {
    return { items, enrichedCount: 0, skippedReason: `missing env ${llm.apiKeyEnv}` };
  }

  const pending = items
    .filter((item) => !item.titleZh)
    .slice(0, Math.max(1, llm.maxPerRefresh));

  if (pending.length === 0) {
    return { items, enrichedCount: 0, skippedReason: 'already enriched' };
  }

  const payload = pending.map((item) => ({
    id: item.id,
    source: item.sourceLabel,
    title: item.title,
    summary: item.summary ?? '',
  }));

  const systemPrompt = [
    'You are an editorial desk curator for a minimalist pitch-black AI desktop ticker.',
    'For each item, produce concise Simplified Chinese copy:',
    '- keep: boolean (false only for obvious spam, promo fluff, or zero-substance chatter)',
    '- titleZh: crisp 12-34 Chinese chars headline preserving model/product/author names in English',
    '- summaryZh: optional 0-48 Chinese chars single-line technical nuance (empty string if titleZh is sufficient)',
    'Return strict JSON object: {"results": [{"id": "...", "keep": true, "titleZh": "...", "summaryZh": "..."}]}',
  ].join('\n');

  try {
    const endpoint = `${llm.baseUrl.replace(/\/$/, '')}/chat/completions`;
    const res = await postJson<ChatCompletionResponse>(
      endpoint,
      {
        model: llm.model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: JSON.stringify(payload) },
        ],
      },
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        timeoutMs: 30_000,
      }
    );

    const content = res.choices?.[0]?.message?.content;
    if (!content) return { items, enrichedCount: 0, skippedReason: 'empty response' };

    const parsed = JSON.parse(content) as { results?: EnrichDecision[] };
    const byId = new Map<string, EnrichDecision>();
    for (const row of parsed.results ?? []) {
      if (row && typeof row.id === 'string') {
        byId.set(row.id, row);
      }
    }

    let enrichedCount = 0;
    const filtered: SignalItem[] = [];
    for (const item of items) {
      const dec = byId.get(item.id);
      if (!dec) {
        filtered.push(item);
        continue;
      }
      if (llm.filterNoise && dec.keep === false) {
        continue;
      }
      const next: SignalItem = { ...item };
      if (dec.titleZh && dec.titleZh.trim()) {
        next.titleZh = dec.titleZh.trim();
        enrichedCount++;
      }
      if (dec.summaryZh && dec.summaryZh.trim()) {
        next.summaryZh = dec.summaryZh.trim();
      }
      filtered.push(next);
    }

    return { items: filtered, enrichedCount };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { items, enrichedCount: 0, skippedReason: `error: ${msg}` };
  }
}
