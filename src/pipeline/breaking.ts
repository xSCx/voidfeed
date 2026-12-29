import type { SignalItem } from '../types.js';

const MAJOR_LAB_OR_MODEL_RE =
  /\b(openai|anthropic|deepmind|google\s+ai|deepseek|qwen|meta\s+ai|xai|mistral|gpt-?\d(?:\.\d)?|o[345]\b|claude\s*\d(?:\.\d)?|claude\s+(?:opus|sonnet)\s*\d|gemini\s*\d(?:\.\d)?|deepseek-?[rv]\d|qwen\s*\d(?:\.\d)?|llama\s*\d|grok\s*\d|sora\s*\d|veo\s*\d)\b/i;

const MAJOR_EVENT_RE =
  /\b(releases?|released|launches?|launched|announces?|announced|introduces?|introduced|unveils?|open-?sources?|open\s+weights?|acquires?|acquired|acquisition|ipo|raises?\s+\$\d+b|outage|breach|trojan|backdoor|shutdown|resigns?)\b|(发布|开源|推出|收购|重大更新|正式上线|植入木马|安全漏洞|全网)/i;

const VIRAL_HN_RE = /(\d{3,4})\s*(?:points|pts|分)/i;
const VIRAL_X_RE = /(\d{4,6})\s*(?:likes|赞)/i;

export interface BreakingSelectionOptions {
  maxItems?: number;
  maxAgeHours?: number;
  nowMs?: number;
}

export interface BreakingDecision {
  isBreaking: boolean;
  reason?: string;
  priority: number;
}

function isFresh(item: SignalItem, nowMs: number, maxAgeHours: number): boolean {
  const ts = Date.parse(item.publishedAt);
  if (Number.isNaN(ts)) return false;
  const ageHours = (nowMs - ts) / 3_600_000;
  return ageHours >= -6 && ageHours <= maxAgeHours;
}

function extractViralPoints(text: string): number {
  const m = VIRAL_HN_RE.exec(text);
  return m ? Number.parseInt(m[1], 10) : 0;
}

function extractViralLikes(text: string): number {
  const m = VIRAL_X_RE.exec(text);
  return m ? Number.parseInt(m[1], 10) : 0;
}

export function evaluateBreaking(
  item: SignalItem,
  nowMs = Date.now(),
  maxAgeHours = 36
): BreakingDecision {
  if (!isFresh(item, nowMs, maxAgeHours)) {
    return { isBreaking: false, priority: 0 };
  }

  const alsoCount = item.alsoOn?.length ?? 0;
  const text = `${item.title} ${item.summary ?? ''} ${item.titleZh ?? ''} ${item.summaryZh ?? ''}`;
  const hasMajorEntity = MAJOR_LAB_OR_MODEL_RE.test(text);
  const hasMajorEvent = MAJOR_EVENT_RE.test(text);

  // 1. Explicit LLM breaking verdict (strict prompt bar)
  // A discussion title or vote count by itself cannot verify an allegation.
  if (item.sourceId === 'hn-ai' && !alsoCount && item.discussionUrl) {
    return { isBreaking: false, priority: 0 };
  }
  if (item.breaking === true) {
    return {
      isBreaking: true,
      reason: item.breakingReason?.trim() || (hasMajorEntity ? '重磅动态' : '全网热议'),
      priority: 100 + alsoCount * 15 + (hasMajorEntity ? 10 : 0) + item.score * 0.2,
    };
  }

  // 2. Massive multi-source consensus (3+ independent sources) overrides even LLM rejection
  if (alsoCount >= 2) {
    return {
      isBreaking: true,
      reason: item.breakingReason?.trim() || '多源共识热点',
      priority: 95 + alsoCount * 15 + item.score * 0.2,
    };
  }

  // 3. Respect explicit LLM non-breaking judgment unless viral earthquake confirmed
  if (item.breakingChecked === true && item.breaking === false) {
    return { isBreaking: false, priority: 0 };
  }

  // 4. Deterministic fallback when LLM has not evaluated breaking yet
  if (alsoCount >= 1 && hasMajorEntity && hasMajorEvent) {
    return {
      isBreaking: true,
      reason: '前沿发布 · 多源同步',
      priority: 88 + item.score * 0.2,
    };
  }

  const hnPoints = extractViralPoints(text);
  const xLikes = extractViralLikes(text);
  if (hasMajorEntity && (hnPoints >= 800 || xLikes >= 5000)) {
    return {
      isBreaking: true,
      reason: hnPoints >= 800 ? `全网轰动 · HN ${hnPoints}` : '全网轰动热点',
      priority: 82 + Math.min(20, hnPoints / 100),
    };
  }

  return { isBreaking: false, priority: 0 };
}

export function partitionBreakingSignals(
  items: SignalItem[],
  opts: BreakingSelectionOptions = {}
): { breaking: SignalItem[]; regular: SignalItem[] } {
  const maxItems = Math.max(0, opts.maxItems ?? 2);
  const maxAgeHours = Math.max(1, opts.maxAgeHours ?? 36);
  const nowMs = opts.nowMs ?? Date.now();

  if (maxItems === 0) {
    return { breaking: [], regular: items };
  }

  const scored: Array<{ item: SignalItem; decision: BreakingDecision }> = [];
  for (const item of items) {
    const decision = evaluateBreaking(item, nowMs, maxAgeHours);
    if (decision.isBreaking) {
      scored.push({ item, decision });
    }
  }

  scored.sort(
    (a, b) =>
      b.decision.priority - a.decision.priority ||
      Date.parse(b.item.publishedAt) - Date.parse(a.item.publishedAt)
  );

  const selected = scored.slice(0, maxItems).map(({ item, decision }) => ({
    ...item,
    breaking: true,
    breakingReason: item.breakingReason?.trim() || decision.reason,
  }));

  const breakingIds = new Set(selected.map((it) => it.id));
  const regular = items.filter((it) => !breakingIds.has(it.id));

  return { breaking: selected, regular };
}
