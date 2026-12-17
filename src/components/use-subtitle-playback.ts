'use client';

import { useCallback, useEffect, useState } from 'react';
import { matchesPlaybackDuration, readSubtitleVersions, rememberSubtitleVersion, subtitleVersionKey } from '@/lib/subtitle-cache';
import { readRemote, subtitleLanguage, toWebVtt, type SubtitleCandidate, type SubtitleLanguage } from '@/lib/subtitles';
import { retimeWebVtt, subtitleRanges, type Alignment, type TimeRange } from '@/lib/subtitle-timing';
import type { TimingRequest } from '@/lib/subtitle-timing.worker';
import type { SubtitleVersionEntry } from '@/lib/db';

interface Embedded {
  preferred?: TextTrack;
  reference?: TimeRange[];
}

export function useEmbeddedSubtitles(video: HTMLVideoElement, language: SubtitleLanguage,
  mode: 'auto' | 'manual' | 'off', ready: boolean): Embedded {
  const [snapshot, setSnapshot] = useState<{ language: SubtitleLanguage; tracks: Embedded }>();
  useEffect(() => {
    if (!ready) return;
    const list = video.textTracks;
    const original = new Map<TextTrack, TextTrackMode>();
    let preferred: TextTrack | undefined;
    let signature = '';
    function check() {
      const native = Array.from(list).filter(track => (track.kind === 'captions' || track.kind === 'subtitles')
        && !Array.from(video.querySelectorAll<HTMLTrackElement>('track[data-libretv-subtitle]')).some(element => element.track === track));
      const next = mode === 'auto' ? native.find(track => subtitleLanguage(track.language) === language) : undefined;
      const reference = mode === 'auto' && !next
        ? native.find(track => track.cues && track.cues.length > 0) ?? native[0] : undefined;
      for (const track of original.keys()) if (!native.includes(track)) original.delete(track);
      for (const track of native) {
        const desired = track === next ? 'showing' : track === reference ? 'hidden' : 'disabled';
        if (track.mode !== desired) {
          if (!original.has(track)) original.set(track, track.mode);
          track.mode = desired;
        }
      }
      const duration = video.duration;
      const cues = reference?.cues;
      const first = cues?.[0]?.startTime;
      const last = cues?.[(cues?.length ?? 0) - 1]?.endTime;
      // Streaming subtitle tracks are filled incrementally. One buffered scene
      // is not enough to verify the timing across the whole cut.
      const completeEnough = cues && cues.length >= 30 && first !== undefined && last !== undefined &&
        Number.isFinite(duration) && first <= duration * 0.17 && last >= duration * 0.83;
      const nextSignature = completeEnough ? [cues.length, first, last].join(':') : '';
      if (preferred !== next || signature !== nextSignature) {
        preferred = next;
        signature = nextSignature;
        setSnapshot({ language, tracks: { preferred, reference: completeEnough
          ? Array.from(cues, cue => ({ start: cue.startTime, end: cue.endTime })) : undefined } });
      } else if (!signature && !preferred) {
        setSnapshot(previous => previous?.language === language ? undefined : previous);
      }
    }
    check();
    list.addEventListener('addtrack', check);
    list.addEventListener('removetrack', check);
    const poll = mode === 'auto' ? window.setInterval(check, 2000) : undefined;
    return () => {
      window.clearInterval(poll);
      list.removeEventListener('addtrack', check);
      list.removeEventListener('removetrack', check);
      for (const [track, previous] of original) if (Array.from(list).includes(track)) track.mode = previous;
    };
  }, [video, language, mode, ready]);
  return mode === 'auto' && ready && snapshot?.language === language ? snapshot.tracks : {};
}

export function useSubtitleVersions(playbackVersion: string) {
  const [snapshot, setSnapshot] = useState<{ playbackVersion: string; key?: string; versions: SubtitleVersionEntry[] }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let canceled = false;
    void (async () => {
      const key = await subtitleVersionKey(playbackVersion);
      const versions = key ? await readSubtitleVersions(key) : [];
      if (!canceled) setSnapshot({ playbackVersion, key, versions });
    })();
    return () => { canceled = true; };
  }, [playbackVersion, revision]);
  const current = snapshot?.playbackVersion === playbackVersion ? snapshot : undefined;
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  return { versions: current?.versions ?? [], key: current?.key, loaded: Boolean(current), refresh };
}

async function verifyCandidates(reference: TimeRange[], candidates: string[], duration: number,
  signal: AbortSignal): Promise<(Alignment | undefined)[]> {
  signal.throwIfAborted();
  const worker = new Worker(new URL('../lib/subtitle-timing.worker.ts', import.meta.url));
  let abort: () => void = () => {};
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      worker.onmessage = (event: MessageEvent<(Alignment | undefined)[]>) => resolve(event.data);
      worker.onerror = () => reject(new Error('subtitle timing worker failed'));
      const request: TimingRequest = { reference, candidates, duration };
      worker.postMessage(request);
    });
  } finally {
    worker.terminate();
    signal.removeEventListener('abort', abort);
  }
}

export function useVerifiedSubtitle(list: SubtitleCandidate[], duration: number, embedded: Embedded,
  cache: ReturnType<typeof useSubtitleVersions>, language: SubtitleLanguage, enabled: boolean) {
  const [result, setResult] = useState<{ list: SubtitleCandidate[]; duration: number; language: SubtitleLanguage; vtt: string }>();
  const [busy, setBusy] = useState(false);
  const cached = cache.versions.find(entry => entry.language === language && matchesPlaybackDuration(entry.duration, duration));
  const other = cache.versions.find(entry => entry.language !== language && matchesPlaybackDuration(entry.duration, duration));
  const reference = embedded.reference;
  const preferred = embedded.preferred;
  const version = cache.key;
  const refresh = cache.refresh;

  useEffect(() => {
    if (!enabled || preferred || cached || !list.length || !Number.isFinite(duration) || (!reference && !other)) {
      setBusy(false);
      return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    setBusy(true);
    void (async () => {
      const settled = await Promise.allSettled(list.slice(0, 4).map(async candidate => toWebVtt(await readRemote(candidate.url, signal))));
      if (signal.aborted) return;
      const files = settled.flatMap(item => item.status === 'fulfilled' ? [item.value] : []);
      if (files.length === 0) return;
      const alignments = await verifyCandidates(reference ?? subtitleRanges(other!.vtt), files, duration, signal);
      if (signal.aborted) return;
      const ranked = alignments.flatMap((value, index) => value ? [{ ...value, index }] : [])
        .sort((a, b) => b.confidence - a.confidence);
      const best = ranked[0];
      if (!best) return;
      const vtt = retimeWebVtt(files[best.index], best.offset, best.rate);
      setResult({ list, duration, language, vtt });
      if (version && await rememberSubtitleVersion(version, language, duration, vtt, false) && !signal.aborted) refresh();
    })().catch(() => {}).finally(() => {
      if (!signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [list, duration, preferred, cached, other, reference, version, language, enabled, refresh]);

  return { vtt: cached?.vtt ?? (result?.list === list && result.language === language && matchesPlaybackDuration(result.duration, duration) ? result.vtt : undefined),
    manuallyVerified: cached?.manuallyVerified, busy };
}
