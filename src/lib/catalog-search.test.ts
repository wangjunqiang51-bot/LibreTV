import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('./client-api', () => ({ api: { search: vi.fn() } }));
vi.mock('@/components/media-catalog', () => ({ catalogRequest: vi.fn() }));
import { api } from './client-api';
import { catalogRequest } from '@/components/media-catalog';
import { searchWithCatalog } from './catalog-search';

const sources = [{ key: 'one', name: 'One', url: 'https://source.example/api' }];
const item = { sourceKey: 'one', sourceName: 'One', vodId: '7', name: '鬼灭之刃' };
const onSource = vi.fn();
const options = () => ({ credential: '', enabled: true, signal: new AbortController().signal, onSource });
beforeEach(() => vi.clearAllMocks());
describe('translated source searches', () => {
  it('searches Chinese aliases, deduplicates results and reports source health once', async () => {
    vi.mocked(catalogRequest).mockResolvedValueOnce({ candidates: [
      { id: 85937, kind: 'tv', title: '鬼灭之刃', originalTitle: '鬼滅の刃' },
    ] }).mockResolvedValueOnce({ media: { aliases: ['鬼灭之刃', '灭鬼之刃'] } as never });
    vi.mocked(api.search).mockResolvedValue({ list: [item], failures: [] });
    const result = await searchWithCatalog('Demon Slayer', sources, true, options());
    expect(vi.mocked(api.search).mock.calls.map(call => call[0])).toEqual(['鬼灭之刃', '灭鬼之刃']);
    expect(result.list).toEqual([item]);
    expect(result.list[0].name).toBe('鬼灭之刃');
    expect(onSource).toHaveBeenCalledTimes(1);
  });
  it('uses the original query when translated searches yield no playable catalog entries', async () => {
    vi.mocked(catalogRequest).mockResolvedValueOnce({ candidates: [
      { id: 85937, kind: 'tv', title: '鬼灭之刃', originalTitle: '鬼滅の刃' },
    ] }).mockResolvedValueOnce({ media: { aliases: ['鬼灭之刃'] } as never });
    vi.mocked(api.search).mockResolvedValueOnce({ list: [], failures: [] })
      .mockResolvedValueOnce({ list: [item], failures: [] });
    await searchWithCatalog('鬼滅の刃', sources, true, options());
    expect(vi.mocked(api.search).mock.calls.map(call => call[0])).toEqual(['鬼灭之刃', '鬼滅の刃']);
  });
  it('preserves the source search with a visible notice when metadata is unavailable', async () => {
    vi.mocked(catalogRequest).mockRejectedValue(new Error('offline'));
    vi.mocked(api.search).mockResolvedValue({ list: [item], failures: [] });
    const result = await searchWithCatalog('Demon Slayer', sources, true, options());
    expect(result.catalogWarning).toBe(true);
    expect(vi.mocked(api.search).mock.calls[0][0]).toBe('Demon Slayer');
  });
});
