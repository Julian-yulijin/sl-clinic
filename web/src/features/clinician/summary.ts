import type { Clip } from '../../shared/api/types';

export const FLAG_LABELS: Record<string, string> = {
  time: '时间',
  negation: '否定',
  uncertain: '含义不确定',
  low_confidence: '低置信度',
  out_of_vocab: '词表外动作',
  allergy: '过敏信息',
  medication: '用药信息',
  correction_failed: '校订失败，已保留原文',
};

export function flagLabel(flag: string): string {
  return Object.hasOwn(FLAG_LABELS, flag) ? FLAG_LABELS[flag] : flag;
}

export type ReviewSummary = {
  pending: number;
  allergy: Clip[];
  medication: Clip[];
  uncertain: Clip[];
  negation: number;
  time: number;
};

export function summarizeClips(clips: Clip[]): ReviewSummary {
  return {
    pending: clips.filter((clip) => clip.status === 'completed' && clip.reviewStatus === 'pending')
      .length,
    allergy: clips.filter((clip) => clip.reviewFlags.includes('allergy')),
    medication: clips.filter((clip) => clip.reviewFlags.includes('medication')),
    uncertain: clips.filter((clip) =>
      clip.reviewFlags.some((flag) =>
        ['uncertain', 'low_confidence', 'out_of_vocab'].includes(flag),
      ),
    ),
    negation: clips.filter((clip) => clip.reviewFlags.includes('negation')).length,
    time: clips.filter((clip) => clip.reviewFlags.includes('time')).length,
  };
}

export function reviewText(clip: Clip) {
  return clip.reviewFlags.includes('correction_failed')
    ? clip.rawText
    : clip.correctedText || clip.rawText;
}
