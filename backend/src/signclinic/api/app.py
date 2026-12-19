import asyncio
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, WebSocket
from fastapi.responses import FileResponse, JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.exc import SQLAlchemyError

from signclinic.api.live import live
from signclinic.api.schemas import (
    ClipView,
    ErrorResponse,
    Health,
    InferenceHealth,
    JoinRequest,
    RetryRequest,
    ReviewContext,
    ReviewRequest,
    SessionCreated,
    SessionJoined,
    SessionSnapshot,
)
from signclinic.config import Settings
from signclinic.db.store import DomainError, Store
from signclinic.recognition.remote import probe

security = HTTPBearer(auto_error=False)


def credential(auth: Annotated[HTTPAuthorizationCredentials | None, Depends(security)]):
    if auth is None:
        raise DomainError(401, "缺少会话凭据")
    return auth.credentials


Token = Annotated[str, Depends(credential)]


def create_app(settings: Settings | None = None):
    settings = settings or Settings()
    store = Store(settings.database_url)

    @asynccontextmanager
    async def lifespan(app):
        await asyncio.to_thread(store.health)
        yield
        store.close()

    app = FastAPI(
        title="Sign Clinic Demo",
        version="0.1.0",
        openapi_url="/api/openapi.json",
        docs_url="/api/docs",
        lifespan=lifespan,
    )
    app.state.store = store

    @app.exception_handler(DomainError)
    async def domain_error(request, error: DomainError):
        return JSONResponse(status_code=error.status, content={"detail": error.message})

    @app.get("/api/health", response_model=Health)
    def health():
        try:
            store.health()
        except SQLAlchemyError as error:
            raise HTTPException(503, "数据库不可用") from error
        return Health(pipeline=settings.pipeline_mode)

    @app.post("/api/sessions", response_model=SessionCreated, status_code=201)
    def create_session():
        return store.create_session()

    @app.post(
        "/api/sessions/join",
        response_model=SessionJoined,
        responses={401: {"model": ErrorResponse}},
    )
    def join(body: JoinRequest):
        return store.join(body.pair_token)

    @app.get("/api/sessions/{session_id}", response_model=SessionSnapshot)
    def snapshot(session_id: str, token: Token):
        store.authorize(session_id, token, "clinician")
        return store.snapshot(session_id)

    @app.post("/api/clips/{clip_id}/review", response_model=ClipView)
    def review(clip_id: str, body: ReviewRequest, token: Token):
        return store.review(clip_id, token, body.review_status, body.review_note)

    @app.get("/api/inference/health", response_model=InferenceHealth)
    def inference_health():
        if settings.pipeline_mode == "mock":
            return InferenceHealth(status="mock")
        version = probe(settings)
        return InferenceHealth(status="ready" if version else "unavailable", model_version=version)

    @app.post("/api/sessions/{session_id}/context", response_model=ReviewContext)
    def save_context(session_id: str, body: ReviewContext, token: Token):
        return store.save_context(session_id, token, body)

    @app.get(
        "/api/sessions/{session_id}/clips/{clip_id}/video",
        response_class=FileResponse,
        responses={
            200: {"content": {"video/webm": {}, "video/mp4": {}}},
            401: {"model": ErrorResponse},
            403: {"model": ErrorResponse},
            404: {"model": ErrorResponse},
        },
    )
    def video(session_id: str, clip_id: str, token: Token):
        path = store.recording(session_id, clip_id, token, settings.data_dir / "recordings")
        return FileResponse(
            path,
            media_type="video/" + path.suffix[1:],
            headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
        )

    @app.post("/api/sessions/{session_id}/clips/{clip_id}/retry", response_model=ClipView)
    def retry(session_id: str, clip_id: str, body: RetryRequest, token: Token):
        if settings.pipeline_mode != "live":
            raise DomainError(409, "请先启用实拍翻译模式")
        return store.retry(
            session_id, clip_id, token, settings.data_dir / "recordings", body.version
        )

    @app.websocket("/api/sessions/{session_id}/live")
    async def websocket(ws: WebSocket, session_id: str):
        await live(ws, session_id, store, settings)

    return app
