export type CatalogLanguage = 'zh' | 'ja' | 'en';
export type MediaKind = 'movie' | 'tv';
export interface CatalogText { title: string; overview?: string }
export interface CatalogMedia {
  id: number;
  kind: MediaKind;
  year?: string;
  imdb?: string;
  originalTitle: string;
  titles: Record<CatalogLanguage, CatalogText>;
  aliases: string[];
}
export interface CatalogCandidate { id: number; kind: MediaKind; title: string; originalTitle: string; year?: string }
export interface CatalogResult { candidates?: CatalogCandidate[]; media?: CatalogMedia | null }
export interface MediaLookup { title: string; year?: string; kind?: MediaKind }

export const catalogNormalize = (value: string) =>
  value.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}]/gu, '');

export function catalogLookup(title: string, year?: string, type?: string): MediaLookup {
  const clean = title.replace(/(?:第\s*[零〇一二三四五六七八九十\d]+\s*季|\bSeason\s*\d+\b|\bS\d{1,2}\b)/gi, '')
    .replace(/[（(\[](?:4K|1080P|720P|高清|中字|国语|日语|英语|完整版)[）)\]]/gi, '').trim();
  const hasSeason = /第\s*[零〇一二三四五六七八九十\d]+\s*季|\bSeason\s*\d+\b|\bS\d{1,2}\b/i.test(title);
  return { title: clean, year: hasSeason ? undefined : year?.match(/\d{4}/)?.[0],
    kind: hasSeason ? 'tv' : /电影|映画|movie|film/i.test(type || '') ? 'movie'
      : /剧|动漫|动画|アニメ|ドラマ|series|anime/i.test(type || '') ? 'tv' : undefined };
}
export function displayMedia(media: CatalogMedia | null | undefined, language: CatalogLanguage, fallback: string) {
  return media?.titles[language].title || media?.originalTitle || fallback;
}
