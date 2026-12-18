import asyncio
import json
import time
from contextlib import suppress

import anyio
from fastapi import WebSocket, WebSocketDisconnect
from pydantic import TypeAdapter, ValidationError

from signclinic.api.schemas import (
    Auth,
    AuthOk,
    ClientEvent,
    ClipUpdated,
    LiveError,
    RecordingStart,
    RecordingStarted,
    RecordingStop,
    RecordingStopped,
    SnapshotEvent,
)
from signclinic.config import Settings
from signclinic.db.store import DomainError, Store
from signclinic.recognition.mock import MockSegmenter

adapter = TypeAdapter(ClientEvent)


async def send(ws: WebSocket, event):
    await ws.send_json(event.model_dump(by_alias=True, mode="json"))


async def receive(ws: WebSocket):
    message = await ws.receive()
    if message["type"] == "websocket.disconnect":
        raise WebSocketDisconnect(message["code"])
    if message.get("bytes") is not None:
        return message["bytes"]
    return adapter.validate_json(message["text"])


async def push_results(ws: WebSocket, store: Store, session_id: str, settings: Settings):
    versions = {}
    last_session = None
    while True:
        snapshot = await anyio.to_thread.run_sync(store.snapshot, session_id)
        session_state = (
            snapshot.paired,
            snapshot.context,
            [(s.stream_id, s.state) for s in snapshot.streams],
        )
        if last_session != session_state:
            await send(ws, SnapshotEvent(session=snapshot))
            last_session = session_state
            versions = {c.clip_id: c.version for c in snapshot.clips}
        for clip in snapshot.clips:
            if versions.get(clip.clip_id) != clip.version:
                await send(ws, ClipUpdated(clip=clip))
                versions[clip.clip_id] = clip.version
        await asyncio.sleep(settings.poll_seconds)


async def clinician(ws: WebSocket, store: Store, session_id: str, settings: Settings):
    async def watch():
        await receive(ws)
        raise DomainError(403, "医护连接仅用于接收结果，请使用 REST 提交复核")

    tasks = [
        asyncio.create_task(watch()),
        asyncio.create_task(push_results(ws, store, session_id, settings)),
    ]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            await task
    finally:
        for task in tasks:
            task.cancel()
        for task in tasks:
            with suppress(asyncio.CancelledError, WebSocketDisconnect):
                if not task.done():
                    await task


async def patient(ws: WebSocket, store: Store, session_id: str, settings: Settings):
    stream_id = None
    output = None
    total_bytes = 0
    finished = False
    segmenter = (
        MockSegmenter(round(settings.mock_segment_seconds * 1000))
        if settings.pipeline_mode == "mock"
        else None
    )
    started_at = 0.0
    try:
        while True:
            event = await receive(ws)
            if isinstance(event, RecordingStart):
                if stream_id is not None:
                    raise DomainError(409, "一个连接只允许一条录制流")
                stream_id, path = await anyio.to_thread.run_sync(
                    store.start_stream,
                    session_id,
                    event.mime_type,
                    settings.data_dir / "recordings",
                )
                path.parent.mkdir(parents=True, exist_ok=True)
                output = path.open("wb")
                started_at = time.monotonic()
                await send(ws, RecordingStarted(stream_id=stream_id))
            elif isinstance(event, bytes):
                if stream_id is None:
                    raise DomainError(400, "请先发送录制开始消息")
                if len(event) > 8 * 1024 * 1024:
                    raise DomainError(413, "单个视频块超过 8 MiB，请重新录制")
                await anyio.to_thread.run_sync(output.write, event)
                total_bytes += len(event)
                elapsed = round((time.monotonic() - started_at) * 1000)
                if segmenter is not None:
                    await anyio.to_thread.run_sync(
                        store.enqueue, stream_id, segmenter.feed(event, elapsed)
                    )
            elif isinstance(event, RecordingStop):
                if stream_id is None or event.stream_id != stream_id:
                    raise DomainError(400, "录制流 ID 不匹配")
                elapsed = round((time.monotonic() - started_at) * 1000)
                with anyio.CancelScope(shield=True):
                    await anyio.to_thread.run_sync(output.close)
                    if segmenter is None:
                        await anyio.to_thread.run_sync(
                            store.complete_recording, stream_id, total_bytes, elapsed
                        )
                    else:
                        await anyio.to_thread.run_sync(
                            store.enqueue, stream_id, segmenter.finish(elapsed)
                        )
                        await anyio.to_thread.run_sync(
                            store.finish_stream, stream_id, total_bytes, "completed"
                        )
                    finished = True
                await send(ws, RecordingStopped(stream_id=stream_id))
                await ws.close(code=1000)
                return
            else:
                raise DomainError(400, "重复鉴权消息")
    finally:
        if output is not None:
            output.close()
        if stream_id is not None and not finished:
            if segmenter is not None:
                segmenter.abort()
            with anyio.CancelScope(shield=True):
                await anyio.to_thread.run_sync(
                    store.finish_stream, stream_id, total_bytes, "interrupted"
                )


async def live(ws: WebSocket, session_id: str, store: Store, settings: Settings):
    await ws.accept()
    try:
        auth = await asyncio.wait_for(receive(ws), timeout=10)
        if not isinstance(auth, Auth):
            raise DomainError(401, "请先发送会话凭据")
        role = await anyio.to_thread.run_sync(store.authorize, session_id, auth.token)
        await send(ws, AuthOk(role=role))
        if role == "clinician":
            await clinician(ws, store, session_id, settings)
        else:
            await patient(ws, store, session_id, settings)
    except WebSocketDisconnect:
        pass  # Connection cleanup belongs to the role handler's finally block.
    except (ValidationError, json.JSONDecodeError, TimeoutError):
        await send(ws, LiveError(message="消息格式不正确或鉴权超时"))
        await ws.close(code=1008)
    except DomainError as error:
        await send(ws, LiveError(message=error.message))
        await ws.close(code=1008)
