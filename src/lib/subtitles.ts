export const defaultManifest = 'https://opensubtitles-v3.strem.io/manifest.json';
export type SubtitleLanguage = 'zh' | 'ja' | 'en';
export interface SubtitleCandidate { url: string; label: string; language: SubtitleLanguage }
export interface SubtitleQuery {
  title: string;
  imdb?: string;
  year?: string;
  season?: number;
  openSubtitlesSeason?: number;
  jimakuEntry?: number;
  episode?: number;
  series: boolean;
}

const languageCodes: Record<SubtitleLanguage, string[]> = {
  zh: ['zh', 'zho', 'chi', 'chs', 'cht', 'zht', 'zhs', 'cmn'],
  ja: ['ja', 'jpn'], en: ['en', 'eng'],
};

export function subtitleLanguage(tag: string): SubtitleLanguage | undefined {
  const code = tag.trim().toLowerCase().split(/[-_]/)[0];
  return (Object.keys(languageCodes) as SubtitleLanguage[]).find(language => languageCodes[language].includes(code));
}

export function httpsUrl(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('invalid URL');
  return url.href;
}

export function manifestUrl(raw: string): string {
  const u = new URL(httpsUrl(raw.trim()));
  if (!u.pathname.endsWith('/manifest.json') || u.search || u.hash) throw new Error('invalid manifest');
  return u.href;
}

// Fetch user-configured sources in the viewer's browser, without cookies or referrers.
export async function readRemote(url: string, signal: AbortSignal, maxBytes = 4 * 1024 * 1024) {
  const internal = url.startsWith('/api/subtitles/japanese?');
  const response = await fetch(internal ? url : httpsUrl(url), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    credentials: internal ? 'same-origin' : 'omit', referrerPolicy: 'no-referrer',
  });
  if (!response.ok || !response.body) throw new Error('source unavailable');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '', size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw new Error('file too large'); }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally { reader.releaseLock(); }
}

export function toWebVtt(raw: string): string {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  const timing = /^(\d{1,3}:\d{2}:\d{2}|\d{2}:\d{2})[,.](\d{3})\s+-->\s+(\d{1,3}:\d{2}:\d{2}|\d{2}:\d{2})[,.](\d{3})([^\n]*)$/gm;
  if (!timing.test(text)) throw new Error('invalid subtitle');
  if (/^WEBVTT(?:[ \t\n]|$)/.test(text)) return text + '\n';
  const cues = text.replace(timing, '$1.$2 --> $3.$4$5');
  return 'WEBVTT\n\n' + cues + '\n';
}

const normalized = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/[\s\p{P}]+/gu, '');

export async function resolveId(q: SubtitleQuery, signal: AbortSignal): Promise<string | undefined> {
  if (q.imdb && /^tt\d{7,12}$/.test(q.imdb)) return q.imdb;
  if (!q.title.trim()) return;
  const type = q.series ? 'series' : 'movie';
  try {
    const raw = await readRemote('https://v3-cinemeta.strem.io/catalog/' + type +
    '/top/search=' + encodeURIComponent(q.title) + '.json', signal);
    const data = JSON.parse(raw) as { metas?: { id: string; name: string; releaseInfo?: string }[] };
    const hits = data.metas?.filter(hit => /^tt\d+$/.test(hit.id) &&
      typeof hit.name === 'string' && normalized(hit.name) === normalized(q.title) &&
      (!q.year || hit.releaseInfo?.startsWith(q.year)));
    if (hits?.length === 1) return hits[0].id;
    // A localized search can return the sole matching title in its original language.
    const only = data.metas?.length === 1 ? data.metas[0] : undefined;
    if (only && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(q.title) &&
      /^tt\d+$/.test(only.id) && (!q.year || only.releaseInfo?.startsWith(q.year))) return only.id;
  } catch {
    if (signal.aborted) throw signal.reason;
  }
  // Chinese and Japanese catalog titles may only exist under their local Wikipedia name.
  const wiki = /[\u3040-\u30ff]/.test(q.title) ? 'ja' : /\p{Script=Han}/u.test(q.title) ? 'zh' : '';
  if (!wiki) return;
  try {
    const params = new URLSearchParams({ action: 'query', format: 'json', prop: 'pageprops',
      titles: q.title, redirects: '1', origin: '*' });
    const pages = JSON.parse(await readRemote('https://' + wiki + '.wikipedia.org/w/api.php?' + params, signal));
    const page = Object.values(pages.query?.pages ?? {})[0] as { pageprops?: { wikibase_item?: string; disambiguation?: string } } | undefined;
    const props = page?.pageprops;
    if (!props || props.disambiguation !== undefined || !/^Q\d+$/.test(props.wikibase_item ?? '')) {
      return await searchLocalizedId(q, wiki, signal);
    }
    const entity = JSON.parse(await readRemote('https://www.wikidata.org/w/api.php?action=wbgetclaims&format=json&origin=*&property=P345&entity=' + props.wikibase_item, signal));
    const ids = (entity.claims?.P345 ?? []).map((c: { mainsnak?: { datavalue?: { value?: string } } }) => c.mainsnak?.datavalue?.value).filter((id: unknown) => typeof id === 'string' && /^tt\d+$/.test(id));
    if (ids.length === 1) return ids[0];
  } catch {
    if (signal.aborted) throw signal.reason;
  }
  return searchLocalizedId(q, wiki, signal);
}

