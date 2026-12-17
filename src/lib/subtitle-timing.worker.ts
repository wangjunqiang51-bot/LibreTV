import { alignSubtitle, subtitleRanges, type TimeRange } from './subtitle-timing';

export interface TimingRequest {
  reference: TimeRange[];
  candidates: string[];
  duration: number;
}

self.onmessage = (event: MessageEvent<TimingRequest>) => {
  const { reference, candidates, duration } = event.data;
  self.postMessage(candidates.map(vtt => alignSubtitle(reference, subtitleRanges(vtt), duration)));
};
