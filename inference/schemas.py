from typing import Literal

from pydantic import BaseModel


class ModelInfo(BaseModel):
    name: Literal["uni-sign-clinic"] = "uni-sign-clinic"
    version: str


class Health(BaseModel):
    status: Literal["ready"] = "ready"
    device: str
    model: ModelInfo


class VideoInfo(BaseModel):
    total_frames: int
    sampled_frames: int


class Timing(BaseModel):
    decode: float
    pose: float
    translation: float
    total: float


class Translation(BaseModel):
    text: str
    gloss: list[str]
    model: ModelInfo
    video: VideoInfo
    timing_ms: Timing
