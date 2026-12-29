export interface ModelPricing {
  inputPer1M: number;
  cacheReadPer1M: number;
  outputPer1M: number;
  label?: string;
}

export interface TokenCounts {
  uncachedInput: number;
  cachedInput: number;
  output: number;
}

export type PricingOverrides = Record<string, ModelPricing>;

// API-equivalent estimates, independent of the user's subscription price.
const rates: [RegExp, ModelPricing][] = [
  [/^gemini-(4-(neon|carbon)|3-pro|2\.5-pro)/, { inputPer1M: 2.5, cacheReadPer1M: 0.25, outputPer1M: 15 }],
  [/^gemini-(4-(helium|hydrogen)|2\.5-flash|flash)/, { inputPer1M: 0.3, cacheReadPer1M: 0.03, outputPer1M: 2.5 }],
  [/^claude-opus/, { inputPer1M: 15, cacheReadPer1M: 1.5, outputPer1M: 75 }],
  [/^claude-sonnet/, { inputPer1M: 3, cacheReadPer1M: 0.3, outputPer1M: 15 }],
  [/^claude-haiku/, { inputPer1M: 0.8, cacheReadPer1M: 0.08, outputPer1M: 4 }],
  // "gemini" itself ends in "mini".
  [/^codex-auto-review|^(?!gemini).*mini/, { inputPer1M: 1.1, cacheReadPer1M: 0.275, outputPer1M: 4.4 }],
  [/^(gpt-[56]|codex)/, { inputPer1M: 2.5, cacheReadPer1M: 0.25, outputPer1M: 15 }],
  [/^o3/, { inputPer1M: 2, cacheReadPer1M: 0.5, outputPer1M: 8 }],
];
const fallback = { inputPer1M: 2, cacheReadPer1M: 0.2, outputPer1M: 10 };

function lookup(model: string, overrides?: PricingOverrides): ModelPricing {
  const id = model.toLowerCase();
  if (overrides) {
    let best: ModelPricing | undefined;
    let length = -1;
    for (const [key, price] of Object.entries(overrides)) {
      const prefix = key.toLowerCase().replace(/\*$/, '');
      if (id === key.toLowerCase()) return price;
      if (prefix.length > length && id.startsWith(prefix)) {
        best = price;
        length = prefix.length;
      }
    }
    if (best) return best;
  }
  return rates.find(([pattern]) => pattern.test(id))?.[1] ?? fallback;
}

export function estimateCostUsd(model: string, tokens: TokenCounts, overrides?: PricingOverrides): number {
  const price = lookup(model, overrides);
  return (tokens.uncachedInput * price.inputPer1M
    + tokens.cachedInput * price.cacheReadPer1M
    + tokens.output * price.outputPer1M) / 1_000_000;
}
