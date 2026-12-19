import { useEffect, useRef, useState } from 'react';
import { getHealth, joinSession } from '../../shared/api/http';
import { connectLive } from '../../shared/api/live';
import type { Health, SessionCredential } from '../../shared/api/types';
import { Brand, Icon, SignArt } from '../../app/ClinicArt';
import { errorMessage, loadSession, saveSession } from '../../shared/session';
import { browserRecorder, RecordingController, type RecordingState } from './recorder';

const labels: Record<RecordingState, string> = {
  idle: '准备好后，点击开始',
  starting: '正在连接摄像头',
  recording: '正在录制并上传',
  stopping: '正在发送最后片段',
  error: '录制已中断',
};

function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia)
    return Promise.reject(new Error('请在系统浏览器中通过 HTTPS 打开问诊链接。'));
  return navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: 'user',
      width: { ideal: 640 },
      height: { ideal: 480 },
      frameRate: { ideal: 15 },
    },
    audio: false,
  });
}
function cameraMessage(e: unknown) {
  if (e instanceof DOMException && e.name === 'NotAllowedError')
    return '摄像头权限被拒绝。请在浏览器设置中允许使用摄像头，再试一次。';
  if (e instanceof DOMException && e.name === 'NotReadableError')
    return '摄像头暂时不可用，请关闭其他使用相机的应用再试。';
  return errorMessage(e);
}
function Capture({
  session,
  pipeline,
}: {
  session: SessionCredential;
  pipeline: Health['pipeline'] | null;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const controller = useRef<RecordingController | null>(null);
  const [state, setState] = useState<RecordingState>('idle');
  const [error, setError] = useState('');
  const [sent, setSent] = useState(0);
  const [finished, setFinished] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const preview = useRef<MediaStream | null>(null);
  const request = useRef(0);
  const [framing, setFraming] = useState<'closed' | 'opening' | 'open'>('closed');
  function closePreview() {
    request.current++;
    if (preview.current) {
      preview.current.getTracks().forEach((t) => t.stop());
      preview.current = null;
      if (video.current) video.current.srcObject = null;
    }
    setFraming('closed');
  }
  async function frame() {
    if (framing !== 'closed') {
      closePreview();
      return;
    }
    const id = ++request.current;
    setFraming('opening');
    setError('');
    try {
      const stream = await openCamera();
      if (request.current !== id || !video.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      preview.current = stream;
      video.current.srcObject = stream;
      stream.getVideoTracks()[0]?.addEventListener(
        'ended',
        () => {
          if (preview.current === stream) closePreview();
        },
        { once: true },
      );
      setFraming('open');
    } catch (e) {
      if (request.current === id) {
        closePreview();
        setError(cameraMessage(e));
      }
    }
  }
  useEffect(() => {
    function hide() {
      if (document.hidden) closePreview();
    }
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      closePreview();
    };
  }, []);
  const previous = useRef<RecordingState>('idle');
  useEffect(() => {
    const recording = new RecordingController({
      getMedia: async () => {
        const ready = preview.current;
        preview.current = null;
        setFraming('closed');
        if (ready?.active) return ready;
        try {
          return await openCamera();
        } catch (e) {
          throw new Error(cameraMessage(e));
        }
      },
      connect: () => connectLive(session.sessionId, session.token),
      createRecorder: browserRecorder,
      onState(next, message) {
        if (previous.current === 'stopping' && next === 'idle') setSent((count) => count + 1);
        previous.current = next;
        if (next === 'recording') setSeconds(0);
        setState(next);
        setError(message || '');
      },
      onPreview(stream) {
        if (video.current) video.current.srcObject = stream;
      },
    });
    controller.current = recording;
    return () => recording.destroy();
  }, [session.sessionId, session.token]);

  useEffect(() => {
    if (state !== 'recording') return;
    const start = Date.now();

    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [state]);
  const active = state === 'recording' || state === 'stopping';
  const sentIdle = state === 'idle' && sent > 0;
  return (
    <section
      className="patient-body"
      data-stage={sentIdle ? 'sent' : active ? 'recording' : 'ready'}
    >
      {!sentIdle && (
        <div className="section-title">
          <h1>{active ? '请用手语表达' : state === 'error' ? '请重新录制' : '准备录制'}</h1>
          {active ? (
            <span className="time">
              {String(Math.floor(seconds / 60)).padStart(2, '0')}:
              {String(seconds % 60).padStart(2, '0')}
            </span>
          ) : (
            <span className="connection">已配对</span>
          )}
        </div>
      )}
      <div className="capture" hidden={sentIdle}>
        <video
          ref={video}
          autoPlay
          muted
          playsInline
          hidden={!active && framing !== 'open'}
          aria-label="摄像头实时预览"
          className="camera-video"
        />
        {!active && framing !== 'open' && (
          <div className="camera-empty">
            <SignArt />
            <strong>让双手和上半身入镜</strong>
            <p>手机放稳，每段只表达一句。</p>
          </div>
        )}
      </div>
      {sentIdle && (
        <div className="sent-hero">
          <div className="symbol">
            <Icon name="check" />
          </div>
          <h1>{finished ? '表达完成' : '视频已发送'}</h1>
        </div>
      )}
      <p className="record-status" role="status">
        {finished
          ? '已完成表达，请将手机交给医护'
          : sentIdle
            ? '已发送，等待医护核对'
            : framing === 'open'
              ? '仅预览，未录制或上传'
              : framing === 'opening'
                ? '请允许使用摄像头'
                : labels[state]}
      </p>
      {sentIdle && !finished && <p className="sent-note">已发送 {sent} 段。还有要说的吗？</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!sentIdle && (
        <p className="source-note">
          {active
            ? '表达完这一句，点击「结束录制」发送。'
            : pipeline === 'mock'
              ? '演示模式会上传视频，译文为模拟数据。'
              : pipeline === 'live'
                ? '开始后将录制并上传视频，结束后由模型翻译。'
                : '视频将上传，请先向医护确认翻译模式。'}
        </p>
      )}
      {finished ? (
        <div className="record-done">
          <strong>可以放下手机了</strong>
          <p>如需补充，可随时再录一段。</p>
          <button
            onClick={() => {
              setFinished(false);
              void controller.current!.start();
            }}
          >
            继续补充
          </button>
        </div>
      ) : (
        <div className="record-actions">
          <button
            className={
              active ? 'stop record-button' : sentIdle ? 'record-button' : 'primary record-button'
            }
            disabled={framing === 'opening' || state === 'starting' || state === 'stopping'}
            onClick={() => {
              if (active) controller.current!.stop();
              else void controller.current!.start();
            }}
          >
            <span aria-hidden="true" className="record-icon" />
            {state === 'stopping'
              ? '正在发送'
              : active
                ? '结束录制'
                : state === 'starting'
                  ? '正在连接'
                  : sentIdle
                    ? '继续补充一段'
                    : '开始录制'}
          </button>
          {!sentIdle && !active && state !== 'starting' && (
            <button onClick={() => void frame()}>
              {framing === 'closed' ? '先看取景' : framing === 'opening' ? '取消预览' : '关闭预览'}
            </button>
          )}
          {sentIdle && (
            <button className="primary record-finish" onClick={() => setFinished(true)}>
              完成表达
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function PatientPage() {
  const [pairToken] = useState(() => new URLSearchParams(location.hash.slice(1)).get('pair'));
  const [session, setSession] = useState<SessionCredential | null>(() =>
    pairToken ? null : loadSession('patient'),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pipeline, setPipeline] = useState<Health['pipeline'] | null>(null);
  useEffect(() => {
    let active = true;
    void getHealth()
      .then(({ pipeline: mode }) => {
        if (active) setPipeline(mode);
      })
      .catch(() => {
        if (active) setPipeline(null);
      });
    return () => {
      active = false;
    };
  }, [session]);
  async function join() {
    setBusy(true);
    setError('');
    try {
      const joined = await joinSession(pairToken!);
      const credential = { sessionId: joined.sessionId, token: joined.patientToken };
      saveSession('patient', credential);
      history.replaceState(null, '', location.pathname);
      setSession(credential);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="patient-layout">
      <header className="app-header">
        <Brand patient />
        <span className="mock-label">
          {pipeline === 'mock' ? '模拟演示' : pipeline === 'live' ? '整句翻译' : '模式未确认'}
        </span>
      </header>
      {session ? (
        <Capture session={session} pipeline={pipeline} />
      ) : (
        <section className="join-screen">
          <SignArt />
          <h1>{pairToken ? '加入本次问诊' : '扫码加入问诊'}</h1>
          {pairToken && <p>加入后可以先看取景。点击「开始录制」后，视频会上传到问诊系统。</p>}
          {pairToken ? (
            <button className="primary" disabled={busy} onClick={() => void join()}>
              {busy ? '正在加入' : '加入问诊'}
            </button>
          ) : (
            <p>请扫描医生平板上的二维码。</p>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </section>
      )}
    </main>
  );
}
