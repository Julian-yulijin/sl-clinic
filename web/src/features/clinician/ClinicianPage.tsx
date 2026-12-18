import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { createSession, getHealth, getSnapshot, reviewClip } from '../../shared/api/http';
import { connectLive, type LiveChannel } from '../../shared/api/live';
import type { Clip, SessionCredential, Snapshot } from '../../shared/api/types';
import { Mark } from '../../shared/icons';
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
  '这是患者说的第 1 句，先看中间卡片。',
  '这些标签是系统标记的重点：时间、否定、过敏、用药。',
  '没问题点「确认无误」，会自动跳到下一句。',
];

function Pairing({ token }: { token: string }) {
  const url = new URL('/patient', location.origin);
  url.hash = new URLSearchParams({ pair: token }).toString();
  const link = url.href;
  const [image, setImage] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void QRCode.toDataURL(link, { width: 208, margin: 2 })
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
      <div>
        {image ? (
          <img src={image} alt="患者加入本次问诊的二维码" width="208" height="208" />
        ) : (
          <p role="status">正在生成二维码</p>
        )}
      </div>
      <div>
        <h2>等待患者加入</h2>
        <p>手机扫码后，点击「加入问诊」。</p>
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
      <h2>医护复核</h2>
      <p>与患者确认后，记录核对结果。</p>
      <label htmlFor="review-note">补充说明（可选）</label>
      <textarea
        id="review-note"
        value={note}
        onChange={(event) => onChange(event.target.value)}
        maxLength={2000}
        disabled={clip.status !== 'completed' || saving}
        placeholder="记录核对中发现的问题，可留空"
      />
      {draft !== undefined && (
        <p className="review-hint">
          有未保存的备注，切换语句会保留，刷新后会丢失。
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
          {saving ? '正在保存' : '确认无误，下一句'}
        </button>
        <button
          disabled={clip.status !== 'completed' || saving}
          onClick={() => void save('repeat_requested')}
        >
          请患者重述
        </button>
      </div>
      <p className="review-hint">
        确认无误：本句标记为已确认；请患者重述：标记后请当面提醒患者重新录制。
      </p>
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
    const list = queue.current;
    const row = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!list || !row || list.scrollHeight <= list.clientHeight) return;
    const bounds = list.getBoundingClientRect(),
      item = row.getBoundingClientRect();
    if (item.top < bounds.top) list.scrollTop += item.top - bounds.top;
    else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
  }, [selectedId, replay, reviewing, snapshot?.clips.length]);
  const [pipeline, setPipeline] = useState<string | null>(null);
  const [copied, setCopied] = useState('');
  const [bannerDismissed, setBannerDismissed] = useState(
    () => localStorage.getItem('signclinic.mock-banner') === 'dismissed',
  );
  const [guideStep, setGuideStep] = useState<number | null>(() =>
    localStorage.getItem('signclinic.guide-done') === 'done' ? null : 0,
  );
  const [toast, setToast] = useState('');
  function finishGuide() {
    localStorage.setItem('signclinic.guide-done', 'done');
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
        localStorage.setItem('signclinic.guide-done', 'done');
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
  const remainingMinutes = Math.max(1, Math.ceil(summary.pending / 2));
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
    const text = recordText;
    void navigator.clipboard
      .writeText(text)
      .then(() => setCopied(recordText))
      .catch(() => setError('复制失败，请手动选择文本。'));
  }
  return (
    <main className="clinician-layout">
      <header className="app-header">
        <div className="header-brand">
          <a className="wordmark" href="/clinician">
            <Mark />
            <span className="wordmark-text">
              <strong>手语问诊</strong>
              <small>医护复核台 · {scenario}</small>
            </span>
          </a>
          {!MOCK_PREVIEW && (
            <span className="source-tag" title="识别结果来源">
              {sourceTag}
            </span>
          )}
        </div>
        <div className="header-actions">
          {session && (
            <button disabled={busy} onClick={() => void create()}>
              新建会话
            </button>
          )}
        </div>
      </header>
      {pipeline === 'live' && !MOCK_PREVIEW && <ServiceCheck />}
      {session && !MOCK_PREVIEW && <button onClick={() => setReplay(true)}>查看只读演示</button>}
      {MOCK_PREVIEW && !bannerDismissed && (
        <div className="mock-banner" role="note">
          <span>演示数据 · 非真实患者 · 不会写入任何记录</span>
          <div className="mock-banner-actions">
            <button onClick={() => setReplay(true)}>看一遍完整流程 →</button>
            <button
              className="mock-banner-close"
              aria-label="关闭演示提示"
              onClick={() => {
                localStorage.setItem('signclinic.mock-banner', 'dismissed');
                setBannerDismissed(true);
              }}
            >
              ×
            </button>
          </div>
        </div>
      )}
      {selected && guideStep !== null && (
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
        <section className="welcome">
          <div className="welcome-main">
            <p className="welcome-kicker">医护端 · 第一次使用</p>
            <h1>两分钟核对一次手语问诊</h1>
            <ol className="welcome-steps">
              <li>
                <span className="welcome-step-index">1</span>
                <div>
                  <strong>患者扫码，用手语说一句</strong>
                  <p>系统把这段手语识别成中文，按句切好放在左侧。</p>
                </div>
              </li>
              <li>
                <span className="welcome-step-index">2</span>
                <div>
                  <strong>你逐句确认</strong>
                  <p>否定词、时间、剂量和过敏史最容易出错，这里是人工第二道保险。</p>
                </div>
              </li>
              <li>
                <span className="welcome-step-index">3</span>
                <div>
                  <strong>确认完写入记录</strong>
                  <p>全部语句确认后进入问诊记录，平均每人约 2 分钟。</p>
                </div>
              </li>
            </ol>
            <div className="welcome-actions">
              <button onClick={() => setReplay(true)}>查看只读演示</button>
              <button className="primary" disabled={busy} onClick={() => void create()}>
                {busy ? '正在创建' : '创建本次问诊'}
              </button>
            </div>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </div>
          <aside className="welcome-preview" aria-hidden="true">
            <p className="welcome-preview-kicker">界面样例</p>
            <p className="welcome-preview-phrase">以前用过该药，最近没有使用。</p>
            <div className="welcome-preview-meta">
              <span className="flag-chip flag-time">时间</span>
              <span className="flag-chip flag-negation">否定</span>
            </div>
            <p className="welcome-preview-note">系统标出可能影响判断的词，由你逐句确认。</p>
          </aside>
        </section>
      ) : (
        <>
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
            <span className="patient-main">
              患者 · 手语沟通 · 已录 {snapshot?.streams.length ?? 0} 段
            </span>
            <span className="patient-meta">
              第 {selectedIndex >= 0 ? selectedIndex + 1 : '–'} / {clips.length} 句 ·{' '}
              {recording
                ? '录制中'
                : connection === 'error'
                  ? '连接中断'
                  : connection === 'connecting'
                    ? '连接中'
                    : '已暂停'}
            </span>
          </div>
          {selected && !showDone && (
            <p className="task-instruction">
              {selected.status === 'completed'
                ? '请对照原文向患者核实，再提交复核'
                : selected.status === 'failed'
                  ? '本句翻译失败，请检查原因后重试或重新录制。'
                  : statusNames[selected.status] + '，完成后可提交复核。'}
            </p>
          )}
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
              <div />
              <div />
              <div />
            </section>
          )}
          {snapshot && !snapshot.paired && session.pairToken && (
            <Pairing token={session.pairToken} />
          )}
          {snapshot?.paired && !selected && (
            <section className="waiting">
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
              <h2>本次问诊 {confirmable.length} 句已全部确认</h2>
              <p>以下为已核对内容，可复制或打印。</p>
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
                  问诊记录 <span className="history-count">{clips.length}</span>
                </h2>
                <div
                  className="queue-progress"
                  role="progressbar"
                  aria-label="核对进度"
                  aria-valuemin={0}
                  aria-valuemax={confirmable.length}
                  aria-valuenow={confirmed}
                  aria-valuetext={`已确认 ${confirmed} / ${confirmable.length} 句`}
                >
                  <span className="queue-progress-label">
                    已确认 {confirmed}/{confirmable.length} · 约 {remainingMinutes} 分钟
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
                  <p className="reading-kicker">当前语句</p>
                  <figcaption className="reading-meta">
                    <span>
                      第 {selectedIndex + 1} 句 · 第 {selected.streamOrder} 段录制
                    </span>
                    <span className="reading-time" title="该句的源视频时间码">
                      ▶ {formatTime(selected.startMs)}–{formatTime(selected.endMs)}
                    </span>
                    <span>
                      {selected.status === 'completed'
                        ? reviewNames[selected.reviewStatus]
                        : statusNames[selected.status]}
                    </span>
                  </figcaption>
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
                  <h2 className="phrase" aria-live="polite">
                    {reviewText(selected) || statusNames[selected.status]}
                  </h2>
                  <div className="reading-evidence">
                    {selected.rawText && (selected.source !== 'live' || selected.correctedText) && (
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
                          ? ' · 显示校订稿，请与识别原文和视频对照。'
                          : ' · 模型原始译文，未经自动校订。静止画面也可能产生译文，请对照原视频向患者核实。')}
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
                      <h2>风险速览</h2>
                    </div>
                    {hasLive &&
                    !clips.some((c) => c.source === 'live' && c.reviewFlags.length > 0) ? (
                      <p className="source-note">
                        待确认 {summary.pending}{' '}
                        句。实拍译文尚未进行风险分析。静止画面也可能生成文字，请与患者核实手语含义，重点确认过敏、用药、时间和否定信息。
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
                    {summary.allergy.length > 0 && (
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
                    {summary.medication.length > 0 && (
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
                <section className="context-card context-session">
                  <h2>会话信息</h2>
                  <dl className="context-list">
                    <div>
                      <dt>会话</dt>
                      <dd className="text" title={session.sessionId}>
                        {shortSessionId(session.sessionId)}
                      </dd>
                    </div>
                    <div>
                      <dt>场景</dt>
                      <dd className="text">{scenario}</dd>
                    </div>
                  </dl>
                </section>
              </aside>
            </div>
          )}
          <footer className="session-footer">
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
