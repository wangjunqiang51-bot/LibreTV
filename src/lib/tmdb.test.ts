import { beforeEach, describe, expect, it, vi } from 'vitest';
import { catalogDetails, resolveCatalog } from './tmdb';
import { catalogLookup, displayMedia } from './media-catalog';

vi.mock('./fetch-utils', () => ({ fetchUpstream: vi.fn(), getCache: vi.fn(), setCache: vi.fn() }));
import { fetchUpstream } from './fetch-utils';
const credential = 'test-read-token-1234567890';
const summary = { id: 85937, media_type: 'tv', name: '鬼灭之刃', original_name: '鬼滅の刃', first_air_date: '2019-04-06' };
const detail = { ...summary, external_ids: { imdb_id: 'tt9335498' }, translations: { translations: [
  { iso_639_1: 'zh', iso_3166_1: 'CN', data: { name: '鬼灭之刃', overview: '中文简介' } },
  { iso_639_1: 'ja', iso_3166_1: 'JP', data: { name: '鬼滅の刃', overview: '日本語のあらすじ' } },
  { iso_639_1: 'en', iso_3166_1: 'US', data: { name: 'Demon Slayer: Kimetsu no Yaiba', overview: 'English synopsis' } },
] }, alternative_titles: { results: [{ iso_3166_1: 'CN', title: '灭鬼之刃' }] } };
beforeEach(() => vi.clearAllMocks());
describe('multilingual movie data', () => {
  it('maps an English search to localized titles, Chinese source aliases and the subtitle ID', async () => {
    vi.mocked(fetchUpstream).mockResolvedValueOnce(Response.json({ results: [summary] }))
      .mockResolvedValueOnce(Response.json(detail));
    const result = await resolveCatalog('Demon Slayer', credential, undefined, 'tv');
    expect(result?.aliases).toContain('鬼灭之刃');
    expect(result?.aliases).toContain('灭鬼之刃');
    expect(result?.imdb).toBe('tt9335498');
    expect(displayMedia(result, 'ja', 'original')).toBe('鬼滅の刃');
    expect(result?.titles.en.overview).toBe('English synopsis');
    expect(vi.mocked(fetchUpstream).mock.calls[0][1]?.headers).toMatchObject({ Authorization: 'Bearer ' + credential });
  });
  it('keeps ambiguous remakes unresolved and uses the requested release year', async () => {
    const hits = [{ ...summary, id: 1 }, { ...summary, id: 2, first_air_date: '2020-01-01' }];
    vi.mocked(fetchUpstream).mockImplementation(async url =>
      String(url).includes('/search/') ? Response.json({ results: hits }) : Response.json(detail));
    expect(await resolveCatalog('鬼灭之刃', credential, undefined, 'tv')).toBeNull();
    expect(await resolveCatalog('鬼灭之刃', credential, '2019', 'tv')).not.toBeNull();
  });
  it('does not expose upstream credential details in errors', async () => {
    vi.mocked(fetchUpstream).mockRejectedValue(new Error('secret=' + credential));
    await expect(catalogDetails(85937, 'tv', credential)).rejects.toThrow('unavailable');
  });
  it('uses original titles when a translation is absent and preserves source identity', () => {
    expect(catalogLookup('鬼灭之刃 第二季', '2021', '日本动漫')).toMatchObject({ title: '鬼灭之刃', kind: 'tv', year: undefined });
  });
});
