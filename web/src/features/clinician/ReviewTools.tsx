import { useEffect, useState } from 'react';
import type { Clip, ReviewContext, SessionCredential } from '../../shared/api/types';
import { getInferenceHealth, getRecording, retryClip, saveContext } from '../../shared/api/http';
import { errorMessage } from '../../shared/session';

export const allergy = { unchecked: '未核对', yes: '有', no: '无', unknown: '不清楚' } as const;
export function ReviewBar({
  session,
  context,
  preview,
  onSave,
  pending,
}: {
  session: SessionCredential;
  context: ReviewContext | null;
  preview: boolean;
  onSave: (value: ReviewContext) => void;
  pending: number;
}) {
  const value = context ?? { scenario: 'routine', allergyStatus: 'unchecked', version: 0 };
  const emergency = value.scenario === 'emergency';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(patch: Partial<Pick<ReviewContext, 'scenario' | 'allergyStatus'>>) {
    setBusy(true);
    setError('');
    try {
      const next = { ...value, ...patch };
      onSave(preview ? { ...next, version: value.version + 1 } : await saveContext(session, next));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="review-bar" aria-label="问诊场景与药物过敏核对">
      <div role="group" aria-label="问诊场景">
        {(['routine', 'emergency'] as const).map((s) => (
          <button
            key={s}
            disabled={busy}
            aria-pressed={value.scenario === s}
            onClick={() => void save({ scenario: s })}
          >
            {s === 'routine' ? '普通问诊' : '急诊核对'}
          </button>
        ))}
      </div>
      <strong className={value.allergyStatus === 'yes' ? 'allergy-positive' : ''}>
        药物过敏 · {allergy[value.allergyStatus]}
      </strong>
      {emergency && (
        <>
          <div role="group" aria-label="与患者核实药物过敏后选择">
            {(['yes', 'no', 'unknown', 'unchecked'] as const).map((a) => (
              <button
                key={a}
                disabled={busy}
                aria-pressed={value.allergyStatus === a}
                onClick={() => void save({ allergyStatus: a })}
              >
                {allergy[a]}
              </button>
            ))}
          </div>
          <span>待核对 {pending} 句 · 请与患者核实后填写。</span>
        </>
      )}
      {error && <span role="alert">{error}</span>}
    </section>
  );
}

export function ServiceCheck() {
  const [count, setCount] = useState(0);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let active = true;
    void getInferenceHealth()
      .then((result) => {
        if (active)
          setMessage(
            result.status === 'ready'
              ? '推理就绪 · ' + result.modelVersion
              : '推理不可用，请检查 SSH 隧道与服务',
          );
      })
      .catch(() => {
        if (active) setMessage('无法检查推理服务');
      });
    return () => {
      active = false;
    };
  }, [count]);
  return (
    <div
      className="service-check"
      data-ready={!message ? 'checking' : message.startsWith('推理就绪') ? 'yes' : 'no'}
    >
      <span aria-live="polite">{message || '正在检查推理服务…'}</span>
      <button
        disabled={!message}
        onClick={() => {
          setMessage('');
          setCount(count + 1);
        }}
      >
        重新检测
      </button>
    </div>
  );
}

function Player({ clip, token, onClose }: { clip: Clip; token: string; onClose: () => void }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  const { clipId, sessionId } = clip;
  useEffect(() => {
    const controller = new AbortController();
    let src = '';
    void getRecording({ clipId, sessionId }, token, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        src = URL.createObjectURL(blob);
        setUrl(src);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      if (src) URL.revokeObjectURL(src);
    };
  }, [clipId, sessionId, token]);
  return (
    <>
      {failed ? (
        <span role="alert">无法播放，请检查录制文件或浏览器格式支持。</span>
      ) : url ? (
        <video
          src={url}
          className="clip-player"
          playsInline
          controls
          aria-label="本段原视频"
          onError={() => setFailed(true)}
        />
      ) : (
        <span>正在读取…</span>
      )}
      <button onClick={onClose}>关闭回放</button>
    </>
  );
}

export function RecordingReview({
  clip,
  token,
  onRetry,
}: {
  clip: Clip;
  token: string;
  onRetry: (clip: Clip) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function retry() {
    setBusy(true);
    setError('');
    try {
      onRetry(await retryClip(clip, token));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="recording-review">
      {clip.modelVersion && (
        <small>
          模型 {clip.modelVersion}
          {clip.inferenceMs != null &&
            ' · 服务端处理 ' + (clip.inferenceMs / 1000).toFixed(2) + ' 秒'}
        </small>
      )}
      {clip.recordingAvailable ? (
        open ? (
          <Player clip={clip} token={token} onClose={() => setOpen(false)} />
        ) : (
          <button onClick={() => setOpen(true)}>回放原视频</button>
        )
      ) : (
        <span>暂无原视频</span>
      )}
      {clip.recordingAvailable && clip.status === 'failed' && (
        <>
          <button onClick={() => void retry()} disabled={busy}>
            重新翻译原视频
          </button>
          {error && <span role="alert">{error}</span>}
        </>
      )}
    </div>
  );
}
