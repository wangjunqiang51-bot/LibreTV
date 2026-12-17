import { createHash } from 'node:crypto';
import { fetchUpstream, getCache, setCache } from './fetch-utils';
import { catalogNormalize, type CatalogCandidate, type CatalogLanguage, type CatalogMedia, type MediaKind } from './media-catalog';

interface TmdbSummary {
  id: number; media_type?: string; title?: string; name?: string; original_title?: string;
  original_name?: string; release_date?: string; first_air_date?: string;
}
interface Translation { iso_639_1?: string; iso_3166_1?: string; data?: { title?: string; name?: string; overview?: string } }
interface TmdbDetail extends TmdbSummary {
  translations?: { translations?: Translation[] };
  external_ids?: { imdb_id?: string };
  alternative_titles?: { titles?: { title?: string; iso_3166_1?: string }[]; results?: { title?: string; iso_3166_1?: string }[] };
}

export class CatalogError extends Error {
  constructor(public readonly code: 'credential' | 'unavailable') { super(code); }
}
export function validateCatalogCredential(raw: unknown): string {
  if (typeof raw !== 'string' || !/^[a-zA-Z0-9._-]{20,4096}$/.test(raw.trim())) throw new CatalogError('credential');
  return raw.trim();
}
async function tmdb<T>(path: string, credential: string, params: Record<string, string> = {}): Promise<T> {
  const url = new URL('https://api.themoviedb.org/3/' + path);
  url.search = new URLSearchParams(params).toString();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (/^[a-f0-9]{32}$/i.test(credential)) url.searchParams.set('api_key', credential);
  else headers.Authorization = 'Bearer ' + credential;
  const cacheKey = 'tmdb:' + createHash('sha256').update(credential).digest('hex').slice(0, 24) +
    ':' + path + ':' + JSON.stringify(params);
  const cached = getCache<T>(cacheKey);
  if (cached !== undefined) return cached;
  try {
    const response = await fetchUpstream(url.href, { headers, timeoutMs: 6000, retries: 0 });
    if (response.status === 401 || response.status === 403) throw new CatalogError('credential');
    if (!response.ok) throw new CatalogError('unavailable');
    const data = await response.json() as T;
    setCache(cacheKey, data, 24 * 60 * 60_000);
    return data;
  } catch (error) {
    // Upstream errors may contain URLs with credentials. Return fixed codes only.
    throw error instanceof CatalogError ? error : new CatalogError('unavailable');
  }
}
export async function testCatalog(credential: string) {
  await tmdb('configuration', credential);
}
export async function searchCatalog(query: string, credential: string, kind?: MediaKind): Promise<CatalogCandidate[]> {
  const data = await tmdb<{ results?: TmdbSummary[] }>('search/' + (kind || 'multi'), credential,
    { query, language: 'zh-CN', include_adult: 'false', page: '1' });
  return (data.results || []).filter(hit => Number.isSafeInteger(hit.id) && hit.id > 0 &&
    (kind || hit.media_type === 'movie' || hit.media_type === 'tv')).slice(0, 8).map(hit => ({
      id: hit.id, kind: kind || hit.media_type as MediaKind,
      title: hit.title || hit.name || '', originalTitle: hit.original_title || hit.original_name || '',
      year: (hit.release_date || hit.first_air_date)?.slice(0, 4),
    }));
}
export async function catalogDetails(id: number, kind: MediaKind, credential: string): Promise<CatalogMedia> {
  const d = await tmdb<TmdbDetail>(kind + '/' + id, credential,
    { language: 'en-US', append_to_response: 'translations,external_ids,alternative_titles' });
  const originalTitle = d.original_title || d.original_name || '';
  const titles = {} as CatalogMedia['titles'];
  for (const language of ['zh', 'ja', 'en'] as CatalogLanguage[]) {
    const matches = d.translations?.translations?.filter(t => t.iso_639_1 === language) || [];
    const data = (matches.find(t => t.iso_3166_1 === ({ zh: 'CN', ja: 'JP', en: 'US' }[language])) || matches[0])?.data;
    titles[language] = { title: data?.title || data?.name || (language === 'en' ? d.title || d.name : '') || '',
      overview: data?.overview || undefined };
  }
  const alternatives = d.alternative_titles?.titles || d.alternative_titles?.results || [];
  return {
    id, kind, originalTitle, year: (d.release_date || d.first_air_date)?.slice(0, 4),
    imdb: /^tt\d+$/.test(d.external_ids?.imdb_id || '') ? d.external_ids?.imdb_id : undefined,
    titles,
    aliases: [...new Set([titles.zh.title, ...alternatives.filter(t => ['CN', 'TW', 'HK'].includes(t.iso_3166_1 || ''))
      .map(t => t.title || ''), titles.ja.title, titles.en.title, originalTitle].filter(Boolean))],
  };
}
export async function resolveCatalog(title: string, credential: string, year?: string, kind?: MediaKind): Promise<CatalogMedia | null> {
  const candidates = (await searchCatalog(title, credential, kind)).filter(c => !year || c.year === year);
  const exact = candidates.filter(c => [c.title, c.originalTitle].some(t => catalogNormalize(t) === catalogNormalize(title)));
  const selected = exact.length === 1 ? exact[0] : candidates.length === 1 ? candidates[0] : undefined;
  return selected ? catalogDetails(selected.id, selected.kind, credential) : null;
}
