import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { createSession, getHealth, getSnapshot, reviewClip } from '../../shared/api/http';
import { connectLive, type LiveChannel } from '../../shared/api/live';
import type { Clip, SessionCredential, Snapshot } from '../../shared/api/types';
import { Brand, Icon, SignArt } from '../../app/ClinicArt';
import { mergeClips, mergeSnapshot } from '../../shared/merge';
import { MOCK_CREATED, MOCK_SNAPSHOT } from '../../shared/mock/fixtures';
import { errorMessage, loadSession, saveSession } from '../../shared/session';
import { allergy, ReviewBar, RecordingReview, ServiceCheck } from './ReviewTools';
import { ReplayPanel } from './ReplayPanel';
import { flagLabel, reviewText, summarizeClips } from './summary';

/** 仅开发环境生效的离线预览：/clinician?mock=1，默认仍连真实 /api。 */
const MOCK_PREVIEW =
  import.meta.env.DEV && new URLSearchParams(location.search).get('mock') === '1';

function shortSessionId(value: string): string {
  return value.length > 16 ? `${value.slice(0, 16)}…` : value;
}

function formatTime(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

const statusNames: Record<Clip['status'], string> = {
  queued: '等待处理',
  recognizing: '识别中',
  correcting: '整理中',
  completed: '已完成',
  failed: '处理失败',
};
const reviewNames: Record<Clip['reviewStatus'], string> = {
  pending: '待确认',
  confirmed: '已确认',
  repeat_requested: '需要重述',
};

const GUIDE_STEPS = [
  '先选一条待确认语句。实拍语句可回放原视频。',
  '逐项核实时间、否定词、药名和过敏史。即使没有标记也要核实。',
  '确认后自动跳到下一条。需要重述时，请当面提醒患者重新录制。',
];

function Steps({ step }: { step: number }) {
  return (
    <ol className="stages" aria-label="问诊进度">
      {['患者配对', '逐句核对', '问诊记录'].map((title, i) => (
        <li
          key={title}
          aria-current={step === i ? 'step' : undefined}
          className={i <= step ? 'reached' : ''}
        >
          <b>{i < step ? <Icon name="check" /> : i + 1}</b>
          {title}
        </li>
      ))}
    </ol>
  );
}

function Pairing({ token }: { token: string }) {
  const url = new URL('/patient', location.origin);
  url.hash = new URLSearchParams({ pair: token }).toString();
  const link = url.href;
  const [image, setImage] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void QRCode.toDataURL(link, { width: 520, margin: 4 })
      .then((data) => {
        if (active) setImage(data);
      })
      .catch((caught: unknown) => {
        if (active) setError(errorMessage(caught));
      });
    return () => {
      active = false;
    };
  }, [link]);
  return (
    <section className="pairing">
      <div className="qr-box">
        {image ? (
          <img src={image} alt="患者加入本次问诊的二维码" width="260" height="260" />
        ) : (
          <p role="status">{error ? '生成失败' : '正在生成二维码'}</p>
        )}
      </div>
      <div>
        <p className="eyebrow">
          <Icon name="scan" />
          等待患者加入
        </p>
        <h1>请患者用手机扫码</h1>
        <p>用手机相机扫描二维码，在浏览器中打开。按提示登录后，点击「加入问诊」。</p>
        <p>配对后将自动进入核对页面。请勿转发本次二维码。</p>
        <a className="text-link" href={link} target="_blank" rel="noreferrer">
          打开患者页
        </a>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}

