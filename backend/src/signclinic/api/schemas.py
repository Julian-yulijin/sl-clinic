from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

Role = Literal["clinician", "patient"]
ReviewStatus = Literal["pending", "confirmed", "repeat_requested"]


class Schema(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class ErrorResponse(Schema):
    detail: str


class Health(Schema):
    status: Literal["ok"] = "ok"
    pipeline: Literal["mock", "live"]


class ReviewContext(Schema):
    scenario: Literal["routine", "emergency"]
    allergy_status: Literal["unchecked", "yes", "no", "unknown"]
    version: int = Field(ge=0)


class RetryRequest(Schema):
    version: int = Field(ge=1)


class InferenceHealth(Schema):
    status: Literal["ready", "unavailable", "mock"]
    model_version: str | None = None


class SessionCreated(Schema):
    session_id: str
    pair_token: str
    clinician_token: str


class JoinRequest(Schema):
    pair_token: str = Field(min_length=1, max_length=128)


class SessionJoined(Schema):
    session_id: str
    patient_token: str


class ReviewRequest(Schema):
    review_status: ReviewStatus
    review_note: str = Field(default="", max_length=2000)


class ClipView(Schema):
    clip_id: str
    session_id: str
    stream_id: str
    stream_order: int
    sequence: int
    start_ms: int
    end_ms: int
    source: Literal["mock", "live", "replay"]
    status: Literal["queued", "recognizing", "correcting", "completed", "failed"]
    version: int
    raw_text: str
    corrected_text: str
    review_flags: list[str]
    review_status: ReviewStatus
    review_note: str
    error: str | None
    model_version: str | None = None
    inference_ms: int | None = None
    recording_available: bool = False


class StreamView(Schema):
    stream_id: str
    ordinal: int
    state: Literal["recording", "completed", "interrupted"]
    bytes_received: int


class SessionSnapshot(Schema):
    session_id: str
    paired: bool
    context: ReviewContext | None = None
    streams: list[StreamView]
    clips: list[ClipView]


class Auth(Schema):
    type: Literal["auth"]
    token: str = Field(min_length=1, max_length=128)


class RecordingStart(Schema):
    type: Literal["recording.start"]
    mime_type: str = Field(min_length=1, max_length=160)


class RecordingStop(Schema):
    type: Literal["recording.stop"]
    stream_id: str


ClientEvent = Annotated[Auth | RecordingStart | RecordingStop, Field(discriminator="type")]


class AuthOk(Schema):
    type: Literal["auth.ok"] = "auth.ok"
    role: Role


class RecordingStarted(Schema):
    type: Literal["recording.started"] = "recording.started"
    stream_id: str


class RecordingStopped(Schema):
    type: Literal["recording.stopped"] = "recording.stopped"
    stream_id: str


class SnapshotEvent(Schema):
    type: Literal["session.snapshot"] = "session.snapshot"
    session: SessionSnapshot


class ClipUpdated(Schema):
    type: Literal["clip.updated"] = "clip.updated"
    clip: ClipView


class LiveError(Schema):
    type: Literal["error"] = "error"
    message: str


ServerEvent = Annotated[
    AuthOk | RecordingStarted | RecordingStopped | SnapshotEvent | ClipUpdated | LiveError,
    Field(discriminator="type"),
]
