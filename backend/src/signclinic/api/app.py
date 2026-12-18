import asyncio
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, WebSocket
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.exc import SQLAlchemyError

from signclinic.api.live import live
from signclinic.api.schemas import (
    ClipView,
    ErrorResponse,
    Health,
    JoinRequest,
    ReviewRequest,
    SessionCreated,
    SessionJoined,
    SessionSnapshot,
)
from signclinic.config import Settings
from signclinic.db.store import DomainError, Store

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

    @app.websocket("/api/sessions/{session_id}/live")
    async def websocket(ws: WebSocket, session_id: str):
        await live(ws, session_id, store, settings)

    return app
