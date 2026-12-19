import logging
from typing import Literal

import httpx2
from pydantic import BaseModel, Field, ValidationError

from signclinic.config import Settings
from signclinic.recognition.interfaces import RecognitionInput, RecognitionResult

logger = logging.getLogger(__name__)


class TranslationError(Exception):
    """Only predefined, patient-safe error messages may cross the API boundary."""


class ModelInfo(BaseModel):
    name: Literal["uni-sign-clinic"]
    version: str = Field(min_length=1, max_length=64)


class ModelHealth(BaseModel):
    status: Literal["ready"]
    model: ModelInfo


def probe(settings: Settings) -> str | None:
    try:
        response = httpx2.get(
            str(settings.inference_base_url).rstrip("/") + "/health",
            timeout=3,
            trust_env=False,
            follow_redirects=False,
        )
        if response.status_code == 200:
            version = ModelHealth.model_validate_json(response.content).model.version.strip()
            return version or None
    except (httpx2.RequestError, ValidationError):
        pass
    return None


class Timing(BaseModel):
    total: float = Field(ge=0, le=2147483647, allow_inf_nan=False)


class Translation(BaseModel):
    text: str
    model: ModelInfo
    timing_ms: Timing | None = None


class RemoteRecognizer:
    def __init__(self, settings: Settings):
        self.endpoint = str(settings.inference_base_url).rstrip("/") + "/v1/translate"
        self.timeout = settings.inference_timeout_seconds

    def recognize(self, sample: RecognitionInput) -> RecognitionResult:
        path = sample.video_path
        if sample.source != "live" or not path or path.suffix not in {".webm", ".mp4"}:
            raise TranslationError("录制任务与翻译模式不匹配，请检查服务配置")
        try:
            with path.open("rb") as video:
                if not video.peek(1):
                    raise TranslationError("视频为空，请重新录制")
                # Do not forward session IDs, original paths, proxies or redirects.
                response = httpx2.post(
                    self.endpoint,
                    files={"file": ("video" + path.suffix, video, "video/" + path.suffix[1:])},
                    timeout=self.timeout,
                    trust_env=False,
                    follow_redirects=False,
                )
        except httpx2.TimeoutException as exc:
            raise TranslationError("翻译超时，请检查推理服务后重试") from exc
        except httpx2.RequestError as exc:
            raise TranslationError("无法连接翻译服务，请检查推理服务和 SSH 隧道") from exc
        except OSError as exc:
            raise TranslationError("无法读取视频，请重新录制") from exc
        if response.status_code == 422:
            raise TranslationError("视频无法识别，请确保手部和上半身入镜后重新录制")
        if response.status_code != 200:
            raise TranslationError("翻译服务异常，请检查服务后重试")
        try:
            result = Translation.model_validate_json(response.content)
        except ValidationError as exc:
            raise TranslationError("翻译服务返回格式异常，请检查推理版本") from exc
        text = result.text.strip()
        if not text or not result.model.version.strip():
            raise TranslationError("未取得有效译文，请重新录制")
        logger.info("Translation completed with %s", result.model.name)
        return RecognitionResult(
            label_id=result.model.name,
            raw_text=text,
            confidence=None,
            model_version=result.model.version,
            inference_ms=round(result.timing_ms.total) if result.timing_ms else None,
        )
