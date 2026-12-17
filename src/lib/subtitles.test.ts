import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultManifest, lookupSubtitles, resolveId, manifestUrl, subtitleQuery, toWebVtt } from './subtitles';

afterEach(() => vi.unstubAllGlobals());
const signal = () => new AbortController().signal;

describe('external subtitles', () => {
  it('converts SRT cue timestamps, preserving punctuation and multiline dialogue', () => {
    expect(toWebVtt('\uFEFF1\r\n00:00:01,000 --> 00:00:02,100\r\nHi, there\r\nこんにちは'))
      .toBe('WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.100\nHi, there\nこんにちは\n');
    expect(() => toWebVtt('<html>error</html>')).toThrow();
  });
  it('keeps WebVTT cue settings', () => {
    const vtt = 'WEBVTT\n\n00:01.100 --> 00:03.000 align:start\nHello\n';
    expect(toWebVtt(vtt)).toBe(vtt);
  });
  it('requires an HTTPS Stremio manifest', () => {
    expect(manifestUrl(defaultManifest)).toBe(defaultManifest);
    for (const invalid of ['javascript:alert(1)', 'http://sample.org/manifest.json', 'https://sample.org/movie.srt']) {
      expect(() => manifestUrl(invalid)).toThrow();
    }
  });
  it('uses actual episode labels, including when earlier episodes are missing', () => {
    expect(subtitleQuery('示例 第二季', undefined, '第08集', 3)).toMatchObject({ title: '示例', series: true, season: 2, episode: 8 });
    expect(subtitleQuery('示例 第十二季', undefined, '预告', 3)).toMatchObject({ season: 12, episode: undefined });
  });
  it('does not guess missing episodes or ambiguous movie IDs', async () => {
    const fetcher = vi.fn().mockImplementation(() => Response.json({ metas: [
      { name: 'Example', id: 'tt0000011' }, { name: 'Example', id: 'tt0000012' },
    ] }));
    vi.stubGlobal('fetch', fetcher);
    await expect(lookupSubtitles({ title: 'Example', series: true }, 'en', [defaultManifest], signal())).rejects.toThrow('unresolved-episode');
    expect(fetcher).not.toHaveBeenCalled();
    await expect(lookupSubtitles({ title: 'Example', series: false }, 'en', [defaultManifest], signal())).rejects.toThrow('unresolved-title');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('accepts the sole catalog result when a Chinese search returns its English title', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(Response.json({ metas: [
      { id: 'tt9335498', name: 'Demon Slayer: Kimetsu no Yaiba', releaseInfo: '2019–' },
    ] }))));
    expect(await resolveId({ title: '鬼灭之刃', series: true }, signal())).toBe('tt9335498');
    expect(await resolveId({ title: '鬼灭之刃', year: '2019', series: true }, signal())).toBe('tt9335498');
  });
  it('continues localized lookup when the first catalog fails', async () => {
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new Error('catalog unavailable'))
      .mockResolvedValueOnce(Response.json({ query: { pages: { 1: { pageprops: { wikibase_item: 'Q1' } } } } }))
      .mockResolvedValueOnce(Response.json({ claims: { P345: [{ mainsnak: { datavalue: { value: 'tt1535109' } } }] } }));
    vi.stubGlobal('fetch', fetcher);
    expect(await resolveId({ title: '菲利普船长', series: false }, signal())).toBe('tt1535109');
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('matches a localized alias when the exact Wikipedia page is missing', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ metas: [] }))
      .mockResolvedValueOnce(Response.json({ query: { pages: {} } }))
      .mockResolvedValueOnce(Response.json({ search: [{ id: 'Q1', match: { text: '菲利普船长' } }] }))
      .mockResolvedValueOnce(Response.json({ entities: { Q1: { claims: {
        P31: [{ mainsnak: { datavalue: { value: { id: 'Q11424' } } } }],
        P577: [{ mainsnak: { datavalue: { value: { time: '+2013-01-01' } } } }],
        P345: [{ mainsnak: { datavalue: { value: 'tt1535109' } } }],
      } } } }));
    vi.stubGlobal('fetch', fetcher);
    expect(await resolveId({ title: '菲利普船长', year: '2013', series: false }, signal())).toBe('tt1535109');
  });
  it('treats a single available anime episode as a series', () => {
    expect(subtitleQuery('鬼灭之刃', { typeName: '日本动漫' }, '第01集', 1)).toMatchObject({ series: true, season: 1, episode: 1 });
  });
  it('maps named Demon Slayer TV arcs to the subtitle provider season numbers', () => {
    expect(subtitleQuery('鬼灭之刃 锻刀村篇', { year: '2023' }, '第01集', 11)).toMatchObject({
      title: '鬼灭之刃', imdb: 'tt9335498', season: 4, openSubtitlesSeason: 3, episode: 1, series: true, year: undefined,
    });
    expect(subtitleQuery('鬼滅の刃 刀鍛冶の里編', undefined, '01', 11).season).toBe(4);
    expect(subtitleQuery('鬼灭之刃 柱训练篇', undefined, '01', 8).season).toBe(5);
    expect(subtitleQuery('鬼灭之刃 无限列车篇', { typeName: '动画电影' }, '正片', 1).imdb).toBeUndefined();
    expect(subtitleQuery('鬼灭之刃 锻刀村篇 幕后特辑', undefined, '01', 1).imdb).toBeUndefined();
  });
  it('queries the correct episode for the source title from the screenshot', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ subtitles: [
      { lang: 'eng', url: 'https://subs.example/en.srt' },
      { lang: 'zho', url: 'https://subs.example/zh.srt' },
    ] }));
    vi.stubGlobal('fetch', fetcher);
    const q = subtitleQuery('鬼灭之刃 锻刀村篇', { year: '2023' }, '第01集', 11);
    expect(await lookupSubtitles(q, 'ja', [defaultManifest], signal())).toEqual([]);
    expect(fetcher.mock.calls[0][0]).toBe('https://opensubtitles-v3.strem.io/subtitles/series/tt9335498:3:1.json');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('loads verified Japanese arc subtitles when OpenSubtitles has none', async () => {
    const local = '/api/subtitles/japanese?entry=3336&episode=1&file=example';
    const fetcher = vi.fn().mockImplementation((url: string) => Promise.resolve(Response.json({
      subtitles: url.startsWith('/api/subtitles/japanese?')
        ? [{ language: 'ja', label: 'Swordsmith S04E01 · Jimaku', url: local }]
        : [{ lang: 'eng', url: 'https://subs.example/en.srt' }],
    })));
    vi.stubGlobal('fetch', fetcher);
    const results = await lookupSubtitles(subtitleQuery('鬼灭之刃 锻刀村篇', undefined, '第1集', 11), 'ja', [defaultManifest], signal());
    expect(results).toEqual([{ language: 'ja', label: 'Swordsmith S04E01 · Jimaku', url: local }]);
    expect(fetcher.mock.calls[1][1].credentials).toBe('same-origin');
  });
  it('parses round-number Chinese seasons', () => {
    expect(subtitleQuery('示例 第十季', undefined, '第1集', 10).season).toBe(10);
    expect(subtitleQuery('示例 第二十季', undefined, '第1集', 10).season).toBe(20);
  });
  it('queries the requested episode, filters languages and preserves custom priority', async () => {
    const fetcher = vi.fn().mockImplementation((url: string) => Response.json({ subtitles: [
      { lang: 'eng', url: 'https://subs.example/en.srt' },
      { lang: 'jpn', url: 'https://subs.example/ja.srt', subtitleFileName: new URL(url).host },
    ] }));
    vi.stubGlobal('fetch', fetcher);
    const result = await lookupSubtitles({ title: '', series: true, imdb: 'tt0903747', season: 2, episode: 8 },
      'ja', ['https://custom.example/manifest.json', defaultManifest], signal());
    expect(fetcher.mock.calls[0][0]).toBe('https://custom.example/subtitles/series/tt0903747:2:8.json');
    expect(result).toHaveLength(1);
    expect(result[0].label).toContain('custom.example');
  });
});
