import { describe, expect, it } from 'vitest';
import type { Clip, Snapshot } from '../src/shared/api/types';
import { mergeClips, mergeSnapshot } from '../src/shared/merge';

const clip: Clip = {
  clipId: 'one',
  sessionId: 's',
  streamId: 'r',
  streamOrder: 1,
  sequence: 1,
  startMs: 0,
  endMs: 3000,
  source: 'mock',
  modelVersion: null,
  inferenceMs: null,
  recordingAvailable: false,
  status: 'completed',
  version: 4,
  rawText: '没有药物过敏',
  correctedText: '没有药物过敏',
  reviewFlags: ['negation'],
  reviewStatus: 'pending',
  reviewNote: '',
  error: null,
};
describe('snapshot recovery', () => {
  it('keeps newer results when an older snapshot arrives after a push', () => {
    const reviewed = { ...clip, version: 5, reviewStatus: 'confirmed' as const };
    expect(mergeClips([reviewed], [clip])).toEqual([reviewed]);
    expect(mergeClips([clip], [reviewed, reviewed])).toEqual([reviewed]);
  });
  it('orders by recording stream and segment sequence, not arrival order', () => {
    const next = { ...clip, clipId: 'two', streamOrder: 2 };
    expect(mergeClips([next], [clip]).map((item) => item.clipId)).toEqual(['one', 'two']);
  });
  it('does not restore a completed stream to recording', () => {
    const full: Snapshot = {
      sessionId: 's',
      paired: true,
      context: { scenario: 'emergency', allergyStatus: 'unknown', version: 1 },
      clips: [clip],
      streams: [{ streamId: 'r', ordinal: 1, state: 'completed', bytesReceived: 300 }],
    };
    const stale: Snapshot = {
      ...full,
      paired: false,
      context: { scenario: 'routine', allergyStatus: 'unchecked', version: 0 },
      clips: [],
      streams: [{ ...full.streams[0], state: 'recording', bytesReceived: 0 }],
    };
    expect(mergeSnapshot(full, stale)).toEqual(full);
  });
});
