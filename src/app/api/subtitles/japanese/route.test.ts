import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/api-guard', () => ({ guardRequest: vi.fn(() => null) }));
vi.mock('@/lib/jimaku', () => ({ jimakuFiles: vi.fn(), readJimakuFile: vi.fn() }));
import { guardRequest } from '@/lib/api-guard';
import { jimakuFiles, readJimakuFile } from '@/lib/jimaku';
import { GET } from './route';

const req = (query: string) => new Request('https://app.example/api/subtitles/japanese?' + query);
const file = { episode: 1, name: 'Yaiba.S04E01.ja.srt', path: '/entry/3336/download/Yaiba.S04E01.ja.srt' };
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(guardRequest).mockReturnValue(null);
  vi.mocked(jimakuFiles).mockResolvedValue([file]);
});
describe('authenticated Japanese subtitle access', () => {
  it('requires sign-in before querying a subtitle source', async () => {
    vi.mocked(guardRequest).mockReturnValue(new NextResponse('', { status: 401 }));
    expect((await GET(req('entry=3336&episode=1'))).status).toBe(401);
    expect(jimakuFiles).not.toHaveBeenCalled();
  });
  it('lists only files for the requested episode and uses local download URLs', async () => {
    const data = await (await GET(req('entry=3336&episode=1'))).json();
    expect(data.subtitles[0]).toMatchObject({ language: 'ja', label: file.name + ' · Jimaku' });
    expect(data.subtitles[0].url).toMatch(/^\/api\/subtitles\/japanese\?/);
    expect((await (await GET(req('entry=3336&episode=2'))).json()).subtitles).toEqual([]);
  });
  it('does not allow downloading arbitrary remote or unlisted files', async () => {
    expect((await GET(req('entry=3336&episode=1&file=https%3A%2F%2Fevil.example%2Fa.srt'))).status).toBe(404);
    expect(readJimakuFile).not.toHaveBeenCalled();
    expect((await GET(req('entry=3336&episode=99'))).status).toBe(400);
  });
  it('returns a validated subtitle file as UTF-8 text', async () => {
    vi.mocked(readJimakuFile).mockResolvedValue('1\n00:00:01,000 --> 00:00:02,000\n字幕\n');
    const result = await GET(req('entry=3336&episode=1&file=' + encodeURIComponent(file.path)));
    expect(result.status).toBe(200);
    expect(result.headers.get('Content-Type')).toContain('utf-8');
    expect(await result.text()).toContain('字幕');
  });
});
