import { useEffect, useRef, useState } from 'react';
import { getHealth, joinSession } from '../../shared/api/http';
import { connectLive } from '../../shared/api/live';
import type { Health, SessionCredential } from '../../shared/api/types';
import { CameraIcon } from '../../shared/icons';
import { errorMessage, loadSession, saveSession } from '../../shared/session';
import { browserRecorder, RecordingController, type RecordingState } from './recorder';

const labels: Record<RecordingState, string> = {
  idle: '准备好后，点击开始',
  starting: '正在连接摄像头',
  recording: '正在录制并上传',
  stopping: '正在发送最后片段',
  error: '录制已中断',
};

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
  const previous = useRef<RecordingState>('idle');
  useEffect(() => {
    const recording = new RecordingController({
      getMedia: () => {
        if (!navigator.mediaDevices?.getUserMedia)
          return Promise.reject(new Error('摄像头需要 HTTPS 或 localhost，请按真机联调说明连接'));
        return navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15 } },
          audio: false,
        });
      },
      connect: () => connectLive(session.sessionId, session.token),
      createRecorder: browserRecorder,
      onState(next, message) {
        if (previous.current === 'stopping' && next === 'idle') setSent((count) => count + 1);
        previous.current = next;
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
  const active = state === 'recording' || state === 'stopping';
  const sentIdle = state === 'idle' && sent > 0;
  return (
    <section className="patient-body">
      <div className="section-title">
        <h1>开始表达</h1>
        <span className="connection">已配对</span>
      </div>
      <div className="capture">
        <video
          ref={video}
          autoPlay
          muted
          playsInline
          hidden={!active}
          aria-label="摄像头实时预览"
          className="camera-video"
        />
        {!active && (
          <div className="camera-empty">
            <CameraIcon />
            <span>摄像头预览</span>
          </div>
        )}
      </div>
      <p className="record-status" role="status">
        {finished
          ? '已完成表达，请将手机交给医护'
          : sentIdle
            ? '已发送，等待医护核对'
            : labels[state]}
      </p>
      {sentIdle && !finished && (
        <p className="sent-note">已发送 {sent} 段；如还有内容，可以继续补充。</p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {finished ? (
        <div className="record-done">
          <strong>可以放下手机了</strong>
          <p>医护会在平板上逐句核对，如需补充，医生会请你继续说。</p>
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
            className="primary record-button"
            disabled={state === 'starting' || state === 'stopping'}
            onClick={() => {
              if (active) controller.current!.stop();
              else void controller.current!.start();
            }}
          >
            {active
              ? '结束录制'
              : state === 'starting'
                ? '正在连接'
                : sentIdle
                  ? '继续补充一段'
                  : '开始录制'}
          </button>
          {sentIdle && (
            <button className="record-finish" onClick={() => setFinished(true)}>
              完成表达
            </button>
          )}
        </div>
      )}
      <p className="source-note">
        {pipeline === 'mock'
          ? 'Mock 演示：视频会上传，识别结果为模拟数据。'
          : pipeline === 'live'
            ? '每次录制一句完整的手语，让双手和上半身入镜。结束后，视频会发送至推理服务器翻译。'
            : '视频将上传到问诊系统，请先向医护确认翻译模式。'}
      </p>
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
        <a className="wordmark" href="/patient">
          手语问诊
        </a>
        <span className="mock-label">
          {pipeline === 'mock' ? 'Mock 演示' : pipeline === 'live' ? '整句翻译' : '模式未确认'}
        </span>
      </header>
      {session ? (
        <Capture session={session} pipeline={pipeline} />
      ) : (
        <section className="join-screen">
          <CameraIcon />
          <h1>{pairToken ? '加入本次问诊' : '扫码加入问诊'}</h1>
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
