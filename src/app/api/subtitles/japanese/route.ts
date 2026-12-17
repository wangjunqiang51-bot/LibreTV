import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { jimakuFiles, readJimakuFile } from '@/lib/jimaku';

export const runtime = 'nodejs';
export async function GET(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  const episode = Number(params.get('episode'));
  if (params.get('entry') !== '3336' || !Number.isInteger(episode) || episode < 1 || episode > 11) {
    return NextResponse.json({ error: 'Invalid subtitle entry or episode' }, { status: 400 });
  }
  try {
    const list = (await jimakuFiles()).filter(file => file.episode === episode);
    const requested = params.get('file');
    if (requested) {
      const file = list.find(item => item.path === requested);
      if (!file) return NextResponse.json({ error: 'Subtitle file not found' }, { status: 404 });
      return new Response(await readJimakuFile(file), {
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store' },
      });
    }
    return NextResponse.json({ subtitles: list.map(file => ({
      url: '/api/subtitles/japanese?' + new URLSearchParams({ entry: '3336', episode: String(episode), file: file.path }),
      label: file.name + ' · Jimaku', language: 'ja',
    })) }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'Japanese subtitle source unavailable' }, { status: 502 });
  }
}
