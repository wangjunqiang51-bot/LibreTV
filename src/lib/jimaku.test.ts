import { describe, expect, it } from 'vitest';
import { parseJimakuFiles } from './jimaku';

describe('verified Japanese anime subtitle entries', () => {
  it('extracts episode-specific SRT files and keeps different timing versions', () => {
    const files = parseJimakuFiles([
      '<a href="/entry/3336/download/%5BCrunchyroll%20Retime%5D%20Kimetsu%20no%20Yaiba%20-%20S04E01.srt">One</a>',
      '<a href="/entry/3336/download/Yaiba.S04E01.Netflix.ja%5Bcc%5D.srt">One Netflix</a>',
      '<a href="/entry/3336/download/Yaiba.S04E02.ja.srt">Two</a>',
    ].join(''));
    expect(files.filter(file => file.episode === 1)).toHaveLength(2);
    expect(files[0].name).toContain('Crunchyroll Retime');
    expect(files[2].episode).toBe(2);
  });
  it('rejects unsupported formats, other entries, path traversal and wrong episodes', () => {
    const paths = ['https://evil.example/a.srt', '/entry/9999/download/Yaiba.S04E01.srt',
      '/entry/3336/download/Yaiba.S04E01.ass', '/entry/3336/download/Yaiba.S03E01.srt',
      '/entry/3336/download/Yaiba.S04E12.srt', '/entry/3336/download/..%2FYaiba.S04E01.srt'];
    expect(parseJimakuFiles(paths.map(path => '<a href="' + path + '">link</a>').join(''))).toEqual([]);
  });
});
