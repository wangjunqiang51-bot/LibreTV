import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { CatalogError, catalogDetails, resolveCatalog, searchCatalog, testCatalog, validateCatalogCredential } from '@/lib/tmdb';
import type { MediaKind } from '@/lib/media-catalog';

export const runtime = 'nodejs';
export async function GET(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;
  return NextResponse.json({ configured: Boolean(process.env.TMDB_API_TOKEN || process.env.TMDB_API_KEY) },
    { headers: { 'Cache-Control': 'no-store' } });
}
export async function POST(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;
  try {
    if (Number(req.headers.get('content-length')) > 12000) return NextResponse.json({ error: 'invalid' }, { status: 400 });
    const body = await req.json();
    const credential = validateCatalogCredential(body.credential || process.env.TMDB_API_TOKEN || process.env.TMDB_API_KEY);
    const kind: MediaKind | undefined = body.kind === 'movie' || body.kind === 'tv' ? body.kind : undefined;
    let result;
    if (body.action === 'test') { await testCatalog(credential); result = { ok: true }; }
    else if (body.action === 'details' && kind && Number.isSafeInteger(body.id) && body.id > 0) {
      result = { media: await catalogDetails(body.id, kind, credential) };
    } else if (['search', 'resolve'].includes(body.action) && typeof body.title === 'string' &&
      body.title.trim().length > 0 && body.title.length <= 100) {
      const title = body.title.trim();
      const year = typeof body.year === 'string' && /^\d{4}$/.test(body.year) ? body.year : undefined;
      result = body.action === 'search' ? { candidates: await searchCatalog(title, credential, kind) }
        : { media: await resolveCatalog(title, credential, year, kind) };
    } else return NextResponse.json({ error: 'invalid' }, { status: 400 });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const code = error instanceof CatalogError ? error.code : error instanceof SyntaxError ? 'invalid' : 'unavailable';
    return NextResponse.json({ error: code }, { status: code === 'credential' ? 422 : code === 'invalid' ? 400 : 502 });
  }
}
