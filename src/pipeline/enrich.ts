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

const BATCH_SIZE = 16;

async function enrichBatch(
  batch: SignalItem[],
  llm: LlmConfig,
  apiKey: string
): Promise<Map<string, EnrichDecision>> {
  const payload = batch.map((item) => ({
    id: item.id,
    source: item.sourceLabel,
    title: item.title,
    summary: item.summary ?? '',
  }));

  const systemPrompt = [
    'You are a sharp tech editor for a minimalist pitch-black AI desktop feed.',
    'For each input item, produce:',
    '- keep: boolean (false only for spam, pure promo fluff, or zero-substance chatter)',
    '- titleZh: crisp 12-30 Simplified Chinese char headline; keep model/product/company/person names in English (e.g. Claude, DeepSeek, Qwen, METR, OpenAI)',
    '- summaryZh: ONE sharp, concrete Simplified Chinese sentence (22-46 chars) explaining what happened and why it matters; no filler phrases like "本文介绍了/文章讨论了/据悉"; do not repeat titleZh verbatim',
    'Return strict JSON object: {"results": [{"id": "...", "keep": true, "titleZh": "...", "summaryZh": "..."}]}',
  ].join('\n');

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
      timeoutMs: 45_000,
    }
  );

  const content = res.choices?.[0]?.message?.content;
  const byId = new Map<string, EnrichDecision>();
  if (!content) return byId;

  const parsed = JSON.parse(content) as { results?: EnrichDecision[] };
  for (const row of parsed.results ?? []) {
    if (row && typeof row.id === 'string') {
      byId.set(row.id, row);
    }
  }
  return byId;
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
    .filter((item) => !item.summaryZh)
    .slice(0, Math.max(1, llm.maxPerRefresh));

  if (pending.length === 0) {
    return { items, enrichedCount: 0, skippedReason: 'already enriched' };
  }

  const batches: SignalItem[][] = [];
  for (let i = 0; i < pending.length; i += BATCH_SIZE) {
    batches.push(pending.slice(i, i + BATCH_SIZE));
  }

  const mergedDecisions = new Map<string, EnrichDecision>();
  const errors: string[] = [];

  // Process up to 2 batches concurrently for fast initial fill
  for (let i = 0; i < batches.length; i += 2) {
    const slice = batches.slice(i, i + 2);
    const settled = await Promise.allSettled(slice.map((b) => enrichBatch(b, llm, apiKey)));
    for (const r of settled) {
      if (r.status === 'fulfilled') {
        for (const [k, v] of r.value.entries()) {
          mergedDecisions.set(k, v);
        }
      } else {
        errors.push(r.reason instanceof Error ? r.reason.message : String(r.reason));
      }
    }
  }

  let enrichedCount = 0;
  const filtered: SignalItem[] = [];
  for (const item of items) {
    const dec = mergedDecisions.get(item.id);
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
    }
    if (dec.summaryZh && dec.summaryZh.trim()) {
      next.summaryZh = dec.summaryZh.trim();
      enrichedCount++;
    }
    filtered.push(next);
  }

  return {
    items: filtered,
    enrichedCount,
    skippedReason: errors.length > 0 ? `partial error: ${errors[0]}` : undefined,
  };
}
