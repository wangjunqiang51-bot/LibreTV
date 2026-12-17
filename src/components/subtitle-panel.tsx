'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from './language';
import { useEmbeddedSubtitles, useSubtitleVersions, useVerifiedSubtitle } from './use-subtitle-playback';
import { matchesPlaybackDuration, rememberSubtitleVersion } from '@/lib/subtitle-cache';
import { retimeWebVtt } from '@/lib/subtitle-timing';
import { defaultManifest, httpsUrl, lookupSubtitles, manifestUrl, readRemote, toWebVtt,
  type SubtitleCandidate, type SubtitleLanguage, type SubtitleQuery } from '@/lib/subtitles';

const emptyCandidates: SubtitleCandidate[] = [];
const storageKey = 'libretv-subtitle-settings';
interface Preferences { language: 'auto' | SubtitleLanguage; auto: boolean; sources: string[] }
const defaults: Preferences = { language: 'auto', auto: true, sources: [] };
function readPreferences(): Preferences {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    return {
      language: ['en', 'zh', 'ja'].includes(data.language) ? data.language : 'auto',
      auto: data.auto !== false,
      sources: Array.isArray(data.sources) ? data.sources.filter((v: unknown) => {
        try { return typeof v === 'string' && manifestUrl(v) === v; } catch { return false; }
      }).slice(0, 8) : [],
    };
  } catch { return defaults; }
}
type Choice = { kind: 'auto' } | { kind: 'off' } | { kind: 'remote'; url: string } |
  { kind: 'file'; file: File };
type Status = 'loading' | 'none' | 'ready' | 'failed' | 'off' | 'unresolved' | 'episode' | 'native' | 'synced' | 'confirmed' | 'checking' | 'unverified';
const messages: Record<Status, string> = {
  episode: '未识别到季集，请在匹配设置中指定 IMDb编号:季:集。',
  unresolved: '未识别到影片，请指定 IMDb 编号后重试。',
  loading: '正在匹配字幕…', none: '已识别作品，字幕源未提供所选语言。可添加字幕源或导入文件。',
  native: '正在使用片源自带字幕', synced: '已自动校准', confirmed: '已使用你确认过的字幕',
  checking: '正在核对字幕时间轴…', unverified: '已找到候选字幕，请选一个版本检查时间轴。',
  ready: '字幕已加载', failed: '字幕读取失败，可换一个版本或导入文件。', off: '字幕已关闭',
};

