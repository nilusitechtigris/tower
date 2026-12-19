import type { MemoryHit, WorkspaceState } from './types';
import { termCounts, tokenize } from './text';

const K1 = 1.2;
const B = 0.75;
const RECENCY_WEIGHT = 0.05;

export function searchMemory(state: WorkspaceState, query: string, limit = 6): MemoryHit[] {
  const terms = [...new Set(tokenize(query))];
  if (terms.length === 0 || state.memory.length === 0) return [];
  const labels = new Map(state.areas.map(area => [area.id, area.label]));
  const docs = state.memory.map(item => {
    const tokens = tokenize([item.text, ...item.areas.map(id => labels.get(id) ?? '')].join(' '));
    return { item, counts: termCounts(tokens), length: tokens.length };
  });
  const avgLength = docs.reduce((sum, doc) => sum + doc.length, 0) / docs.length || 1;
  const idf = new Map(terms.map(term => [term, inverseFrequency(docs.filter(doc => doc.counts.has(term)).length, docs.length)]));
  const times = state.memory.map(item => item.createdAt);
  const oldest = Math.min(...times);
  const span = Math.max(...times) - oldest || 1;
  return docs
    .map(doc => {
      let score = 0;
      for (const term of terms) {
        const tf = doc.counts.get(term) ?? 0;
        if (tf === 0) continue;
        score += (idf.get(term) ?? 0) * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * doc.length) / avgLength)));
      }
      return { item: doc.item, score };
    })
    .filter(hit => hit.score > 0)
    .map(hit => ({ item: hit.item, score: round(hit.score + (RECENCY_WEIGHT * (hit.item.createdAt - oldest)) / span) }))
    .sort((a, b) => b.score - a.score || b.item.createdAt - a.item.createdAt)
    .slice(0, limit);
}

function inverseFrequency(docFrequency: number, total: number): number {
  return Math.log(1 + (total - docFrequency + 0.5) / (docFrequency + 0.5));
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
