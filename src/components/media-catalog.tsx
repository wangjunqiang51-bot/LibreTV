'use client';

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from './auth';
import { useLanguage } from './language';
import { subtitleQuery } from '@/lib/subtitles';
import { useInView } from './use-in-view';
import { catalogLookup, displayMedia, type CatalogResult } from '@/lib/media-catalog';

const storageKey = 'libretv-tmdb-credential';
const CatalogContext = createContext({
  enabled: false, credential: '', revision: 0,
  save: (_value: string) => { void _value; },
});
const errorMessages: Record<string, string> = {
  credential: '电影资料密钥无效，请检查设置。',
  unavailable: '电影资料暂时无法连接，请稍后重试。',
  invalid: '电影资料请求无效。',
};
export async function catalogRequest(body: Record<string, unknown>, credential: string, signal?: AbortSignal): Promise<CatalogResult> {
  const response = await fetch('/api/metadata', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, credential }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(errorMessages[data.error] || errorMessages.unavailable);
  return data;
}
export function MediaCatalogProvider({ children }: { children: ReactNode }) {
  const { verified } = useAuth();
  const [credential, setCredential] = useState('');
  const [revision, setRevision] = useState(0);
  const [serverConfigured, setServerConfigured] = useState(false);
  useEffect(() => {
    try { setCredential(localStorage.getItem(storageKey) || ''); } catch {}
  }, []);
  useEffect(() => {
    if (!verified) return;
    const controller = new AbortController();
    fetch('/api/metadata', { signal: controller.signal }).then(r => r.ok ? r.json() : null)
      .then(d => { if (d) setServerConfigured(Boolean(d.configured)); }).catch(() => {});
    return () => controller.abort();
  }, [verified]);
  const value = useMemo(() => ({
    credential, revision, enabled: verified && Boolean(credential || serverConfigured),
    save: (next: string) => {
      try { if (next) localStorage.setItem(storageKey, next); else localStorage.removeItem(storageKey); } catch {}
      setCredential(next); setRevision(n => n + 1);
    },
  }), [credential, revision, verified, serverConfigured]);
  return <CatalogContext.Provider value={value}>{children}</CatalogContext.Provider>;
}
export const useMediaCatalog = () => useContext(CatalogContext);

// Bound metadata concurrency independently from the existing video-source searches.
let active = 0;
const waiting: (() => void)[] = [];
async function withCatalogSlot<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  await new Promise<void>(resolve => {
    const acquire = () => { active++; resolve(); };
    if (active < 4) acquire(); else waiting.push(acquire);
  });
  try {
    if (signal.aborted) throw signal.reason;
    return await run();
  }
  finally { active--; waiting.shift()?.(); }
}
export function useLocalizedMedia(title: string, year?: string, type?: string, visible = true) {
  const { language } = useLanguage();
  const catalog = useMediaCatalog();
  const lookup = catalogLookup(title, year, type);
  const query = useQuery({
    queryKey: ['catalog-media', lookup.title, lookup.year, lookup.kind, catalog.revision],
    queryFn: ({ signal }) => withCatalogSlot(signal,
      () => catalogRequest({ action: 'resolve', ...lookup }, catalog.credential, signal)),
    enabled: catalog.enabled && visible && Boolean(lookup.title), retry: false, staleTime: 24 * 60 * 60_000,
  });
  const media = catalog.enabled ? query.data?.media : undefined;
  const season = title.match(/(?:第\s*([零〇一二三四五六七八九十\d]+)\s*季|\bSeason\s*(\d+)\b|\bS(\d{1,2})\b)/i)?.[0];
  const seasonNumber = season ? subtitleQuery(title, undefined, '', 1).season : undefined;
  const suffix = season ? ' · ' + (language === 'zh' ? season
    : language === 'ja' ? 'シーズン' + seasonNumber : 'Season ' + seasonNumber) : '';
  return { ...query, media, title: displayMedia(media, language, title) + (media ? suffix : ''),
    overview: media?.titles[language].overview || media?.titles.en.overview };
}
export function LocalizedTitle({ title, year, type }: { title: string; year?: string; type?: string }) {
  const { ref, inView } = useInView<HTMLSpanElement>();
  const result = useLocalizedMedia(title, year, type, inView);
  return <span ref={ref}>{result.title}</span>;
}

export function MediaCatalogSettings() {
  const { tr } = useLanguage();
  const catalog = useMediaCatalog();
  const [value, setValue] = useState(catalog.credential);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  return <section className="space-y-4">
    <h2 className="font-semibold">{tr('多语言电影资料')}</h2>
    <p className="text-sm text-muted">{tr('连接 TMDB 后，片名和简介会跟随界面语言，并支持用中文、日文或英文查找影片。')}</p>
    <form className="space-y-3" onSubmit={async e => {
      e.preventDefault(); setBusy(true); setStatus('');
      try {
        await catalogRequest({ action: 'test' }, value.trim());
        catalog.save(value.trim()); setStatus('电影资料已连接');
      } catch (error) { setStatus(error instanceof Error ? error.message : '电影资料暂时无法连接，请稍后重试。'); }
      finally { setBusy(false); }
    }}>
      <label className="block text-sm">{tr('TMDB API 密钥或读取令牌')}
        <input type="password" className="input w-full mt-1" autoComplete="off" spellCheck={false}
          value={value} onChange={e => setValue(e.target.value)} placeholder={tr('粘贴 API Key 或 API Read Access Token')} />
      </label>
      <p className="text-xs text-muted">{tr('手动填写的密钥保存在本设备，通过本站服务器连接 TMDB。也可由管理员配置 TMDB_API_TOKEN。')}</p>
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary btn-sm" disabled={busy}>{tr(busy ? '检查中…' : '验证并保存')}</button>
        <button className="btn-ghost btn-sm" type="button" onClick={() => {
          setValue(''); catalog.save(''); setStatus('已清除本设备密钥');
        }}>{tr('清除本设备密钥')}</button>
        <a className="btn-ghost btn-sm" href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener noreferrer">{tr('获取 TMDB 密钥')}</a>
      </div>
    </form>
    <p className="text-sm" role="status">{tr(status || (catalog.enabled ? '电影资料已连接' : '尚未连接电影资料'))}</p>
    <p className="text-xs text-muted">{tr('缺少译名或无法确定同名作品时显示原始资料。字幕内容仍取决于字幕源是否提供所选语言。')}</p>
    <a href="https://www.themoviedb.org/" target="_blank" rel="noopener noreferrer" className="inline-block">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/attribution/tmdb.svg" alt="TMDB" width="110" height="20" />
    </a>
    <p className="text-xs text-muted">This product uses the TMDB API but is not endorsed or certified by TMDB.</p>
  </section>;
}
