import type { SignalItem, Topic, Preferences } from '../types.js';

export const topicRules = {
  coding: /\bcodex\b|claude code|coding agent|cursor|编程助手|代码生成|智能编程|opencode/i,
  agents: /\bagents?\b|智能体|\bmcp\b|agentic|工作流/i,
  models: /\bllms?\b|\bgpt[- ]?\d|claude|deepseek|gemini|qwen|大模型|推理模型|模型发布/i,
  openSource: /github|开源|\bopen[- ]source\b/i,
  products: /产品|商业化|创业|定价|pricing|startup|subscription|订阅|降价/i,
  research: /论文|训练|评测|推理效率|research|benchmark|arxiv|dataset/i,
  industry: /并购|融资|募资|估值|funding|valuation|raises? \$/i,
};
export const topics = Object.keys(topicRules) as Topic[];
export const defaults: Preferences = { coding:95, agents:90, models:95, openSource:82, products:75, research:68, industry:25 };
export const categories = ['news', 'project', 'paper', 'essay'] as const;

export function topicsOf(item: SignalItem) {
  const text = [item.postText || item.title, item.titleZh, item.translationZh || item.summaryZh, item.tags.join(' ')].join(' ');
  return topics.filter(k => topicRules[k].test(text) || (k === 'openSource' && item.sourceId === 'github-ai') ||
    (k === 'research' && item.sourceId === 'hf-papers'));
}

export function rankWeight(item: SignalItem, now: number, interests: Preferences = defaults) {
  const age = Math.max(0, (now - Date.parse(item.publishedAt)) / 3600000);
  const recency = 1 / Math.pow(1 + age / 18, 0.55);
  const matched = topicsOf(item);
  const fit = matched.length ? Math.max(...matched.map(k => interests[k])) : 50;
  const trust = item.firstParty ? 95 : item.sourceId === 'hn-ai' || item.fromExtension ? 40 : 65;
  const value = item.value ?? (item.firstParty ? 64 : 55);
  return value * .45 + fit * .25 + 15 * recency + trust * .10 + Math.min(100,item.score) * .05;
}

export function validRating(row: {category?: unknown; value?: unknown}) {
  const category = categories.find(k => k === row.category);
  const value = typeof row.value === 'number' && row.value >= 0 && row.value <= 100 ? Math.round(row.value) : undefined;
  return { category, value };
}
