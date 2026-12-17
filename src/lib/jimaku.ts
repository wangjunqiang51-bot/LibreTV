import { fetchUpstream, getCache, setCache } from './fetch-utils';
import { readTextWithLimit } from './upstream-limits';

export interface JimakuFile { path: string; name: string; episode: number }
const entryId = 3336;
const entryRoot = '/entry/' + entryId + '/download/';

export function parseJimakuFiles(html: string): JimakuFile[] {
  const files = new Map<string, JimakuFile>();
  for (const match of html.matchAll(/href="([^"]+)"/g)) {
    const path = match[1];
    if (!path.startsWith(entryRoot) || path.slice(entryRoot.length).includes('/')) continue;
    let name: string;
    try { name = decodeURIComponent(path.slice(entryRoot.length)); } catch { continue; }
    if (!name.toLowerCase().endsWith('.srt')) continue;
    const episode = Number(name.match(/\bS04E(\d{2})(?!\d)/i)?.[1]);
    if (!Number.isInteger(episode) || episode < 1 || episode > 11) continue;
    const url = new URL(path, 'https://jimaku.cc');
    if (url.origin !== 'https://jimaku.cc' || !url.pathname.startsWith(entryRoot) ||
      url.search || url.hash || /[\\/]/.test(name)) continue;
    files.set(path, { path, name, episode });
  }
  return [...files.values()].sort((a, b) => {
    const priority = (name: string) => name.includes('Crunchyroll Retime') ? 0 : name.includes('Netflix.ja') ? 1 : 2;
    return priority(a.name) - priority(b.name) || a.name.localeCompare(b.name);
  });
}
export async function jimakuFiles(): Promise<JimakuFile[]> {
  const cached = getCache<JimakuFile[]>('jimaku:3336:files');
  if (cached) return cached;
  const response = await fetchUpstream('https://jimaku.cc/entry/3336', { timeoutMs: 8000, retries: 0 });
  if (!response.ok) throw new Error('Japanese subtitle source unavailable');
  const list = parseJimakuFiles(await readTextWithLimit(response, 512 * 1024, '字幕列表'));
  if (list.length) setCache('jimaku:3336:files', list, 60 * 60_000);
  return list;
}
export async function readJimakuFile(file: JimakuFile): Promise<string> {
  const response = await fetchUpstream('https://jimaku.cc' + file.path, { timeoutMs: 8000, retries: 0 });
  if (!response.ok) throw new Error('Japanese subtitle file unavailable');
  return readTextWithLimit(response, 4 * 1024 * 1024, '字幕文件');
}
