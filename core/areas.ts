import type { Area, ID } from './types';
import { termCounts, tokenize } from './text';

export function normalizePath(path: string): string {
  const unified = path.trim().replace(/\\/g, '/');
  const kept: string[] = [];
  for (const segment of unified.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment !== '..') kept.push(segment);
    else if (kept.pop() === undefined) return '';
  }
  const joined = kept.join('/');
  return joined && unified.endsWith('/') ? `${joined}/` : joined;
}

export function areaForPath(areas: Area[], path: string): ID | undefined {
  const file = normalizePath(path);
  let best: { id: ID; length: number; leading: boolean } | undefined;
  for (const area of areas) {
    for (const raw of area.paths) {
      const prefix = normalizePath(raw);
      if (!prefix) continue;
      const leading = file.startsWith(prefix);
      if (!leading && !file.includes(`/${prefix}`)) continue;
      const better = !best || (leading && !best.leading) || (leading === best.leading && prefix.length > best.length);
      if (better) best = { id: area.id, length: prefix.length, leading };
    }
  }
  return best?.id;
}

export function areasForPaths(areas: Area[], paths: string[]): ID[] {
  const ids = paths.map(path => areaForPath(areas, path)).filter((id): id is ID => id !== undefined);
  return [...new Set(ids)];
}

export function areasForText(areas: Area[], text: string): ID[] {
  const counts = termCounts(tokenize(text));
  if (counts.size === 0) return [];
  return areas
    .map((area, index) => ({ id: area.id, index, hits: areaHits(area, counts) }))
    .filter(entry => entry.hits > 0)
    .sort((a, b) => b.hits - a.hits || a.index - b.index)
    .map(entry => entry.id);
}

export function areaHitCount(area: Area, text: string): number {
  return areaHits(area, termCounts(tokenize(text)));
}

function areaHits(area: Area, counts: Map<string, number>): number {
  const terms = new Set(tokenize([area.label, ...area.keywords].join(' ')));
  let hits = 0;
  for (const term of terms) hits += counts.get(term) ?? 0;
  return hits;
}
