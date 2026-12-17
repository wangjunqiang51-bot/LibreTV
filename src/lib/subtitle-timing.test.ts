import { describe, expect, it } from 'vitest';
import { alignSubtitle, retimeWebVtt, subtitleRanges, type TimeRange } from './subtitle-timing';

const duration = 1440;
function dialogue(seed: number): TimeRange[] {
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const ranges: TimeRange[] = [];
  for (let start = 18; start < duration - 25;) {
    const length = 0.35 + random() * 2.4;
    ranges.push({ start, end: start + length });
    start += length + 0.42 + random() * 3;
  }
  return ranges;
}

describe('subtitle timeline verification', () => {
  const reference = dialogue(42);

  it('corrects a different intro without shifting the video', () => {
    const other = reference.map(({ start, end }) => ({ start: start + 3.5, end: end + 3.5 }));
    const match = alignSubtitle(reference, other, duration);
    expect(match?.offset).toBeCloseTo(-3.5, 1);
    expect(match?.rate).toBeCloseTo(1, 3);
  });

  it('checks all parts of the episode and corrects frame-rate drift', () => {
    const other = reference.map(({ start, end }) => ({ start: start * 1.042 + 2.3, end: end * 1.042 + 2.3 }));
    const match = alignSubtitle(reference, other, duration);
    expect(match?.rate).toBeCloseTo(1 / 1.042, 3);
    expect(Math.abs((match?.offset ?? 0) + 2.3 / 1.042)).toBeLessThan(0.5);
  });

  it('rejects a wrong episode and a different cut that changes the middle', () => {
    expect(alignSubtitle(reference, dialogue(99), duration)).toBeUndefined();
    const cut = reference.map(({ start, end }) => {
      const difference = start > duration / 2 ? 9 : 0;
      return { start: start + difference, end: end + difference };
    });
    expect(alignSubtitle(reference, cut, duration)).toBeUndefined();
  });

  it('rejects an embedded track that is still only partially buffered', () => {
    expect(alignSubtitle(reference.filter(cue => cue.end < 320), reference, duration)).toBeUndefined();
  });

  it('retimes WebVTT without rewriting its text or cue positioning', () => {
    const text = 'WEBVTT\n\n00:00:00.100 --> 00:00:00.200\nRemove\n\n' +
      'identifier\n00:01.250 --> 00:04.500 line:90%\nこんにちは\n';
    const shifted = retimeWebVtt(text, -1.5);
    expect(shifted).toBe('WEBVTT\n\nidentifier\n00:00:00.000 --> 00:00:03.000 line:90%\nこんにちは\n');
    expect(subtitleRanges(shifted)).toEqual([{ start: 0, end: 3 }]);
  });
});
