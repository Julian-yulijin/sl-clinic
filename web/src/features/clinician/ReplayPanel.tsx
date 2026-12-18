import { reference, segmentAt } from './replay';
import { useEffect, useRef, useState } from 'react';
import { MOCK_REPLAY_CLIPS } from '../../shared/mock/fixtures';
import { Mark } from '../../shared/icons';
import { flagLabel } from './summary';

export function ReplayPanel({ onExit }: { onExit: () => void }) {
  const clips = reference?.clips ?? MOCK_REPLAY_CLIPS;
  const video = useRef<HTMLVideoElement>(null);
  const [message, setMessage] = useState('');
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [videoMissing, setVideoMissing] = useState(!reference);
  const clip = clips[index];

  function select(next: number) {
    const i = (next + clips.length) % clips.length;
    setIndex(i);
    if (video.current) video.current.currentTime = clips[i].startMs / 1000;
  }
  function fallback() {
    setVideoMissing(true);
    setPlaying(false);
    setMessage('视频不可用或时长与脚本不符，已切换为文字回放。');
  }
  function toggle() {
    const el = video.current;
    if (!el) {
      setPlaying(!playing);
      return;
    }
    if (!el.paused) {
      el.pause();
      return;
    }
    if (el.ended) select(0);
    void el.play().catch(() => setMessage('播放受阻，请使用视频控件。'));
  }
  useEffect(() => {
    if (!playing || !videoMissing) return;
    const timer = setTimeout(() => {
      if (index === clips.length - 1) {
        setPlaying(false);
        setIndex(0);
      } else setIndex((i) => i + 1);
    }, clip.endMs - clip.startMs);
    return () => clearTimeout(timer);
  }, [playing, videoMissing, index, clips.length, clip]);
  return (
    <main className="clinician-layout">
      <header className="app-header">
        <button className="wordmark" onClick={onExit}>
          <Mark />
          手语问诊
        </button>
        <div className="header-actions">
          <span className="mock-label">演示数据</span>
          <button onClick={onExit}>退出回放</button>
        </div>
      </header>
      <div className="session-heading">
        <div>
          <h1>CSL-Clinic 演示回放</h1>
          <p>
            {reference
              ? '只读参考译文，未调用实时推理。'
              : '当前为合成文字示例，尚未接入经确认的 CSL-Clinic 视频与参考译文。'}
          </p>
        </div>
        <span className="connection">
          第 {index + 1} / {clips.length} 段
        </span>
      </div>
      <div className="replay-body">
        <section className="replay-stage" aria-label="演示视频">
          {videoMissing ? (
            <p className="replay-placeholder">
              {message || '文字回放 · 播放后按片段时长展示示例。'}
            </p>
          ) : (
            <video
              className="replay-video"
              src="/replay/csl-clinic.mp4"
              controls
              ref={video}
              playsInline
              preload="metadata"
              aria-label="授权演示视频"
              onLoadedMetadata={(e) => {
                const el = e.currentTarget;
                if (
                  !Number.isFinite(el.duration) ||
                  Math.abs(el.duration * 1000 - clips[clips.length - 1].endMs) > 500
                )
                  fallback();
                else el.currentTime = clip.startMs / 1000;
              }}
              onTimeUpdate={(e) => setIndex(segmentAt(clips, e.currentTarget.currentTime * 1000))}
              onSeeked={(e) => setIndex(segmentAt(clips, e.currentTarget.currentTime * 1000))}
              onPlay={() => {
                setMessage('');
                setPlaying(true);
              }}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              onError={fallback}
            />
          )}
          {!videoMissing && message && <p role="status">{message}</p>}
          <div className="replay-controls">
            <button onClick={() => select(index - 1)}>上一段</button>
            <button className="primary" onClick={toggle}>
              {playing ? '暂停' : '播放'}
            </button>
            <button onClick={() => select(index + 1)}>下一段</button>
          </div>
        </section>
        <section className="replay-reading" aria-label="当前回放片段">
          <p className="replay-meta">
            <span>
              第 {clip.streamOrder} 次录制 · 第 {clip.sequence} 句
            </span>
            <span>来源：演示回放</span>
          </p>
          <h2 className="phrase">{clip.correctedText || clip.rawText}</h2>
          {clip.rawText && (
            <div className="raw">
              <span>识别原文</span>
              <p>{clip.rawText}</p>
            </div>
          )}
          {clip.reviewFlags.length > 0 && (
            <p className="attention">
              需核对：{clip.reviewFlags.map((flag) => flagLabel(flag)).join('、')}
            </p>
          )}
          <ol className="replay-list">
            {clips.map((item, itemIndex) => (
              <li key={item.clipId}>
                <button
                  className="clip-row"
                  aria-pressed={itemIndex === index}
                  onClick={() => select(itemIndex)}
                >
                  <span className="clip-number">
                    {item.streamOrder}-{item.sequence}
                  </span>
                  <span className="clip-text">{item.correctedText || item.rawText}</span>
                  <span className="clip-status">演示数据</span>
                </button>
              </li>
            ))}
          </ol>
          <p className="replay-usage">
            {reference
              ? reference.source + ' · ' + reference.usage
              : '来源为项目内置模拟剧本，仅限流程演示。'}
            回放数据不写入 MySQL，不参与真实复核。
          </p>
        </section>
      </div>
      <footer className="session-footer">
        <span>演示内容仅供流程说明</span>
        <span>不写入 MySQL，不参与真实复核</span>
      </footer>
    </main>
  );
}
