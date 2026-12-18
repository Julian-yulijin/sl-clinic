import { describe, expect, it } from 'vitest';
import { MOCK_CLIPS, MOCK_REPLAY_CLIPS } from '../src/shared/mock/fixtures';
import { readReplay, segmentAt } from '../src/features/clinician/replay';
import { flagLabel, reviewText, summarizeClips } from '../src/features/clinician/summary';

describe('clinician summary', () => {
  it('maps every standard review flag to Chinese and keeps unknown flags', () => {
    expect(flagLabel('time')).toBe('时间');
    expect(flagLabel('negation')).toBe('否定');
    expect(flagLabel('uncertain')).toBe('含义不确定');
    expect(flagLabel('low_confidence')).toBe('低置信度');
    expect(flagLabel('out_of_vocab')).toBe('词表外动作');
    expect(flagLabel('allergy')).toBe('过敏信息');
    expect(flagLabel('medication')).toBe('用药信息');
    expect(flagLabel('correction_failed')).toBe('校订失败，已保留原文');
    expect(flagLabel('new_flag')).toBe('new_flag');
  });

  it('counts pending, allergy, medication and uncertain clips', () => {
    const summary = summarizeClips(MOCK_CLIPS);
    expect(summary.pending).toBe(6);
    expect(summary.allergy.map((clip) => clip.clipId)).toEqual([
      'clip-1-2',
      'clip-1-3',
      'clip-3-1',
    ]);
    expect(summary.medication.map((clip) => clip.clipId)).toEqual(['clip-3-5']);
    expect(summary.uncertain.map((clip) => clip.clipId)).toEqual([
      'clip-1-3',
      'clip-3-2',
      'clip-3-3',
    ]);
    expect(summary.negation).toBe(3);
    expect(summary.time).toBe(4);
  });

  it('keeps replay clips read-only and clearly sourced', () => {
    expect(MOCK_REPLAY_CLIPS).toHaveLength(4);
    expect(MOCK_REPLAY_CLIPS.every((clip) => clip.source === 'replay')).toBe(true);
  });
});

describe('read-only demonstration', () => {
  it('rejects missing provenance and overlapping segments', () => {
    const segments = [{ endMs: 100, text: '示例', flags: [] }];
    expect(readReplay({ segments })).toBeNull();
    expect(
      readReplay({ source: 'demo', usage: '演示', segments: [...segments, ...segments] }),
    ).toBeNull();
  });
  it('uses only reference data and switches at the media boundary', () => {
    const value = readReplay({
      source: 'fixture',
      usage: '演示',
      segments: [
        { endMs: 100, text: '甲', flags: [] },
        { endMs: 250, text: '乙', flags: ['time'] },
      ],
    });
    if (!value) throw new Error('missing replay');
    expect(value.clips.every((c) => c.source === 'replay' && !c.rawText)).toBe(true);
    expect([0, 99, 100, 250].map((ms) => segmentAt(value.clips, ms))).toEqual([0, 0, 1, 1]);
  });
  it('never promotes failed corrections', () => {
    expect(
      reviewText({
        ...MOCK_CLIPS[0],
        reviewFlags: ['correction_failed'],
        correctedText: 'invalid',
      }),
    ).toBe(MOCK_CLIPS[0].rawText);
    expect(flagLabel('constructor')).toBe('constructor');
  });
});