export function SubtitlePanel({ video, query, playbackVersion, mediaReady }: {
  video: HTMLVideoElement; query: SubtitleQuery; playbackVersion: string; mediaReady: boolean;
}) {
  const { language, tr } = useLanguage();
  const [prefs, setPrefs] = useState<Preferences>(readPreferences);
  const lang = prefs.language === 'auto' ? language : prefs.language;
  const [input, setInput] = useState('');
  const [manifest, setManifest] = useState('');
  const [checking, setChecking] = useState(false);
  const [identity, setIdentity] = useState('');
  const [override, setOverride] = useState('');
  const [issue, setIssue] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [choice, setChoice] = useState<Choice>({ kind: prefs.auto ? 'auto' : 'off' });
  const [trackState, setTrackState] = useState<Status>('loading');
  const fileInput = useRef<HTMLInputElement>(null);
  const [duration, setDuration] = useState(0);
  const [offset, setOffset] = useState(0);
  const [manualTrack, setManualTrack] = useState<{ source: string | File; vtt: string }>();
  const [saved, setSaved] = useState(false);
  const activeDuration = mediaReady ? duration : 0;
  const embedded = useEmbeddedSubtitles(video, lang,
    choice.kind === 'auto' ? 'auto' : choice.kind === 'off' ? 'off' : 'manual', mediaReady);
  const { title, imdb, year, series, season, episode, openSubtitlesSeason, jimakuEntry } = query;
  const effective = useMemo<SubtitleQuery>(() => {
    if (!override) return { title, imdb, year, series, season, episode, openSubtitlesSeason, jimakuEntry };
    const [id, s, e] = override.split(':');
    return { title, imdb: id, series: Boolean(s), season: Number(s), episode: Number(e) };
  }, [title, imdb, year, series, season, episode, openSubtitlesSeason, jimakuEntry, override]);

  const cache = useSubtitleVersions(JSON.stringify([playbackVersion, override]));
  const hasSaved = cache.versions.some(entry => entry.language === lang && matchesPlaybackDuration(entry.duration, activeDuration));
  const lookup = useQuery({
    queryKey: ['subtitles', effective, lang, prefs.sources, attempt],
    queryFn: ({ signal }) => lookupSubtitles(effective, lang, [...prefs.sources, defaultManifest], signal),
    enabled: cache.loaded && mediaReady && (prefs.auto || attempt > 0) &&
      ((!embedded.preferred && !hasSaved) || attempt > 0),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const list = lookup.data ?? emptyCandidates;
  const verified = useVerifiedSubtitle(list, activeDuration, embedded, cache, lang, choice.kind === 'auto');
  const manualSource = choice.kind === 'remote' ? choice.url : choice.kind === 'file' ? choice.file : undefined;
  const file = choice.kind === 'file' ? choice.file : undefined;
  const manualVtt = manualTrack?.source === manualSource ? manualTrack?.vtt : undefined;
  const vtt = !mediaReady ? undefined
    : choice.kind === 'auto' && !embedded.preferred ? verified.vtt : manualVtt;

  useEffect(() => {
    const updateDuration = () => setDuration(Number.isFinite(video.duration) ? video.duration : 0);
    updateDuration();
    video.addEventListener('durationchange', updateDuration);
    video.addEventListener('loadedmetadata', updateDuration);
    return () => {
      video.removeEventListener('durationchange', updateDuration);
      video.removeEventListener('loadedmetadata', updateDuration);
    };
  }, [video, mediaReady]);

  function update(patch: Partial<Preferences>) {
    setPrefs(previous => ({ ...previous, ...patch }));
  }
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(prefs)); } catch {}
  }, [prefs]);
  useEffect(() => {
    if (!manualSource) return;
    const controller = new AbortController();
    setTrackState('loading');
    setManualTrack(undefined);
    void (async () => {
      if (typeof manualSource !== 'string' && manualSource.size > 4 * 1024 * 1024) throw new Error('file too large');
      const text = typeof manualSource === 'string' ? await readRemote(manualSource, controller.signal) : await manualSource.text();
      if (!controller.signal.aborted) setManualTrack({ source: manualSource, vtt: toWebVtt(text) });
    })().catch(() => { if (!controller.signal.aborted) setTrackState('failed'); });
    return () => controller.abort();
  }, [manualSource]);

  useEffect(() => {
    if (!vtt) return;
    const corrected = manualSource && offset ? retimeWebVtt(vtt, offset) : vtt;
    const objectUrl = URL.createObjectURL(new Blob([corrected], { type: 'text/vtt;charset=utf-8' }));
    const element = document.createElement('track');
    element.dataset.libretvSubtitle = '';
    element.kind = 'subtitles';
    element.label = file?.name || ({ zh: '中文', ja: '日本語', en: 'English' }[lang]);
    element.srclang = lang;
    element.onload = () => setTrackState(element.track.cues?.length ? 'ready' : 'failed');
    element.onerror = () => setTrackState('failed');
    setTrackState('loading');
    element.src = objectUrl;
    video.append(element);
    element.track.mode = 'showing';
    return () => {
      element.onload = null;
      element.onerror = null;
      element.track.mode = 'disabled';
      element.remove();
      URL.revokeObjectURL(objectUrl);
    };
  }, [video, vtt, file, lang, manualSource, offset]);

  let status: Status = lookup.isError
    ? lookup.error.message === 'unresolved-title' ? 'unresolved'
      : lookup.error.message === 'unresolved-episode' ? 'episode' : 'failed'
    : lookup.isSuccess ? 'none' : 'loading';
  if (choice.kind === 'off') status = 'off';
  else if (embedded.preferred) status = 'native';
  else if (manualSource) status = trackState;
  else if (vtt) status = trackState === 'ready' ? verified.manuallyVerified ? 'confirmed' : 'synced' : trackState;
  else if (verified.busy) status = 'checking';
  else if (list.length) status = 'unverified';

  function selectVersion(value: string) {
    setIssue('');
    setOffset(0);
    setSaved(false);
    setChoice(value === 'auto' ? { kind: 'auto' } : value === 'off' ? { kind: 'off' } : { kind: 'remote', url: value });
  }

  async function confirmSubtitle() {
    if (!cache.key || !manualVtt) return;
    const ok = await rememberSubtitleVersion(cache.key, lang, activeDuration, retimeWebVtt(manualVtt, offset), true);
    setSaved(ok);
    if (ok) cache.refresh();
    else setIssue('无法保存此字幕，请检查浏览器存储。');
  }

  return <details className="mt-3 rounded-lg border border-line px-3 py-2 text-sm">
    <summary className="cursor-pointer font-medium">{tr('字幕')} · <span role="status" className="text-muted">{tr(messages[status])}</span></summary>
    <div className="mt-3 grid gap-3">
      <label className="flex items-center gap-2"><input type="checkbox" checked={prefs.auto} onChange={e => {
        update({ auto: e.target.checked }); setChoice({ kind: e.target.checked ? 'auto' : 'off' });
        setAttempt(0);
      }} />{tr('自动匹配字幕')}</label>
      <div className="flex flex-wrap items-center gap-2">
        <label>{tr('字幕语言')} <select className="input" value={prefs.language} onChange={e => {
          update({ language: e.target.value as Preferences['language'] });
          selectVersion('auto');
          if (!prefs.auto) setAttempt(n => n + 1);
        }}>
          <option value="auto">{tr('跟随界面')}</option><option value="zh">中文</option>
          <option value="ja">日本語</option><option value="en">English</option>
        </select></label>
        <label className="min-w-0 flex-1">{tr('字幕版本')} <select className="input w-full" value={choice.kind === 'remote' ? choice.url : choice.kind}
          onChange={e => selectVersion(e.target.value)}>
          <option value="auto">{tr('自动选择')}</option><option value="off">{tr('关闭')}</option>
          {file && <option value="file">{file.name}</option>}
          {choice.kind === 'remote' && !list.some(c => c.url === choice.url) && <option value={choice.url}>{tr('字幕直链')}</option>}
          {list.map(c => <option key={c.url} value={c.url}>{c.label}</option>)}
        </select></label>
      </div>
      <form className="flex flex-wrap gap-2" onSubmit={e => {
        e.preventDefault();
        try { selectVersion(httpsUrl(input.trim())); } catch { setIssue('请输入有效的 HTTPS 地址'); }
      }}>
        <input className="input min-w-0 flex-1" aria-label={tr('字幕直链')} placeholder={tr('字幕直链（HTTPS，SRT 或 VTT）')}
          type="url" value={input} required onChange={e => setInput(e.target.value)} />
        <button className="btn-ghost btn-sm">{tr('加载链接')}</button>
        <button type="button" className="btn-ghost btn-sm" onClick={() => fileInput.current?.click()}>{tr('导入字幕文件')}</button>
        <input ref={fileInput} hidden type="file" accept=".srt,.vtt" onChange={e => {
          const picked = e.target.files?.[0];
          if (picked) { selectVersion('auto'); setChoice({ kind: 'file', file: picked }); }
          e.target.value = '';
        }} />
      </form>
      {manualVtt && <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost btn-sm" disabled={offset <= -300}
          onClick={() => { setOffset(value => value - 0.25); setSaved(false); }}>{tr('字幕提前 0.25 秒')}</button>
        <button type="button" className="btn-ghost btn-sm" disabled={offset >= 300}
          onClick={() => { setOffset(value => value + 0.25); setSaved(false); }}>{tr('字幕延后 0.25 秒')}</button>
        <span>{tr('偏移 {0} 秒', (offset > 0 ? '+' : '') + offset.toFixed(2))}</span>
        <button type="button" className="btn-ghost btn-sm" disabled={saved || !cache.key || activeDuration <= 0 || trackState !== 'ready'}
          onClick={() => void confirmSubtitle()}>{tr(saved ? '已记住当前版本' : '确认对齐并记住')}</button>
      </div>}
      <details className="text-muted"><summary className="cursor-pointer">{tr('字幕源与匹配设置')}</summary>
        <p className="my-2 text-xs">{tr('默认使用 OpenSubtitles v3；部分动漫补充 Jimaku 日文字幕。可添加 Stremio 字幕源，自定义源优先。')}</p>
        {prefs.sources.map(source => <div key={source} className="flex items-center gap-2">
          <span className="truncate">{source}</span><button className="btn-ghost btn-sm" onClick={() => update({ sources: prefs.sources.filter(s => s !== source) })}>{tr('删除')}</button>
        </div>)}
        <form className="flex gap-2" onSubmit={async e => {
          e.preventDefault();
          if (checking) return;
          let src: string;
          try { src = manifestUrl(manifest); }
          catch { setIssue('请输入以 /manifest.json 结尾的 HTTPS 地址'); return; }
          if (!prefs.sources.includes(src) && prefs.sources.length >= 8) { setIssue('最多可添加八个字幕源'); return; }
          setChecking(true);
          setIssue('');
          try {
            const data = JSON.parse(await readRemote(src, AbortSignal.timeout(10000), 256 * 1024));
            if (!Array.isArray(data.resources) || !data.resources.some((r: string | { name?: string }) =>
              r === 'subtitles' || (typeof r === 'object' && r?.name === 'subtitles'))) throw new Error('incompatible manifest');
            update({ sources: [src, ...prefs.sources.filter(s => s !== src)].filter(s => s !== defaultManifest) });
            setManifest(''); setAttempt(n => n + 1); setChoice({ kind: 'auto' });
          } catch { setIssue('无法读取字幕源，请确认它支持字幕和浏览器跨域访问。'); }
          finally { setChecking(false); }
        }}>
          <input type="url" required aria-label={tr('字幕源地址')} placeholder="https://…/manifest.json" className="input min-w-0 flex-1"
            value={manifest} onChange={e => setManifest(e.target.value)} />
          <button className="btn-ghost btn-sm" disabled={checking}>{tr(checking ? '检查中…' : '添加字幕源')}</button>
        </form>
        <form className="mt-2 flex flex-wrap gap-2" onSubmit={e => {
          e.preventDefault();
          const id = identity.trim();
          if (id && !/^tt\d{7,12}(:[1-9]\d*:[1-9]\d*)?$/.test(id)) { setIssue('请检查 IMDb 编号和季集格式'); return; }
          setOverride(id); setAttempt(n => n + 1); setChoice({ kind: 'auto' }); setIssue('');
        }}>
          <label className="flex-1 text-xs">{tr('指定作品（电影 tt编号；剧集 tt编号:季:集）')}
            <input className="input w-full" placeholder="tt0903747:1:1" value={identity} onChange={e => setIdentity(e.target.value)} />
          </label><button className="btn-ghost btn-sm self-end">{tr('重新匹配')}</button>
        </form>
      </details>
      {issue && <p role="alert" className="text-danger">{tr(issue)}</p>}
    </div>
  </details>;
}