// Match a localized label or alias, then verify media type and release year.
async function searchLocalizedId(q: SubtitleQuery, language: string, signal: AbortSignal): Promise<string | undefined> {
  const params = new URLSearchParams({ action: 'wbsearchentities', format: 'json',
    search: q.title, language, limit: '8', origin: '*' });
  const data = JSON.parse(await readRemote('https://www.wikidata.org/w/api.php?' + params, signal));
  const ids = (data.search ?? []).filter((item: { id?: string; match?: { text?: string } }) =>
    /^Q\d+$/.test(item.id ?? '') && typeof item.match?.text === 'string' &&
    normalized(item.match.text) === normalized(q.title)
  ).map((item: { id: string }) => item.id);
  if (!ids.length) return;
  const entityParams = new URLSearchParams({ action: 'wbgetentities', format: 'json',
    ids: ids.join('|'), props: 'claims', origin: '*' });
  const entities = JSON.parse(await readRemote('https://www.wikidata.org/w/api.php?' + entityParams, signal));
  const matches = new Set<string>();
  for (const entity of Object.values(entities.entities ?? {})) {
    const claims = (entity as { claims?: Record<string, { mainsnak?: { datavalue?: { value?: unknown } } }[]> }).claims;
    if (!claims) continue;
    const classes = (claims.P31 ?? []).map(c => (c.mainsnak?.datavalue?.value as { id?: string })?.id);
    const allowed = q.series ? ['Q5398426', 'Q581714', 'Q15416'] : ['Q11424', 'Q24862', 'Q202866'];
    if (!classes.some(id => id && allowed.includes(id))) continue;
    if (q.year && !(claims.P577 ?? []).some(c =>
      String((c.mainsnak?.datavalue?.value as { time?: string })?.time ?? '').startsWith('+' + q.year))) continue;
    for (const claim of claims.P345 ?? []) {
      const id = claim.mainsnak?.datavalue?.value;
      if (typeof id === 'string' && /^tt\d+$/.test(id)) matches.add(id);
    }
  }
  return matches.size === 1 ? [...matches][0] : undefined;
}

export async function lookupSubtitles(query: SubtitleQuery, language: SubtitleLanguage, manifests: string[], signal: AbortSignal) {
  if (query.series && (!query.season || !query.episode)) throw new Error('unresolved-episode');
  const id = await resolveId(query, signal);
  if (!id) throw new Error('unresolved-title');
  const type = query.series ? 'series' : 'movie';
  const requests = manifests.map(async manifest => {
    const base = manifestUrl(manifest);
    const providerSeason = new URL(base).hostname === 'opensubtitles-v3.strem.io'
      ? query.openSubtitlesSeason ?? query.season : query.season;
    const key = query.series ? [id, providerSeason, query.episode].join(':') : id;
    const endpoint = new URL('subtitles/' + type + '/' + key + '.json', base);
    const data = JSON.parse(await readRemote(endpoint.href, signal));
    if (!Array.isArray(data.subtitles)) throw new Error('invalid catalog');
    const candidates: SubtitleCandidate[] = [];
    for (const item of data.subtitles) {
      const lang = subtitleLanguage(String(item?.lang ?? ''));
      if (lang !== language || typeof item.url !== 'string') continue;
      try {
        candidates.push({ url: httpsUrl(item.url), language,
          label: String(item.subtitleFileName || item.movieReleaseName || item.label || item.id || lang).slice(0, 200) + ' · ' + endpoint.host });
      } catch { /* Skip unsupported subtitle URLs. */ }
      if (candidates.length === 80) break;
    }
    return candidates;
  });
  if (language === 'ja' && query.jimakuEntry === 3336 && query.episode && query.episode <= 11) {
    requests.push((async () => {
      const data = JSON.parse(await readRemote('/api/subtitles/japanese?' +
        new URLSearchParams({ entry: '3336', episode: String(query.episode) }), signal));
      if (!Array.isArray(data.subtitles)) throw new Error('invalid catalog');
      return data.subtitles.filter((item: SubtitleCandidate) => typeof item?.url === 'string' &&
        item.url.startsWith('/api/subtitles/japanese?') && typeof item.label === 'string' &&
        item.language === 'ja') as SubtitleCandidate[];
    })());
  }
  const results = await Promise.allSettled(requests);
  if (results.every(r => r.status === 'rejected')) throw new Error('sources unavailable');
  const unique = new Map<string, SubtitleCandidate>();
  for (const result of results) if (result.status === 'fulfilled') {
    for (const candidate of result.value) if (!unique.has(candidate.url)) unique.set(candidate.url, candidate);
  }
  return [...unique.values()];
}

