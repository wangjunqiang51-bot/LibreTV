import { db, type SubtitleVersionEntry } from './db';
import type { SubtitleLanguage } from './subtitles';

const lifetime = 14 * 24 * 60 * 60 * 1000;
const maxEntries = 48;

export async function subtitleVersionKey(playbackVersion: string): Promise<string | undefined> {
  try {
    const bytes = new TextEncoder().encode(playbackVersion);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return undefined;
  }
}

export async function readSubtitleVersions(version: string): Promise<SubtitleVersionEntry[]> {
  try {
    const entries = await db.subtitles.where('version').equals(version).toArray();
    return entries.filter(entry => entry.savedAt > Date.now() - lifetime);
  } catch {
    return [];
  }
}

export async function rememberSubtitleVersion(version: string, language: SubtitleLanguage, duration: number,
  vtt: string, manuallyVerified: boolean): Promise<boolean> {
  if (!Number.isFinite(duration) || duration <= 0 || vtt.length > 256 * 1024) return false;
  try {
    await db.transaction('rw', db.subtitles, async () => {
      const key = version + ':' + language;
      const previous = await db.subtitles.get(key);
      if (!manuallyVerified && previous?.manuallyVerified && matchesPlaybackDuration(previous.duration, duration)
          && previous.savedAt > Date.now() - lifetime) return;
      await db.subtitles.put({ key, version, language, duration, vtt, manuallyVerified, savedAt: Date.now() });
      await db.subtitles.where('savedAt').below(Date.now() - lifetime).delete();
      const excess = await db.subtitles.count() - maxEntries;
      if (excess > 0) await db.subtitles.orderBy('savedAt').limit(excess).delete();
    });
    return true;
  } catch {
    return false;
  }
}

export function matchesPlaybackDuration(saved: number, duration: number): boolean {
  return Number.isFinite(duration) && duration > 0 && Math.abs(saved - duration) <= 0.7;
}
