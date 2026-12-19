import hashlib
import secrets
from contextlib import contextmanager
from datetime import timedelta
from pathlib import Path

from sqlalchemy import create_engine, func, select, text
from sqlalchemy.orm import sessionmaker

from signclinic.api.schemas import (
    ClipView,
    ReviewContext,
    SessionCreated,
    SessionJoined,
    SessionSnapshot,
    StreamView,
)
from signclinic.db.models import Clip, Consultation, RecordingStream, new_id, now
from signclinic.recognition.interfaces import RecognitionInput, Segment


class DomainError(Exception):
    def __init__(self, status: int, message: str):
        self.status = status
        self.message = message
        super().__init__(message)


def digest(token: str):
    return hashlib.sha256(token.encode()).hexdigest()


def clip_view(clip: Clip):
    return ClipView(
        clip_id=clip.id,
        session_id=clip.session_id,
        stream_id=clip.stream_id,
        stream_order=clip.stream_order,
        sequence=clip.sequence,
        start_ms=clip.start_ms,
        end_ms=clip.end_ms,
        source=clip.source,
        status=clip.status,
        version=clip.version,
        raw_text=clip.raw_text,
        corrected_text=clip.corrected_text,
        review_flags=clip.review_flags,
        review_status=clip.review_status,
        review_note=clip.review_note,
        error=clip.error,
        model_version=clip.model_version,
        inference_ms=clip.inference_ms,
        recording_available=clip.source == "live" and bool(clip.video_path),
    )


