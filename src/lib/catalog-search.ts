'use client';

import { catalogLookup } from './media-catalog';
import { api } from './client-api';
import { catalogRequest } from '@/components/media-catalog';
import type { SearchResponse, SourceConfig, SourceSearchOutcome } from './types';

export async function searchWithCatalog(
  wd: string, sources: SourceConfig[], filterAdult: boolean,
  options: { credential: string; enabled: boolean; signal: AbortSignal; onSource: (outcome: SourceSearchOutcome) => void }
): Promise<SearchResponse & { catalogWarning?: boolean }> {
  const original = () => api.search(wd, sources, filterAdult, options);
  if (!options.enabled) return original();
  let terms: string[];
  try {
    const matches = await catalogRequest({ action: 'search', ...catalogLookup(wd) }, options.credential, options.signal);
    // Search at most two translated titles. The source service still handles result relevance.
    const best = matches.candidates?.[0];
    if (!best) return original();
    const detail = await catalogRequest({ action: 'details', id: best.id, kind: best.kind }, options.credential, options.signal);
    const aliases = detail.media?.aliases.filter(title => /\p{Script=Han}/u.test(title)) || [];
    terms = [...new Set([...aliases, best.title].filter(Boolean))].slice(0, 2);
  } catch {
    if (options.signal.aborted) throw options.signal.reason;
    return { ...await original(), catalogWarning: true };
  }
  if (!terms.length || (terms.length === 1 && terms[0] === wd)) return original();
  const outcomes = await Promise.allSettled(terms.map(term => api.search(term, sources, filterAdult, { signal: options.signal })));
  if (options.signal.aborted) throw options.signal.reason;
  const payloads = outcomes.flatMap(outcome => outcome.status === 'fulfilled' ? [outcome.value] : []);
  const items = new Map<string, SearchResponse['list'][number]>();
  for (const payload of payloads) for (const item of payload.list) items.set(item.sourceKey + ':' + item.vodId, item);
  if (!items.size) return original();
  const failures = sources.flatMap(source => {
    // A successful empty search is healthy. Only mark a source failed if every request failed.
    const healthy = payloads.some(p => !p.failures.some(f => f.sourceKey === source.key));
    const failure = payloads.flatMap(p => p.failures).find(f => f.sourceKey === source.key);
    const list = [...items.values()].filter(item => item.sourceKey === source.key);
    options.onSource({ sourceKey: source.key, ok: healthy, list, error: healthy ? undefined : failure?.error });
    return healthy ? [] : [failure || { sourceKey: source.key, error: '请求失败' }];
  });
  return { list: [...items.values()], failures };
}
