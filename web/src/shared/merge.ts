import type { Clip, Snapshot } from './api/types';

export function mergeClips(current: Clip[], incoming: Clip[]): Clip[] {
  const clips = new Map(current.map((clip) => [clip.clipId, clip]));
  for (const clip of incoming) {
    const previous = clips.get(clip.clipId);
    if (!previous || previous.version < clip.version) clips.set(clip.clipId, clip);
  }
  return [...clips.values()].sort(
    (a, b) => a.streamOrder - b.streamOrder || a.sequence - b.sequence,
  );
}
export function mergeSnapshot(current: Snapshot | null, incoming: Snapshot): Snapshot {
  if (!current || current.sessionId !== incoming.sessionId) return incoming;
  const streams = new Map(current.streams.map((stream) => [stream.streamId, stream]));
  for (const stream of incoming.streams) {
    const previous = streams.get(stream.streamId);
    if (!previous || previous.state === 'recording' || stream.state !== 'recording')
      streams.set(stream.streamId, stream);
  }
  return {
    ...incoming,
    context:
      current.context && (!incoming.context || current.context.version > incoming.context.version)
        ? current.context
        : incoming.context,
    paired: current.paired || incoming.paired,
    streams: [...streams.values()].sort((a, b) => a.ordinal - b.ordinal),
    clips: mergeClips(current.clips, incoming.clips),
  };
}