function ReviewEditor({
  clip,
  token,
  mock,
  highlight,
  draft,
  onChange,
  onSaved,
}: {
  clip: Clip;
  token: string;
  mock?: boolean;
  highlight?: boolean;
  draft?: string;
  onChange: (note: string) => void;
  onSaved: (clip: Clip) => void;
}) {
  const note = draft ?? clip.reviewNote;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function save(reviewStatus: 'confirmed' | 'repeat_requested') {
    if (mock) {
      onSaved({
        ...clip,
        reviewStatus,
        reviewNote: note,
        version: clip.version + 1,
      });
      return;
    }
    setSaving(true);
    setError('');
    try {
      onSaved(await reviewClip(clip.clipId, token, { reviewStatus, reviewNote: note }));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className={`review${highlight ? ' guide-highlight' : ''}`}>
      <div className="note-line">
        <label htmlFor="review-note">补充说明（可选）</label>
        <small>{note.length} / 2000</small>
      </div>
      <textarea
        id="review-note"
        value={note}
        onChange={(event) => onChange(event.target.value)}
        maxLength={2000}
        disabled={clip.status !== 'completed' || saving}
        rows={2}
        placeholder="填写患者补充的信息或核实结果"
      />
      {draft !== undefined && (
        <p className="review-hint">
          备注待提交，刷新后会丢失。
          <button disabled={saving} onClick={() => onChange(clip.reviewNote)}>
            撤销修改
          </button>
        </p>
      )}
      <div className="review-actions">
        <button
          className="primary"
          disabled={clip.status !== 'completed' || saving}
          onClick={() => void save('confirmed')}
        >
          <Icon name="check" /> {saving ? '正在保存' : '确认无误，下一句'}
        </button>
        <button
          disabled={clip.status !== 'completed' || saving}
          onClick={() => void save('repeat_requested')}
        >
          <Icon name="repeat" />
          请患者重述
        </button>
      </div>
      {clip.reviewStatus === 'repeat_requested' && (
        <p className="repeat-note">已标记重述。请当面提醒患者补录，核实这句话后再确认。</p>
      )}
      <p className="review-state" role="status">
        {clip.status === 'completed' ? reviewNames[clip.reviewStatus] : statusNames[clip.status]}
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export function ClinicianPage() {
  const currentClip = useRef<HTMLElement>(null);
  const [session, setSession] = useState<SessionCredential | null>(() =>
    MOCK_PREVIEW
      ? {
          sessionId: MOCK_CREATED.sessionId,
          token: MOCK_CREATED.clinicianToken,
          pairToken: MOCK_CREATED.pairToken,
        }
      : loadSession('clinician'),
  );
  const [snapshot, setSnapshot] = useState<Snapshot | null>(() =>
    MOCK_PREVIEW ? MOCK_SNAPSHOT : null,
  );
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    MOCK_PREVIEW ? (MOCK_SNAPSHOT.clips[0]?.clipId ?? null) : null,
  );
  const [connection, setConnection] = useState<'connecting' | 'connected' | 'error'>(
    MOCK_PREVIEW ? 'connected' : 'connecting',
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const queue = useRef<HTMLDivElement>(null);
  const [reviewing, setReviewing] = useState(false);
  const [replay, setReplay] = useState(false);
  useEffect(() => {
    const reading = currentClip.current;
    if (reading && reading.getBoundingClientRect().top < 0) {
      reading.scrollIntoView({ block: 'start' });
    }
  }, [selectedId]);
  useEffect(() => {
    const list = queue.current;
    const row = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!list || !row) return;
    const bounds = list.getBoundingClientRect(),
      item = row.getBoundingClientRect();
    if (item.left < bounds.left) list.scrollLeft += item.left - bounds.left;
    else if (item.right > bounds.right) list.scrollLeft += item.right - bounds.right;
    if (item.top < bounds.top) list.scrollTop += item.top - bounds.top;
    else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
  }, [selectedId, replay, reviewing, snapshot?.clips.length]);
  const [pipeline, setPipeline] = useState<string | null>(null);
  const [copied, setCopied] = useState('');
  const [guideStep, setGuideStep] = useState<number | null>(null);
  const [toast, setToast] = useState('');
  function finishGuide() {
    setGuideStep(null);
  }
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 3000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    if (MOCK_PREVIEW) return;
    let active = true;
    void getHealth()
      .then((health) => {
        if (active) setPipeline(health.pipeline);
      })
      .catch(() => {
        if (active) setPipeline('offline');
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setGuideStep(null);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (!session || MOCK_PREVIEW) return;
    let active = true;
    let live: LiveChannel | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function acceptSnapshot(value: Snapshot) {
      if (!active) return;
      setSnapshot((previous) => mergeSnapshot(previous, value));
      setSelectedId((previous) => {
        const current = value.clips.find((clip) => clip.clipId === previous);
        const latest = value.clips.at(-1);
        if (
          latest?.source === 'live' &&
          latest.reviewStatus === 'pending' &&
          (!current || current.status === 'failed' || current.reviewStatus !== 'pending')
        ) {
          return latest.clipId;
        }
        return previous ?? value.clips[0]?.clipId ?? null;
      });
    }
    let attempts = 0;
    let generation = 0;
    function reconnect(message: string, id: number) {
      if (!active || generation !== id) return;
      generation++;
      const previous = live;
      live = undefined;
      previous?.close();
      setConnection('error');
      const delay = Math.min(1500 * 2 ** attempts++, 15000);
      setError(message + '。将在 ' + Math.ceil(delay / 1000) + ' 秒内自动重连。');
      clearTimeout(timer);
      timer = setTimeout(() => void open(), delay);
    }
    function online() {
      if (!active || live) return;
      clearTimeout(timer);
      attempts = 0;
      void open();
    }
    window.addEventListener('online', online);
    async function open() {
      if (!active) return;
      const id = ++generation;
      try {
        const channel = await connectLive(session!.sessionId, session!.token, (event) => {
          if (!active || generation !== id) return;
          if (event.type === 'session.snapshot') acceptSnapshot(event.session);
          if (event.type === 'clip.updated') {
            setSnapshot((previous) =>
              previous?.sessionId === event.clip.sessionId
                ? { ...previous, clips: mergeClips(previous.clips, [event.clip]) }
                : previous,
            );
            setSelectedId((previous) => previous ?? event.clip.clipId);
          }
        });
        if (!active || generation !== id) {
          channel.close();
          return;
        }
        live = channel;
        channel.onClose((message) => reconnect(message, id));
        timer = setTimeout(() => reconnect('会话恢复超时', id), 12000);
        const restored = await getSnapshot(session!.sessionId, session!.token);
        if (!active || generation !== id) return;
        clearTimeout(timer);
        acceptSnapshot(restored);
        attempts = 0;
        setConnection('connected');
        setError('');
      } catch (caught) {
        reconnect(errorMessage(caught), id);
      }
    }
    void open();
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener('online', online);
      live?.close();
    };
  }, [session, retry]);
  async function create() {
    if (MOCK_PREVIEW) {
      setDrafts({});
      setSnapshot(MOCK_SNAPSHOT);
      setSelectedId(MOCK_SNAPSHOT.clips[0]?.clipId ?? null);
      setError('');
      return;
    }
    if (session && !window.confirm('新建后将切换当前会话，尚未保存的补充说明不会保留。继续吗？'))
      return;
    setBusy(true);
    setError('');
    try {
      const created = await createSession();
      const next = {
        sessionId: created.sessionId,
        token: created.clinicianToken,
        pairToken: created.pairToken,
      };
      saveSession('clinician', next);
      setDrafts({});
      setGuideStep(null);
      setToast('');
      setCopied('');
      setSnapshot(null);
      setSelectedId(null);
      setConnection('connecting');
      setReviewing(false);
      setSession(next);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }
  if (replay) return <ReplayPanel onExit={() => setReplay(false)} />;
  const clips = snapshot?.clips ?? [];
  const summary = summarizeClips(clips);
  const usingMock = MOCK_PREVIEW;
  const sourceTag =
    clips.length > 0
      ? [
          ...new Set(
            clips.map((clip) =>
              clip.source === 'mock'
                ? '模拟识别'
                : clip.source === 'replay'
                  ? '演示回放'
                  : '实拍识别',
            ),
          ),
        ].join(' / ')
      : pipeline === 'mock'
        ? '后端 Mock'
        : pipeline === 'live'
          ? '实拍模式'
          : pipeline === 'offline'
            ? '后端未连接'
            : '连接中';
  const selected = clips.find((clip) => clip.clipId === selectedId) ?? clips[0];
  const confirmable = clips.filter((clip) => clip.status === 'completed');
  const confirmed = confirmable.filter((clip) => clip.reviewStatus === 'confirmed').length;
  const confirmPercent =
    confirmable.length === 0 ? 0 : Math.round((confirmed / confirmable.length) * 100);
  const recording = snapshot?.streams.some((stream) => stream.state === 'recording');
  const lastStream = snapshot?.streams.at(-1);
  const selectedIndex = clips.findIndex((clip) => clip.clipId === selected?.clipId);

  const scenario = snapshot?.context?.scenario === 'emergency' ? '急诊核对' : '普通问诊';
  const hasLive = clips.some((clip) => clip.source === 'live');
  const finished =
    confirmable.length > 0 &&
    confirmed === confirmable.length &&
    !recording &&
    !clips.some(
      (clip) =>
        clip.status === 'queued' || clip.status === 'recognizing' || clip.status === 'correcting',
    ) &&
    lastStream?.state !== 'interrupted' &&
    clips.at(-1)?.status !== 'failed';
  const showDone = finished && !reviewing && Object.keys(drafts).length === 0;
  const unprocessed = clips.length - confirmable.length;
  function clipNumber(clip: Clip): number {
    return clips.findIndex((item) => item.clipId === clip.clipId) + 1;
  }
  const recordText = showDone
    ? [
        scenario +
          ' · ' +
          sourceTag +
          ' · 药物过敏核对结果：' +
          allergy[snapshot?.context?.allergyStatus ?? 'unchecked'],
        ...confirmable.map(
          (clip, index) =>
            index +
            1 +
            '. ' +
            (reviewText(clip) || '（无文本）') +
            (clip.reviewNote ? '\n医护备注：' + clip.reviewNote : ''),
        ),
        ...(unprocessed ? ['另有 ' + unprocessed + ' 段识别失败，未纳入译文。'] : []),
      ].join('\n')
    : '';
  function copyRecord() {
    if (!navigator.clipboard) {
      setToast('请长按或选中记录，手动复制。');
      return;
    }
    const text = recordText;
    void navigator.clipboard
      .writeText(text)
      .then(() => setCopied(recordText))
      .catch(() => setToast('复制失败，请手动选择文本。'));
  }
  return (
    <main className="clinician-layout">
      <header className="app-header">
        <Brand />
        <div className="header-actions">
          <span className="source-tag">{MOCK_PREVIEW ? '演示数据 · 仅预览' : sourceTag}</span>
          {pipeline === 'live' && !MOCK_PREVIEW && <ServiceCheck />}
          {selected && !showDone && (
            <button
              className="help"
              aria-label="操作引导"
              title="操作引导"
              aria-pressed={guideStep !== null}
              onClick={() => setGuideStep(guideStep === null ? 0 : null)}
            >
              <Icon name="help" />
            </button>
          )}
          {session && (
            <>
              <button className="demo-link" onClick={() => setReplay(true)}>
                <Icon name="play" />
                {MOCK_PREVIEW ? '看一遍完整流程' : '演示回放'}
              </button>
              <button disabled={busy} onClick={() => void create()}>
                <Icon name="plus" />
                新建会话
              </button>
            </>
          )}
        </div>
      </header>
      {selected && !showDone && guideStep !== null && (
        <aside className="guide" role="dialog" aria-label="操作引导">
          <p className="guide-kicker">快速上手 {guideStep + 1} / 3</p>
          <p className="guide-text">{GUIDE_STEPS[guideStep]}</p>
          <div className="guide-actions">
            <button onClick={finishGuide}>跳过</button>
            {guideStep < 2 ? (
              <button className="primary" onClick={() => setGuideStep(guideStep + 1)}>
                下一步
              </button>
            ) : (
              <button className="primary" onClick={finishGuide}>
                知道了
              </button>
            )}
          </div>
        </aside>
      )}
      {!session ? (
        <div className="home">
          <section className="welcome">
            <div className="welcome-main">
              <p className="eyebrow">
                <Icon name="chat" />
                医护端 · 手语沟通
              </p>
              <h1>开始手语问诊</h1>
              <p className="lead">患者用手机录制手语，每段录完后，您可以在这里查看并核对译文。</p>
              <div className="welcome-actions">
                <button className="primary" disabled={busy} onClick={() => void create()}>
                  <Icon name="plus" />
                  {busy ? '正在创建' : '创建本次问诊'}
                </button>
                <button onClick={() => setReplay(true)}>
                  <Icon name="play" />
                  查看只读演示
                </button>
              </div>
              {error && (
                <p role="alert" className="error">
                  {error}
                </p>
              )}
            </div>
            <SignArt />
          </section>
          <section className="flow">
            <h2>问诊流程</h2>
            <ol>
              {(
                [
                  ['scan', '扫码配对', '请患者用手机扫码加入。'],
                  ['chat', '逐句核对', '对照原视频，向患者核实译文。'],
                  ['sheet', '整理记录', '复核后可复制或打印记录。'],
                ] as const
              ).map(([name, title, detail], i) => (
                <li key={title}>
                  <div className="symbol">
                    <Icon name={name} />
                  </div>
                  <div>
                    <h3>
                      <span>0{i + 1}</span>
                      {title}
                    </h3>
                    <p>{detail}</p>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </div>
      ) : (
        <>
          <Steps step={showDone ? 2 : snapshot?.paired ? 1 : 0} />
          <div className="visit-bar">
            {snapshot && (
              <ReviewBar
                key={session.sessionId}
                session={session}
                preview={MOCK_PREVIEW}
                context={snapshot.context}
                pending={summary.pending}
                onSave={(context) =>
                  setSnapshot((prev) =>
                    prev?.sessionId === session.sessionId
                      ? mergeSnapshot(prev, { ...prev, context })
                      : prev,
                  )
                }
              />
            )}
            {reviewing && finished && Object.keys(drafts).length === 0 && (
              <button onClick={() => setReviewing(false)}>返回确认结果</button>
            )}
            <div className="patient-bar">
              {snapshot?.paired && (
                <span className="patient-main">
                  已录 {snapshot.streams.filter((s) => s.state === 'completed').length} 段
                </span>
              )}
              <span
                className="patient-meta"
                data-status={connection === 'error' ? 'error' : recording ? 'recording' : 'normal'}
              >
                {connection === 'error'
                  ? '连接中断'
                  : connection === 'connecting'
                    ? '连接中'
                    : !snapshot?.paired
                      ? '等待扫码'
                      : recording
                        ? '患者录制中'
                        : lastStream?.state === 'interrupted'
                          ? '录制中断'
                          : '已配对'}
              </span>
            </div>
          </div>
          {error && (
            <div className="connection-error" role="alert">
              <div>
                <p>{error}</p>
                {confirmed > 0 && (
                  <p className="error-impact">
                    已确认的 {confirmed} 句不会丢失，恢复连接后可继续。
                  </p>
                )}
              </div>
              <button onClick={() => setRetry((value) => value + 1)}>重新连接</button>
            </div>
          )}
          {!snapshot && !error && (
            <section className="loading" aria-label="正在读取会话" aria-busy="true">
              <p>正在读取问诊记录…</p>
            </section>
          )}
          {snapshot && !snapshot.paired && session.pairToken && (
            <Pairing token={session.pairToken} />
          )}
          {snapshot?.paired && !selected && (
            <section className="waiting">
              <div className="symbol">
                <Icon name={recording ? 'chat' : 'check'} />
              </div>
              <h2>{recording ? '正在接收视频' : '等待患者开始录制'}</h2>
              <p>
                {recording
                  ? '录制结束后，请在这里核对翻译结果。'
                  : lastStream?.state === 'interrupted'
                    ? '上次录制已中断，请在手机重新开始。'
                    : '在手机点击「开始录制」。'}
              </p>
            </section>
          )}
          {selected && showDone && (
            <section className="done">
              <div className="symbol">
                <Icon name="check" />
              </div>
              <h2>本次问诊 {confirmable.length} 句已全部确认</h2>
              <p>患者仍可继续补充。确认表达结束后，再复制或打印记录。</p>
              <div className="review-record">{recordText}</div>

              <div className="done-actions">
                <button className="primary" onClick={copyRecord}>
                  {copied === recordText ? '已复制' : '复制记录'}
                </button>
                <button onClick={() => setReviewing(true)}>回看已核对语句</button>
                <button onClick={() => window.print()}>打印</button>
                <button disabled={busy} onClick={() => void create()}>
                  开始下一位
                </button>
              </div>
            </section>
          )}
          {selected && !showDone && (
            <div className="workspace">
              <section className="history queue">
                <h2>
                  <Icon name="list" />
                  问诊记录 <span className="history-count">{clips.length}</span>
                </h2>
                <div
                  className="queue-progress"
                  role="progressbar"
                  aria-label="核对进度"
                  aria-valuemin={0}
                  aria-valuemax={Math.max(confirmable.length, 1)}
                  aria-valuenow={confirmed}
                  aria-valuetext={`已确认 ${confirmed} / ${confirmable.length} 句`}
                >
                  <span className="queue-progress-label">
                    已确认 {confirmed} / {confirmable.length} 句
                  </span>
                  <span className="queue-progress-track">
                    <span style={{ width: `${confirmPercent}%` }} />
                  </span>
                </div>
                <div ref={queue} className="clip-list">
                  {clips.map((clip, index) => (
                    <button
                      key={clip.clipId}
                      className="clip-row"
                      data-state={clip.status === 'completed' ? clip.reviewStatus : clip.status}
                      aria-pressed={selected.clipId === clip.clipId}
                      onClick={() => {
                        setSelectedId(clip.clipId);
                        currentClip.current!.scrollIntoView({ block: 'start' });
                      }}
                    >
                      <span className="clip-number">第 {index + 1} 句</span>
                      <span className="clip-text">
                        {reviewText(clip) || statusNames[clip.status]}
                        {drafts[clip.clipId] !== undefined && <small> · 未保存</small>}
                      </span>
                      <span className="clip-status">
                        {clip.status === 'completed'
                          ? reviewNames[clip.reviewStatus]
                          : statusNames[clip.status]}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
              <div className="focus-column">
                <figure
                  ref={currentClip}
                  className={`reading${guideStep === 0 ? ' guide-highlight' : ''}`}
                  aria-label="当前语句"
                >
                  <figcaption className="reading-meta">
                    <span>
                      第 {selectedIndex + 1} 句 · 第 {selected.streamOrder} 段录制
                    </span>
                    <span className="reading-time" title="该句的源视频时间码">
                      {formatTime(selected.startMs)}–{formatTime(selected.endMs)}
                    </span>
                    <span
                      className="read-state"
                      data-state={
                        selected.status === 'completed' ? selected.reviewStatus : selected.status
                      }
                    >
                      {selected.status === 'completed'
                        ? reviewNames[selected.reviewStatus]
                        : statusNames[selected.status]}
                    </span>
                  </figcaption>
                  {selected.status === 'completed' && (
                    <p className="reading-kicker">
                      {selected.correctedText && !selected.reviewFlags.includes('correction_failed')
                        ? '校订译文'
                        : '识别原文'}
                    </p>
                  )}
                  <h2 className="phrase" aria-live="polite">
                    {reviewText(selected) || statusNames[selected.status]}
                  </h2>
                  {selected.source === 'live' && (
                    <RecordingReview
                      key={selected.clipId}
                      clip={selected}
                      token={session.token}
                      onRetry={(clip) =>
                        setSnapshot((prev) =>
                          prev?.sessionId === clip.sessionId
                            ? { ...prev, clips: mergeClips(prev.clips, [clip]) }
                            : prev,
                        )
                      }
                    />
                  )}
                  <div className="reading-evidence">
                    {selected.rawText && selected.rawText !== reviewText(selected) && (
                      <div className="raw">
                        <span>识别原文</span>
                        <p>{selected.rawText}</p>
                      </div>
                    )}
                    {selected.reviewFlags.length > 0 && (
                      <div className={`attention${guideStep === 1 ? ' guide-highlight' : ''}`}>
                        <span className="attention-label">需核对</span>
                        <div className="flag-chips">
                          {selected.reviewFlags.map((flag) => (
                            <span key={flag} className={`flag-chip flag-${flag}`}>
                              {flagLabel(flag)}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    {selected.error && (
                      <p className="error" role="alert">
                        {selected.error}
                      </p>
                    )}
                    <p className="source-note">
                      来源：
                      {selected.source === 'mock'
                        ? '模拟识别'
                        : selected.source === 'replay'
                          ? '演示回放'
                          : '实拍识别'}
                      {selected.source === 'live' &&
                        selected.status === 'completed' &&
                        (selected.correctedText &&
                        !selected.reviewFlags.includes('correction_failed')
                          ? ' · 请对照原文核实。'
                          : ' · 未经自动校订，请向患者核实。')}
                    </p>
                  </div>
                </figure>
                <ReviewEditor
                  key={selected.clipId}
                  clip={selected}
                  token={session.token}
                  mock={MOCK_PREVIEW}
                  highlight={guideStep === 2}
                  draft={drafts[selected.clipId]}
                  onChange={(note) =>
                    setDrafts((prev) => {
                      const copy = { ...prev };
                      if (note === selected.reviewNote) delete copy[selected.clipId];
                      else copy[selected.clipId] = note;
                      return copy;
                    })
                  }
                  onSaved={(saved) => {
                    if (saved.sessionId !== session.sessionId) return;
                    setDrafts((prev) => {
                      if (prev[saved.clipId] !== saved.reviewNote) return prev;
                      const copy = { ...prev };
                      delete copy[saved.clipId];
                      return copy;
                    });
                    setSnapshot((previous) =>
                      previous?.sessionId === saved.sessionId
                        ? { ...previous, clips: mergeClips(previous.clips, [saved]) }
                        : previous,
                    );
                    const savedIndex = clips.findIndex((clip) => clip.clipId === saved.clipId);
                    if (saved.reviewStatus === 'confirmed') {
                      const next = [
                        ...clips.slice(savedIndex + 1),
                        ...clips.slice(0, savedIndex),
                      ].find(
                        (clip) =>
                          clip.clipId !== saved.clipId &&
                          clip.status === 'completed' &&
                          clip.reviewStatus === 'pending',
                      );
                      setToast(
                        next
                          ? `第 ${savedIndex + 1} 句已确认，已跳到下一句`
                          : `第 ${savedIndex + 1} 句已确认`,
                      );
                      if (next)
                        setSelectedId((current) =>
                          current === saved.clipId ? next.clipId : current,
                        );
                    } else {
                      setToast(`第 ${savedIndex + 1} 句已标记，请提醒患者重新录制`);
                    }
                  }}
                />
              </div>
              <aside className="context-column">
                {snapshot && clips.length > 0 && (
                  <section className="triage" aria-label="风险速览摘要">
                    <div className="triage-head">
                      <h2>
                        <Icon name="shield" />
                        风险速览
                      </h2>
                    </div>
                    {hasLive &&
                    !clips.some((c) => c.source === 'live' && c.reviewFlags.length > 0) ? (
                      <p className="source-note">
                        待确认 {summary.pending}{' '}
                        句。实拍译文尚未进行风险分析。静止画面也可能生成文字。
                      </p>
                    ) : (
                      <div className="triage-metrics">
                        <span className="triage-metric">
                          <span className="triage-label">待确认</span>
                          <strong>{summary.pending}</strong>
                        </span>
                        <span className="triage-metric">
                          <span className="triage-label">过敏</span>
                          <strong>{summary.allergy.length}</strong>
                        </span>
                        <span className="triage-metric">
                          <span className="triage-label">用药</span>
                          <strong>{summary.medication.length}</strong>
                        </span>
                        <span className="triage-metric">
                          <span className="triage-label">否定</span>
                          <strong>{summary.negation}</strong>
                        </span>
                        <span className="triage-metric">
                          <span className="triage-label">不确定</span>
                          <strong>{summary.uncertain.length}</strong>
                        </span>
                      </div>
                    )}
                    {scenario === '急诊核对' && (
                      <section className="urgent-points" aria-label="急诊重点核对">
                        <strong>逐句核实</strong>
                        {(['negation', 'time', 'medication', 'allergy'] as const).map((flag) => {
                          const matches = clips.filter((c) => c.reviewFlags.includes(flag));
                          return (
                            <div key={flag}>
                              <span>{flagLabel(flag)}</span>
                              {matches.length ? (
                                matches.map((c) => (
                                  <button
                                    key={c.clipId}
                                    aria-pressed={c.clipId === selected.clipId}
                                    onClick={() => {
                                      setSelectedId(c.clipId);
                                      currentClip.current?.scrollIntoView({ block: 'start' });
                                    }}
                                  >
                                    第 {clipNumber(c)} 句 · {reviewNames[c.reviewStatus]}
                                  </button>
                                ))
                              ) : (
                                <small>未标记，请人工核实</small>
                              )}
                            </div>
                          );
                        })}
                        {summary.pending > 0 && (
                          <button
                            onClick={() => {
                              const pending = clips.find(
                                (c) => c.status === 'completed' && c.reviewStatus === 'pending',
                              );
                              if (pending) {
                                setSelectedId(pending.clipId);
                                currentClip.current?.scrollIntoView({ block: 'start' });
                              }
                            }}
                          >
                            定位待核对语句（{summary.pending}）
                          </button>
                        )}
                      </section>
                    )}
                    {snapshot.context?.scenario !== 'emergency' && summary.allergy.length > 0 && (
                      <div className="triage-list">
                        {summary.allergy.map((clip) => (
                          <button
                            key={clip.clipId}
                            className="triage-item"
                            onClick={() => {
                              setSelectedId(clip.clipId);
                              currentClip.current?.scrollIntoView({ block: 'start' });
                            }}
                          >
                            <span className="triage-flag">过敏</span> 第 {clipNumber(clip)} 句：
                            {reviewText(clip) || '待识别'}
                          </button>
                        ))}
                      </div>
                    )}
                    {snapshot.context?.scenario !== 'emergency' &&
                      summary.medication.length > 0 && (
                        <div className="triage-list">
                          {summary.medication.map((clip) => (
                            <button
                              key={clip.clipId}
                              className="triage-item"
                              onClick={() => {
                                setSelectedId(clip.clipId);
                                currentClip.current?.scrollIntoView({ block: 'start' });
                              }}
                            >
                              <span className="triage-flag">用药</span> 第 {clipNumber(clip)} 句：
                              {reviewText(clip) || '待识别'}
                            </button>
                          ))}
                        </div>
                      )}
                  </section>
                )}
              </aside>
            </div>
          )}
          <footer className="session-footer">
            <span title={session.sessionId}>问诊编号 {shortSessionId(session.sessionId)}</span>
            <span>
              {lastStream?.state === 'interrupted'
                ? '录制已中断，已入队语句继续处理'
                : usingMock
                  ? '演示数据 · 不写入真实记录'
                  : '记录随语句更新'}
            </span>
          </footer>
          {toast && (
            <p className="toast" role="status">
              {toast}
            </p>
          )}
        </>
      )}
    </main>
  );
}
