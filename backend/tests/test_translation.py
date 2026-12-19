import json
from contextlib import contextmanager
from email.parser import BytesParser
from email.policy import default
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread

import httpx2
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from signclinic.api.app import create_app
from signclinic.config import Settings
from signclinic.db.store import DomainError
from signclinic.recognition.interfaces import RecognitionInput
from signclinic.recognition.remote import RemoteRecognizer, TranslationError
from signclinic.worker.runner import process_one


@pytest.fixture
def translation_service():
    uploads = []

    class Endpoint(BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802
            body = self.rfile.read(int(self.headers["Content-Length"]))
            headers = f"Content-Type: {self.headers['Content-Type']}\r\n\r\n".encode()
            message = BytesParser(policy=default).parsebytes(headers + body)
            (part,) = message.iter_parts()
            video = part.get_payload(decode=True)
            uploads.append(
                (
                    self.path,
                    part.get_param("name", header="Content-Disposition"),
                    part.get_filename(),
                    part.get_content_type(),
                    video,
                )
            )
            self.send_response(422 if video == b"invalid" else 200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(
                json.dumps(
                    {
                        "text": "仅限自动化测试",
                        "model": {"name": "uni-sign-clinic", "version": "test-only"},
                        "timing_ms": {"total": 1234.5},
                    }
                ).encode()
            )

    with HTTPServer(("127.0.0.1", 0), Endpoint) as server:
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", uploads
        finally:
            server.shutdown()
            thread.join()


@contextmanager
def recording(client, session, token, mime):
    with client.websocket_connect(f"/api/sessions/{session}/live") as ws:
        ws.send_json({"type": "auth", "token": token})
        assert ws.receive_json()["role"] == "patient"
        ws.send_json({"type": "recording.start", "mimeType": mime})
        stream_id = ws.receive_json()["streamId"]
        yield ws, {"type": "recording.stop", "streamId": stream_id}


def test_live_recordings(store, database_url, tmp_path, translation_service):
    url, uploads = translation_service
    settings = Settings(
        database_url=database_url,
        pipeline_mode="live",
        data_dir=tmp_path,
        inference_base_url=url,
        mock_segment_seconds=0.001,
    )
    recognizer = RemoteRecognizer(settings)
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/health").json()["pipeline"] == "live"
        created = client.post("/api/sessions").json()
        sid = created["sessionId"]
        token = client.post("/api/sessions/join", json={"pairToken": created["pairToken"]}).json()[
            "patientToken"
        ]
        for index, ext in enumerate(("webm", "mp4")):
            mime = f"video/{ext}"
            with recording(client, sid, token, mime) as (ws, stop):
                ws.send_bytes(b"header")
                ws.send_bytes(b"middle")
                assert not store.claim()
                ws.send_bytes(b"tail")
                ws.send_json(stop)
                assert ws.receive_json()["type"] == "recording.stopped"
            assert store.snapshot(sid).streams[index].state == "completed"
            with pytest.raises(DomainError):
                store.complete_recording(stop["streamId"], 16, 42)
            assert process_one(store, recognizer, None)
            assert not store.claim()
            assert uploads[index] == (
                "/v1/translate",
                "file",
                f"video.{ext}",
                mime,
                b"headermiddletail",
            )
            clip = store.snapshot(sid).clips[index]
            assert clip.sequence == 1 and clip.stream_order == index + 1
            assert clip.source == "live" and clip.status == "completed"
            assert clip.raw_text == "仅限自动化测试" and not clip.corrected_text
            assert clip.review_status == "pending" and not clip.review_flags
            assert clip.model_version == "test-only" and clip.inference_ms == 1234
            headers = {"Authorization": "Bearer " + created["clinicianToken"]}
            patient = {"Authorization": "Bearer " + token}
            path = f"/api/sessions/{sid}/clips/{clip.clip_id}/video"
            assert client.get(path, headers=patient).status_code == 403
            assert client.get(path).status_code == 401
            other = client.post("/api/sessions").json()
            assert (
                client.get(
                    path.replace(sid, other["sessionId"]),
                    headers={"Authorization": "Bearer " + other["clinicianToken"]},
                ).status_code
                == 404
            )
            video = client.get(path, headers=headers)
            assert video.content == b"headermiddletail" and video.headers["content-type"] == mime
            assert "no-store" in video.headers["cache-control"]
            tail = client.get(path, headers={**headers, "Range": "bytes=-4"})
            assert tail.status_code == 206 and tail.content == b"tail"
            result = client.post(
                f"/api/clips/{clip.clip_id}/review",
                headers={"Authorization": "Bearer " + created["clinicianToken"]},
                json={"reviewStatus": "confirmed"},
            )
            assert result.json()["reviewStatus"] == "confirmed"
        with recording(client, sid, token, "video/webm") as (ws, stop):
            ws.send_bytes(b"invalid")
            ws.send_json(stop)
            assert ws.receive_json()["type"] == "recording.stopped"
        assert process_one(store, recognizer, None)
        failed = store.snapshot(sid).clips[-1]
        assert failed.status == "failed" and "重新录制" in failed.error
        assert not failed.raw_text and not failed.corrected_text
        with recording(client, sid, token, "video/webm") as (ws, stop):
            ws.send_json(stop)
            assert ws.receive_json()["type"] == "error"
        with recording(client, sid, token, "video/webm") as (ws, _):
            ws.send_bytes(b"partial")
        snapshot = store.snapshot(sid)
        assert all(s.state == "interrupted" for s in snapshot.streams[-2:])
        assert len(snapshot.clips) == len(uploads) == 3
        path = f"/api/sessions/{sid}/clips/{failed.clip_id}/retry"
        data = {"version": failed.version}
        assert client.post(path, headers=patient, json=data).status_code == 403
        assert client.post(path, headers=headers, json=data).json()["status"] == "queued"
        assert client.post(path, headers=headers, json=data).status_code == 409
        assert process_one(store, recognizer, None)
        assert uploads[-1] == uploads[-2]
        assert len(store.snapshot(sid).clips) == 3
        assert not store.claim()


@pytest.mark.parametrize(
    "failure, expected",
    [
        (httpx2.ReadTimeout("test"), "超时"),
        (httpx2.ConnectError("test"), "SSH"),
        (httpx2.Response(503), "服务异常"),
        (httpx2.Response(307), "服务异常"),
        (httpx2.Response(200, json={"text": "unverified"}), "格式异常"),
        (
            httpx2.Response(
                200, json={"text": "  ", "model": {"name": "uni-sign-clinic", "version": "test"}}
            ),
            "有效译文",
        ),
    ],
)
def test_no_fallback(tmp_path, monkeypatch, failure, expected):
    path = tmp_path / "clip.webm"
    path.write_bytes(b"test")

    def fail(url, **kwargs):
        assert kwargs["trust_env"] is False and kwargs["follow_redirects"] is False
        if isinstance(failure, Exception):
            raise failure
        return failure

    monkeypatch.setattr(httpx2, "post", fail)
    remote = RemoteRecognizer(Settings(database_url="unused", pipeline_mode="live", _env_file=None))
    with pytest.raises(TranslationError, match=expected):
        remote.recognize(RecognitionInput(1, "live", path))
    with pytest.raises(TranslationError, match="不匹配"):
        remote.recognize(RecognitionInput(1, "mock", path))


def test_only_local_tunnel():
    with pytest.raises(ValidationError):
        Settings(database_url="unused", inference_base_url="http://outside.example", _env_file=None)


def test_context(client):
    assert client.get("/api/inference/health").json()["status"] == "mock"
    created = client.post("/api/sessions").json()
    url = "/api/sessions/" + created["sessionId"]
    headers = {"Authorization": "Bearer " + created["clinicianToken"]}
    token = client.post("/api/sessions/join", json={"pairToken": created["pairToken"]}).json()[
        "patientToken"
    ]
    initial = client.get(url, headers=headers).json()["context"]
    assert initial == {"scenario": "routine", "allergyStatus": "unchecked", "version": 0}
    data = {**initial, "scenario": "emergency", "allergyStatus": "unknown"}
    assert (
        client.post(
            url + "/context", headers={"Authorization": "Bearer " + token}, json=data
        ).status_code
        == 403
    )
    assert client.post(url + "/context", headers=headers, json=data).json() == {
        **data,
        "version": 1,
    }
    assert client.post(url + "/context", headers=headers, json=initial).status_code == 409
    assert client.get(url, headers=headers).json()["context"] == {**data, "version": 1}
