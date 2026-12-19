import logging
import os
import shutil
from contextlib import asynccontextmanager
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from time import perf_counter

from fastapi import FastAPI, HTTPException, Request, UploadFile

from .schemas import Health, Translation
from .video import InvalidVideo


@asynccontextmanager
async def lifespan(app: FastAPI):
    start = perf_counter()
    from .engine import InferenceEngine

    engine = InferenceEngine(Path(os.environ["MODEL_CHECKPOINT"]))
    logging.getLogger("uvicorn.error").info(
        "Uni-Sign %s ready on %s in %.2f s",
        engine.model_info.version,
        engine.device,
        perf_counter() - start,
    )
    yield {"engine": engine, "gpu_lock": Lock()}


app = FastAPI(title="手语整句翻译", lifespan=lifespan)


@app.get("/health")
async def health(request: Request) -> Health:
    engine = request.state.engine
    return Health(device=engine.device, model=engine.model_info)


@app.post("/v1/translate")
def translate(request: Request, file: UploadFile) -> Translation:
    """上传一段完整的 MP4 或 WebM 手语视频，返回整句译文和预测手势词。"""
    with NamedTemporaryFile() as video:
        shutil.copyfileobj(file.file, video)
        video.flush()
        try:
            with request.state.gpu_lock:
                return request.state.engine.translate_video(Path(video.name))
        except InvalidVideo as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