class Store:
    def __init__(self, url: str):
        self.engine = create_engine(url, pool_pre_ping=True)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)

    def close(self):
        self.engine.dispose()

    def health(self):
        with self.engine.connect() as conn:
            conn.execute(text("SELECT 1"))

    def create_session(self):
        clinician, pair = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        with self.sessions.begin() as db:
            item = Consultation(
                clinician_hash=digest(clinician),
                pair_hash=digest(pair),
                pair_expires_at=now() + timedelta(minutes=15),
            )
            db.add(item)
            db.flush()
            return SessionCreated(session_id=item.id, pair_token=pair, clinician_token=clinician)

    def join(self, pair_token: str):
        with self.sessions.begin() as db:
            item = db.scalar(
                select(Consultation)
                .where(Consultation.pair_hash == digest(pair_token))
                .with_for_update()
            )
            if item is None or item.pair_expires_at < now():
                raise DomainError(401, "配对码已失效，请让医生重新创建会话")
            token = secrets.token_urlsafe(32)
            item.patient_hash = digest(token)
            item.pair_hash = None
            return SessionJoined(session_id=item.id, patient_token=token)

    def authorize(self, session_id: str, token: str, role: str | None = None):
        with self.sessions() as db:
            item = db.get(Consultation, session_id)
            if item is None:
                raise DomainError(404, "会话不存在")
            value = digest(token)
            if secrets.compare_digest(item.clinician_hash, value):
                actual = "clinician"
            elif item.patient_hash is not None and secrets.compare_digest(item.patient_hash, value):
                actual = "patient"
            else:
                raise DomainError(401, "会话凭据无效")
            if role is not None and actual != role:
                raise DomainError(403, "当前身份不能执行此操作")
            return actual

    def snapshot(self, session_id: str):
        with self.sessions() as db:
            item = db.get(Consultation, session_id)
            if item is None:
                raise DomainError(404, "会话不存在")
            streams = db.scalars(
                select(RecordingStream)
                .where(RecordingStream.session_id == session_id)
                .order_by(RecordingStream.ordinal)
            ).all()
            clips = db.scalars(
                select(Clip)
                .where(Clip.session_id == session_id)
                .order_by(Clip.stream_order, Clip.sequence)
            ).all()
            return SessionSnapshot(
                session_id=session_id,
                paired=item.patient_hash is not None,
                context=ReviewContext(
                    scenario=item.scenario,
                    allergy_status=item.allergy_status,
                    version=item.context_version,
                ),
                streams=[
                    StreamView(
                        stream_id=s.id,
                        ordinal=s.ordinal,
                        state=s.state,
                        bytes_received=s.bytes_received,
                    )
                    for s in streams
                ],
                clips=[clip_view(c) for c in clips],
            )

    def save_context(self, session_id: str, token: str, body: ReviewContext):
        self.authorize(session_id, token, "clinician")
        with self.sessions.begin() as db:
            session = db.get(Consultation, session_id, with_for_update=True)
            if session.context_version != body.version:
                raise DomainError(409, "核对信息已更新，请查看最新状态后重试")
            session.scenario = body.scenario
            session.allergy_status = body.allergy_status
            session.context_version += 1
            return body.model_copy(update={"version": session.context_version})

    def recording(self, session_id: str, clip_id: str, token: str, root: Path):
        self.authorize(session_id, token, "clinician")
        with self.sessions() as db:
            clip = db.get(Clip, clip_id)
            if (
                not clip
                or clip.session_id != session_id
                or clip.source != "live"
                or not clip.video_path
            ):
                raise DomainError(404, "该语句没有可用的原始视频")
            stream = db.get(RecordingStream, clip.stream_id)
            if not stream or stream.session_id != session_id or stream.state != "completed":
                raise DomainError(404, "该录制尚未完成")
            path = Path(clip.video_path)
            expected = root / session_id / (stream.id + path.suffix)
            if (
                path.suffix not in {".webm", ".mp4"}
                or path != expected
                or path != Path(stream.storage_path)
                or path.is_symlink()
                or path.resolve().parent != root.resolve() / session_id
                or not path.is_file()
                or path.stat().st_size != stream.bytes_received
            ):
                raise DomainError(404, "视频缺失或不完整，请重新录制")
            return path

    def retry(self, session_id: str, clip_id: str, token: str, root: Path, version: int):
        self.recording(session_id, clip_id, token, root)
        with self.sessions.begin() as db:
            clip = db.get(Clip, clip_id, with_for_update=True)
            if clip.status != "failed" or clip.version != version or clip.session_id != session_id:
                raise DomainError(409, "任务状态已更新，请勿重复提交")
            clip.status = "queued"
            clip.error = None
            clip.version += 1
            db.flush()
            return clip_view(clip)

    def start_stream(self, session_id: str, mime: str, directory: Path):
        if mime.split(";")[0].strip().lower() not in {"video/webm", "video/mp4"}:
            raise DomainError(400, "当前仅接受 WebM 或 MP4 视频流")
        stream_id = new_id()
        suffix = ".webm" if mime.lower().startswith("video/webm") else ".mp4"
        path = directory / session_id / (stream_id + suffix)
        with self.sessions.begin() as db:
            db.scalar(select(Consultation).where(Consultation.id == session_id).with_for_update())
            if db.scalar(
                select(RecordingStream.id).where(
                    RecordingStream.session_id == session_id, RecordingStream.state == "recording"
                )
            ):
                raise DomainError(409, "该会话已有录制流，请先结束当前录制")
            ordinal = (
                db.scalar(
                    select(func.max(RecordingStream.ordinal)).where(
                        RecordingStream.session_id == session_id
                    )
                )
                or 0
            ) + 1
            db.add(
                RecordingStream(
                    id=stream_id,
                    session_id=session_id,
                    ordinal=ordinal,
                    mime_type=mime,
                    storage_path=str(path),
                )
            )
        return stream_id, path

    def enqueue(self, stream_id: str, segments: list[Segment]):
        if not segments:
            return
        with self.sessions.begin() as db:
            stream = db.get(RecordingStream, stream_id)
            for segment in segments:
                db.add(
                    Clip(
                        session_id=stream.session_id,
                        stream_id=stream.id,
                        stream_order=stream.ordinal,
                        sequence=segment.sequence,
                        start_ms=segment.start_ms,
                        end_ms=segment.end_ms,
                        source=segment.source,
                        video_path=str(segment.video_path)
                        if segment.video_path is not None
                        else None,
                    )
                )

    def complete_recording(self, stream_id: str, size: int, elapsed_ms: int):
        # A worker must never see an unfinished stream or a partial file.
        with self.sessions.begin() as db:
            stream = db.get(RecordingStream, stream_id, with_for_update=True)
            if stream.state != "recording":
                raise DomainError(409, "该录制已经结束")
            if not size or Path(stream.storage_path).stat().st_size != size:
                raise DomainError(400, "视频为空或不完整，请重新录制")
            stream.state = "completed"
            stream.bytes_received = size
            db.add(
                Clip(
                    session_id=stream.session_id,
                    stream_id=stream.id,
                    stream_order=stream.ordinal,
                    sequence=1,
                    start_ms=0,
                    end_ms=elapsed_ms,
                    source="live",
                    video_path=stream.storage_path,
                )
            )

    def finish_stream(self, stream_id: str, size: int, state: str):
        with self.sessions.begin() as db:
            item = db.get(RecordingStream, stream_id)
            item.state = state
            item.bytes_received = size

    def review(self, clip_id: str, token: str, status: str, note: str):
        with self.sessions() as db:
            item = db.get(Clip, clip_id)
            if item is None:
                raise DomainError(404, "片段不存在")
            session_id = item.session_id
        self.authorize(session_id, token, "clinician")
        with self.sessions.begin() as db:
            item = db.scalar(select(Clip).where(Clip.id == clip_id).with_for_update())
            if item.status != "completed":
                raise DomainError(409, "片段尚未完成，暂不能复核")
            item.review_status = status
            item.review_note = note
            item.version += 1
            db.flush()
            return clip_view(item)

    def claim(self, source: str | None = None):
        with self.sessions.begin() as db:
            queued = select(Clip).where(Clip.status == "queued")
            if source is not None:
                queued = queued.where(Clip.source == source)
            item = db.scalar(
                queued.order_by(Clip.created_at, Clip.id).limit(1).with_for_update(skip_locked=True)
            )
            if item is None:
                return None
            item.status = "recognizing"
            item.version += 1
            sample = RecognitionInput(
                item.sequence,
                item.source,
                Path(item.video_path) if item.video_path is not None else None,
            )
            return item.id, sample

    def update_clip(self, clip_id: str, **changes):
        with self.sessions.begin() as db:
            item = db.scalar(select(Clip).where(Clip.id == clip_id).with_for_update())
            for key, value in changes.items():
                setattr(item, key, value)
            item.version += 1

    @contextmanager
    def worker_lock(self, source: str | None = None):
        with self.engine.connect() as conn:
            locked = conn.scalar(text("SELECT GET_LOCK('signclinic_worker', 0)"))
            if locked != 1:
                raise RuntimeError("Another worker is already running for this MySQL instance")
            try:
                with self.sessions.begin() as db:
                    inflight = select(Clip).where(Clip.status.in_(["recognizing", "correcting"]))
                    if source is not None:
                        inflight = inflight.where(Clip.source == source)
                    items = db.scalars(inflight.with_for_update()).all()
                    for item in items:
                        item.status = "failed"
                        item.error = "Worker 上次运行中断，请重新录制"
                        item.version += 1
                yield
            finally:
                conn.execute(text("SELECT RELEASE_LOCK('signclinic_worker')"))
