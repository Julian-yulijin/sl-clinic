from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Protocol


@dataclass(frozen=True)
class Segment:
    sequence: int
    start_ms: int
    end_ms: int
    source: Literal["mock", "live"]
    video_path: Path | None


class StreamSegmenter(Protocol):
    # One instance per complete recording stream. Individual blobs are not videos.
    def feed(self, data: bytes, elapsed_ms: int) -> list[Segment]: ...
    def finish(self, elapsed_ms: int) -> list[Segment]: ...
    def abort(self) -> None: ...


@dataclass(frozen=True)
class RecognitionInput:
    sequence: int
    source: str
    video_path: Path | None


@dataclass(frozen=True)
class RecognitionResult:
    label_id: str
    raw_text: str
    confidence: float | None
    review_flags: tuple[str, ...] = ()
    model_version: str | None = None
    inference_ms: int | None = None


class Recognizer(Protocol):
    def recognize(self, sample: RecognitionInput) -> RecognitionResult: ...