// These providers count the TV Mugen Train arc differently.
// Keep catalog numbering separate from verified OpenSubtitles episode numbering.
function demonSlayerArc(title: string): { catalogSeason: number; openSubtitlesSeason: number } | undefined {
  const match = title.normalize('NFKC').match(/^(?:鬼[灭滅]之刃|鬼滅の刃|Demon Slayer(?::? Kimetsu no Yaiba)?)[\s:：·-]*(.+)$/i);
  if (!match) return;
  const arc = match[1].trim();
  if (/^(?:锻刀村篇|鍛刀村篇|刀匠村篇|刀鍛冶の里編|Swordsmith Village Arc)$/i.test(arc)) {
    return { catalogSeason: 4, openSubtitlesSeason: 3 };
  }
  if (/^(?:柱训练篇|柱訓練篇|柱稽古編|Hashira Training Arc)$/i.test(arc)) {
    return { catalogSeason: 5, openSubtitlesSeason: 4 };
  }
}

export function subtitleQuery(title: string, metadata: { imdb?: string; typeName?: string; year?: string } | undefined, label: string, count: number): SubtitleQuery {
  const seasonMatch = title.match(/(?:第\s*([零〇一二三四五六七八九十\d]+)\s*季|(?:season\s*|\bS)(\d+)\b)/i);
  const digits = '零一二三四五六七八九';
  const token = seasonMatch?.[1]?.replace('〇', '零') || seasonMatch?.[2] || '1';
  const season = /^\d+$/.test(token) ? Number(token) : token.includes('十')
    ? (token.split('十')[0] ? digits.indexOf(token.split('十')[0]) : 1) * 10 +
      (token.split('十')[1] ? digits.indexOf(token.split('十')[1]) : 0)
    : digits.indexOf(token);
  const episode = /^(?:第\s*)?(\d+)\s*(?:集|話|话|回)?$/.exec(label)?.[1] ||
    /(?:\bE(?:P)?|第)\s*(\d+)\s*(?:集|話|话|回|$)/i.exec(label)?.[1];
  const arc = demonSlayerArc(title);
  const isMovie = /电影|映画|movie|film/i.test(metadata?.typeName || '') || /剧场版|劇場版|\bmovie\b/i.test(title);
  const useArc = arc !== undefined && !isMovie && (count > 1 || Boolean(episode));
  const series = useArc || count > 1 || Boolean(seasonMatch) || /剧|动漫|动画|アニメ|ドラマ|series|anime/i.test(metadata?.typeName || '');
  return {
    title: useArc ? '鬼灭之刃' : title.replace(seasonMatch?.[0] || /$^/, '').trim(),
    imdb: useArc ? 'tt9335498' : metadata?.imdb,
    year: useArc ? undefined : metadata?.year?.match(/\d{4}/)?.[0], series,
    season: series ? (useArc ? arc?.catalogSeason : season) : undefined,
    openSubtitlesSeason: useArc ? arc?.openSubtitlesSeason : undefined,
    jimakuEntry: useArc && arc?.catalogSeason === 4 ? 3336 : undefined,
    episode: episode ? Number(episode) : undefined,
  };
}
