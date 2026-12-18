import type { Clip } from '../../shared/api/types';
import { MOCK_REPLAY_CLIPS } from '../../shared/mock/fixtures';

export function readReplay(data: unknown) {
  if (
    !data ||
    typeof data !== 'object' ||
    !('source' in data) ||
    typeof data.source !== 'string' ||
    !data.source.trim() ||
    !('usage' in data) ||
    typeof data.usage !== 'string' ||
    !data.usage.trim() ||
    !('segments' in data) ||
    !Array.isArray(data.segments) ||
    !data.segments.length
  )
    return null;
  const clips: Clip[] = [];
  let start = 0;
  for (const value of data.segments as unknown[]) {
    if (
      !value ||
      typeof value !== 'object' ||
      !('endMs' in value) ||
      typeof value.endMs !== 'number' ||
      !Number.isSafeInteger(value.endMs) ||
      value.endMs <= start ||
      !('text' in value) ||
      typeof value.text !== 'string' ||
      !value.text.trim() ||
      !('flags' in value) ||
      !Array.isArray(value.flags) ||
      !value.flags.every((v: unknown) => typeof v === 'string')
    )
      return null;
    const sequence = clips.length + 1;
    clips.push({
      ...MOCK_REPLAY_CLIPS[0],
      source: 'replay',
      clipId: 'reference-' + sequence,
      sequence,
      startMs: start,
      endMs: value.endMs,
      rawText: '',
      correctedText: value.text,
      reviewFlags: [...value.flags] as string[],
    });
    start = value.endMs;
  }
  return { source: data.source, usage: data.usage, clips };
}
export function segmentAt(clips: Clip[], ms: number) {
  const i = clips.findIndex((c) => ms < c.endMs);
  return i < 0 ? Math.max(0, clips.length - 1) : i;
}
const files = import.meta.glob<unknown>('./csl-clinic.json', { eager: true, import: 'default' });
export const reference = readReplay(files['./csl-clinic.json']);
