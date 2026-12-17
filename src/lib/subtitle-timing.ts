export interface TimeRange { start: number; end: number }
export interface Alignment { offset: number; rate: number; confidence: number }

const timestamp = '(?:(\\d{1,3}):)?(\\d{2}):(\\d{2})[.,](\\d{3})';
const timingLine = new RegExp('^' + timestamp + '\\s+-->\\s+' + timestamp + '(?=\\s|$)', 'gm');

function seconds(parts: string[]): number {
  const [hours, minutes, secs, millis] = parts;
  return Number(hours || 0) * 3600 + Number(minutes) * 60 + Number(secs) + Number(millis) / 1000;
}

export function subtitleRanges(vtt: string): TimeRange[] {
  return Array.from(vtt.matchAll(timingLine), match => ({
    start: seconds(match.slice(1, 5)), end: seconds(match.slice(5, 9)),
  })).filter(({ start, end }) => end > start);
}

function webVttTime(time: number): string {
  const millis = Math.round(Math.max(time, 0) * 1000);
  return [Math.floor(millis / 3600000), Math.floor(millis / 60000) % 60, Math.floor(millis / 1000) % 60]
    .map(part => String(part).padStart(2, '0')).join(':') + '.' + String(millis % 1000).padStart(3, '0');
}

export function retimeWebVtt(vtt: string, offset: number, rate = 1): string {
  return vtt.split(/\n{2,}/).flatMap(block => {
    if (/^(WEBVTT|NOTE|STYLE|REGION)(\s|$)/.test(block)) return [block];
    let visible = true;
    const shifted = block.replace(timingLine, (_line, ...parts: string[]) => {
      const start = seconds(parts.slice(0, 4)) * rate + offset;
      const end = seconds(parts.slice(4, 8)) * rate + offset;
      visible = end > Math.max(0, start);
      return webVttTime(start) + ' --> ' + webVttTime(end);
    });
    return visible ? [shifted] : [];
  }).join('\n\n');
}

const binsPerSecond = 8;
const maxOffset = 360 * binsPerSecond;
const maxDuration = 6 * 3600;

function speechBins(ranges: TimeRange[], seconds: number): Uint8Array {
  const bins = new Uint8Array(Math.ceil(seconds * binsPerSecond));
  for (const { start, end } of ranges) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 25) continue;
    bins.fill(1, Math.max(0, Math.min(bins.length, Math.round(start * binsPerSecond))),
      Math.max(0, Math.min(bins.length, Math.round(end * binsPerSecond))));
  }
  return bins;
}

interface Window { center: number; start: number; end: number; active: number[] }

function activeWindow(ref: Uint8Array, fraction: number): Window | undefined {
  const middle = Math.round(ref.length * fraction);
  const radius = Math.min(16 * binsPerSecond, Math.floor(ref.length * 0.055));
  // Choose a dialogue-rich window nearby instead of forcing the comparison onto a quiet scene.
  for (const shift of [0, -1, 1, -2, 2]) {
    const center = middle + shift * Math.min(2 * radius, Math.round(ref.length * 0.035));
    const start = Math.max(0, center - radius);
    const end = Math.min(ref.length, center + radius);
    const active: number[] = [];
    let starts = 0;
    for (let i = start; i < end; i++) {
      if (!ref[i]) continue;
      active.push(i);
      if (!ref[i - 1]) starts++;
    }
    const coverage = active.length / (end - start);
    if (starts >= 5 && coverage >= 0.15 && coverage <= 0.75) {
      return { center, start, end, active };
    }
  }
}

// Fit a single timeline only if five independent parts support it. A mid-film
// cut usually changes the local shifts, in which case the caller leaves the
// subtitle available for manual selection instead of silently applying a bad fit.
export function alignSubtitle(reference: TimeRange[], candidate: TimeRange[], duration: number): Alignment | undefined {
  if (!Number.isFinite(duration) || duration < 100 || duration > maxDuration ||
      reference.length < 30 || candidate.length < 30) return;
  const ref = speechBins(reference, duration);
  const windows = [0.13, 0.31, 0.5, 0.69, 0.87].map(fraction => activeWindow(ref, fraction));
  if (!windows.every((window): window is Window => window !== undefined)) return;
  // A whole window must be comparable even at the usual PAL/film rate changes.
  for (const scale of [1, 24 / 25, 25 / 24, 23.976 / 25, 25 / 23.976]) {
    const scaled = scale === 1 ? candidate : candidate.map(({ start, end }) => ({ start: start * scale, end: end * scale }));
    const match = compareWindows(windows, speechBins(scaled, duration + maxOffset / binsPerSecond));
    if (match) return { ...match, rate: match.rate * scale };
  }
}

function compareWindows(windows: Window[], input: Uint8Array): Alignment | undefined {
  const prefix = new Uint32Array(input.length + 1);
  for (let i = 0; i < input.length; i++) prefix[i + 1] = prefix[i] + input[i];

  const anchors: { center: number; offset: number; score: number }[] = [];
  for (const window of windows) {
    const firstShift = Math.max(-maxOffset, -window.start);
    const lastShift = Math.min(maxOffset, input.length - window.end);
    const scores = new Float32Array(lastShift - firstShift + 1);
    let peak = 0;
    let bestShift = 0;
    for (let shift = firstShift; shift <= lastShift; shift++) {
      const occupancy = prefix[window.end + shift] - prefix[window.start + shift];
      if (occupancy < window.active.length * 0.45 || occupancy > window.active.length * 2.1) continue;
      let overlap = 0;
      for (const point of window.active) overlap += input[point + shift];
      const score = 2 * overlap / (window.active.length + occupancy);
      scores[shift - firstShift] = score;
      if (score > peak) { peak = score; bestShift = shift; }
    }
    if (peak < 0.68 || scores.some((score, index) =>
      Math.abs(index + firstShift - bestShift) >= 2 * binsPerSecond && score > peak - 0.055)) return;
    anchors.push({ center: window.center, offset: -bestShift, score: peak });
  }

  const middle = anchors[2];
  const variance = anchors.reduce((sum, anchor) => sum + (anchor.center - middle.center) ** 2, 0);
  if (!variance) return;
  const slope = anchors.reduce((sum, anchor) =>
    sum + (anchor.center - middle.center) * (anchor.offset - middle.offset), 0) / variance;
  const intercept = anchors.reduce((sum, anchor) => sum + anchor.offset - slope * anchor.center, 0) / anchors.length;
  if (Math.abs(slope) > 0.055 ||
      anchors.some(anchor => Math.abs(anchor.offset - (intercept + slope * anchor.center)) > 0.55 * binsPerSecond)) return;
  const rate = 1 / (1 - slope);
  return { rate, offset: intercept * rate / binsPerSecond, confidence: Math.min(...anchors.map(anchor => anchor.score)) };
}
