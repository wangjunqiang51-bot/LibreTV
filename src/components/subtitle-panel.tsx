'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from './language';
import { defaultManifest, httpsUrl, lookupSubtitles, manifestUrl, readRemote, toWebVtt,
  type SubtitleCandidate, type SubtitleLanguage, type SubtitleQuery } from '@/lib/subtitles';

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
type Status = 'loading' | 'none' | 'ready' | 'failed' | 'off' | 'unresolved' | 'episode';
const messages: Record<Status, string> = {
  episode: '未识别到季集，请在匹配设置中指定 IMDb编号:季:集。',
  unresolved: '未识别到影片，请指定 IMDb 编号后重试。',
  loading: '正在匹配字幕…', none: '已识别作品，字幕源未提供所选语言。可添加字幕源或导入文件。',
  ready: '字幕已加载', failed: '字幕读取失败，可换一个版本或导入文件。', off: '字幕已关闭',
};

export function SubtitlePanel({ video, query }: { video: HTMLVideoElement; query: SubtitleQuery }) {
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
  const [list, setList] = useState<SubtitleCandidate[]>([]);
  const [choice, setChoice] = useState<Choice>({ kind: prefs.auto ? 'auto' : 'off' });
  const [lookupState, setLookupState] = useState<Status>('loading');
  const [trackState, setTrackState] = useState<Status>('loading');
  const fileInput = useRef<HTMLInputElement>(null);
  const { title, imdb, year, series, season, episode, openSubtitlesSeason, jimakuEntry } = query;
  const effective = useMemo<SubtitleQuery>(() => {
    if (!override) return { title, imdb, year, series, season, episode, openSubtitlesSeason, jimakuEntry };
    const [id, s, e] = override.split(':');
    return { title, imdb: id, series: Boolean(s), season: Number(s), episode: Number(e) };
  }, [title, imdb, year, series, season, episode, openSubtitlesSeason, jimakuEntry, override]);

  function update(patch: Partial<Preferences>) {
    setPrefs(previous => ({ ...previous, ...patch }));
  }
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(prefs)); } catch {}
  }, [prefs]);
  useEffect(() => {
    const controller = new AbortController();
    setList([]);
    if (!prefs.auto && !attempt) { setLookupState('off'); return; }
    setLookupState('loading');
    lookupSubtitles(effective, lang, [...prefs.sources, defaultManifest], controller.signal)
      .then(hits => {
        if (controller.signal.aborted) return;
        setList(hits);
        setLookupState(hits.length ? 'ready' : 'none');
      }).catch(error => { if (!controller.signal.aborted) setLookupState(error instanceof Error && error.message === 'unresolved-title' ? 'unresolved'
        : error instanceof Error && error.message === 'unresolved-episode' ? 'episode' : 'failed'); });
    return () => controller.abort();
  }, [effective, prefs.auto, prefs.sources, lang, attempt]);

  const url = choice.kind === 'auto' ? list[0]?.url : choice.kind === 'remote' ? choice.url : undefined;
  const file = choice.kind === 'file' ? choice.file : undefined;
  useEffect(() => {
    if (!url && !file) return;
    const controller = new AbortController();
    let element: HTMLTrackElement | undefined;
    let objectUrl: string | undefined;
    setTrackState('loading');
    async function apply() {
      if (file && file.size > 4 * 1024 * 1024) throw new Error('file too large');
      const text = file ? await file.text() : await readRemote(url!, controller.signal);
      if (controller.signal.aborted) return;
      const vtt = toWebVtt(text);
      objectUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt;charset=utf-8' }));
      element = document.createElement('track');
      element.kind = 'subtitles';
      element.label = file?.name || ({ zh: '中文', ja: '日本語', en: 'English' }[lang]);
      element.srclang = lang;
      element.onload = () => {
        if (!controller.signal.aborted) setTrackState(element?.track.cues?.length ? 'ready' : 'failed');
      };
      element.onerror = () => { if (!controller.signal.aborted) setTrackState('failed'); };
      element.src = objectUrl;
      video.append(element);
      element.track.mode = 'showing';
    }
    apply().catch(() => { if (!controller.signal.aborted) setTrackState('failed'); });
    return () => {
      controller.abort();
      if (element) { element.track.mode = 'disabled'; element.remove(); }
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [video, url, file, lang]);

  const status = choice.kind === 'off' ? 'off' : url || file ? trackState : lookupState;
  const selectVersion = (value: string) => {
    setIssue('');
    setChoice(value === 'auto' ? { kind: 'auto' } : value === 'off' ? { kind: 'off' } : { kind: 'remote', url: value });
  };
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
          setChoice({ kind: 'auto' }); setAttempt(n => n + 1);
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
          if (picked) { setIssue(''); setChoice({ kind: 'file', file: picked }); }
          e.target.value = '';
        }} />
      </form>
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
