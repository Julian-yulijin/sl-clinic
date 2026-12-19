import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from types import SimpleNamespace

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext

from signclinic.correction.interfaces import MockCorrector
from signclinic.db.models import Base, Clip, Consultation, RecordingStream, now
from signclinic.db.store import DomainError
from signclinic.recognition.interfaces import Segment
from signclinic.recognition.mock import MockRecognizer, MockSegmenter
from signclinic.worker.runner import process_one


def pair(client):
    created = client.post("/api/sessions").json()
    response = client.post("/api/sessions/join", json={"pairToken": created["pairToken"]})
    assert response.status_code == 200
    return created, response.json()


def headers(token):
    return {"Authorization": f"Bearer {token}"}


def enqueue(store, tmp_path, sequence=1):
    created = store.create_session()
    stream, _ = store.start_stream(created.session_id, "video/webm", tmp_path)
    store.enqueue(stream, [Segment(sequence, 0, 1000, "mock", None)])
    return created, store.snapshot(created.session_id).clips[0]


def test_migration_matches_models(store):
    with store.engine.connect() as conn:
        assert compare_metadata(MigrationContext.configure(conn), Base.metadata) == []


def test_session_auth_pairing_and_review(client, store, tmp_path):
    created, joined = pair(client)
    sid = created["sessionId"]
    token = created["clinicianToken"]
    assert client.get("/api/health").json() == {"status": "ok", "pipeline": "mock"}
    assert (
        client.post("/api/sessions/join", json={"pairToken": created["pairToken"]}).status_code
        == 401
    )
    assert client.get(f"/api/sessions/{sid}").status_code == 401
    assert (
        client.get(f"/api/sessions/{sid}", headers=headers(joined["patientToken"])).status_code
        == 403
    )
    other = client.post("/api/sessions").json()
    assert (
        client.get(f"/api/sessions/{sid}", headers=headers(other["clinicianToken"])).status_code
        == 401
    )
    stream, _ = store.start_stream(sid, "video/webm", tmp_path)
    store.enqueue(stream, [Segment(1, 0, 3000, "mock", None)])
    clip = store.snapshot(sid).clips[0]
    review = {"reviewStatus": "confirmed", "reviewNote": "已核对时间和否定"}
    assert (
        client.post(
            f"/api/clips/{clip.clip_id}/review", headers=headers(token), json=review
        ).status_code
        == 409
    )
    assert process_one(store, MockRecognizer(), MockCorrector())
    assert (
        client.post(
            f"/api/clips/{clip.clip_id}/review",
            headers=headers(joined["patientToken"]),
            json=review,
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"/api/clips/{clip.clip_id}/review",
            headers=headers(other["clinicianToken"]),
            json=review,
        ).status_code
        == 401
    )
    response = client.post(f"/api/clips/{clip.clip_id}/review", headers=headers(token), json=review)
    assert response.status_code == 200
    assert response.json()["reviewStatus"] == "confirmed"
    persisted = client.get(f"/api/sessions/{sid}", headers=headers(token)).json()["clips"][0]
    assert persisted["reviewNote"] == review["reviewNote"]
    assert persisted["source"] == "mock"
    assert persisted["rawText"] == persisted["correctedText"] == "以前用过，最近没有用"
    assert persisted["version"] == 5


def test_expired_and_invalid_pair(client, store):
    created = store.create_session()
    with store.sessions.begin() as db:
        db.get(Consultation, created.session_id).pair_expires_at = now() - timedelta(seconds=1)
    for token in (created.pair_token, "invalid"):
        assert client.post("/api/sessions/join", json={"pairToken": token}).status_code == 401


def test_one_active_stream_and_atomic_claim(store, tmp_path):
    created, clip = enqueue(store, tmp_path)
    with pytest.raises(DomainError, match="已有录制流"):
        store.start_stream(created.session_id, "video/webm", tmp_path)
    with ThreadPoolExecutor(max_workers=4) as pool:
        claims = list(pool.map(lambda _: store.claim(), range(4)))
    assert sum(value is not None for value in claims) == 1
    assert store.snapshot(created.session_id).clips[0].status == "recognizing"
    with store.sessions() as db:
        assert db.get(Clip, clip.clip_id).video_path is None


def test_worker_failures_and_correction_fallback(store, tmp_path):
    class BrokenRecognizer:
        def recognize(self, sample):
            raise RuntimeError("fixture recognition failure")

    class BrokenCorrector:
        def correct(self, result):
            raise TimeoutError("fixture correction timeout")

    first, _ = enqueue(store, tmp_path)
    assert process_one(store, BrokenRecognizer(), MockCorrector())
    assert store.snapshot(first.session_id).clips[0].status == "failed"
    second, _ = enqueue(store, tmp_path, sequence=2)
    assert process_one(store, MockRecognizer(), BrokenCorrector())
    result = store.snapshot(second.session_id).clips[0]
    assert result.status == "completed"
    assert result.corrected_text == result.raw_text == "没有药物过敏"
    assert set(result.review_flags) == {"negation", "correction_failed"}


def test_switching_modes_does_not_consume_or_fail_other_jobs(store, tmp_path):
    session, _ = enqueue(store, tmp_path)
    assert not process_one(store, MockRecognizer(), None, source="live")
    assert store.snapshot(session.session_id).clips[0].status == "queued"
    assert store.claim("mock")
    with store.worker_lock("live"):
        assert store.snapshot(session.session_id).clips[0].status == "recognizing"
    with store.worker_lock("mock"):
        assert store.snapshot(session.session_id).clips[0].status == "failed"


def test_worker_restart_marks_inflight_failed(store, tmp_path):
    session, _ = enqueue(store, tmp_path)
    store.claim()
    with store.worker_lock():
        assert store.snapshot(session.session_id).clips[0].status == "failed"


def test_video_tail_order_live_result_and_snapshot(client, store, monkeypatch):
    # Fix only the recording clock. A slow DB write must not split the header
    # into its own 10 ms Mock window. Keep the WebSocket polling clock real.
    ticks = iter((0.0, 0.001, 0.015, 0.017, 0.019))
    monkeypatch.setattr("signclinic.api.live.time", SimpleNamespace(monotonic=ticks.__next__))
    created, joined = pair(client)
    sid = created["sessionId"]
    with client.websocket_connect(f"/api/sessions/{sid}/live") as doctor:
        doctor.send_json({"type": "auth", "token": created["clinicianToken"]})
        assert doctor.receive_json()["type"] == "auth.ok"
        assert doctor.receive_json()["type"] == "session.snapshot"
        with client.websocket_connect(f"/api/sessions/{sid}/live") as patient:
            patient.send_json({"type": "auth", "token": joined["patientToken"]})
            assert patient.receive_json()["role"] == "patient"
            patient.send_json({"type": "recording.start", "mimeType": "video/webm;codecs=vp8"})
            stream = patient.receive_json()["streamId"]
            patient.send_bytes(b"header")
            patient.send_bytes(b"body")
            deadline = time.monotonic() + 3
            while not store.snapshot(sid).clips and time.monotonic() < deadline:
                time.sleep(0.01)
            assert store.snapshot(sid).clips
            assert process_one(store, MockRecognizer(), MockCorrector())
            for _ in range(10):
                event = doctor.receive_json()
                if event["type"] == "clip.updated" and event["clip"]["status"] == "completed":
                    break
                if event["type"] == "session.snapshot" and any(
                    c["status"] == "completed" for c in event["session"]["clips"]
                ):
                    break
            else:
                pytest.fail("No completed result while recording was still active")
            assert store.snapshot(sid).streams[0].state == "recording"
            patient.send_bytes(b"tail")
            patient.send_json({"type": "recording.stop", "streamId": stream})
            assert patient.receive_json()["type"] == "recording.stopped"
        with store.sessions() as db:
            record = db.get(RecordingStream, stream)
            from pathlib import Path

            assert Path(record.storage_path).read_bytes() == b"headerbodytail"
            assert record.bytes_received == len(b"headerbodytail")
            assert record.state == "completed"
        assert len(store.snapshot(sid).clips) == 2


def test_disconnect_preserves_queued_tasks(client, store):
    created, joined = pair(client)
    sid = created["sessionId"]
    with client.websocket_connect(f"/api/sessions/{sid}/live") as patient:
        patient.send_json({"type": "auth", "token": joined["patientToken"]})
        patient.receive_json()
        patient.send_json({"type": "recording.start", "mimeType": "video/webm"})
        patient.receive_json()
        time.sleep(0.03)
        patient.send_bytes(b"existing")
        deadline = time.monotonic() + 3
        while not store.snapshot(sid).clips and time.monotonic() < deadline:
            time.sleep(0.01)
        assert store.snapshot(sid).clips
    assert store.snapshot(sid).streams[0].state == "interrupted"
    assert process_one(store, MockRecognizer(), MockCorrector())
    assert store.snapshot(sid).clips[0].status == "completed"


@pytest.mark.parametrize(
    "first",
    [{"type": "auth", "token": "bad"}, {"type": "recording.start", "mimeType": "video/webm"}],
)
def test_ws_auth_required(client, first):
    created = client.post("/api/sessions").json()
    with client.websocket_connect(f"/api/sessions/{created['sessionId']}/live") as ws:
        ws.send_json(first)
        assert ws.receive_json()["type"] == "error"


def test_clinician_cannot_upload(client):
    created = client.post("/api/sessions").json()
    with client.websocket_connect(f"/api/sessions/{created['sessionId']}/live") as ws:
        ws.send_json({"type": "auth", "token": created["clinicianToken"]})
        assert ws.receive_json()["type"] == "auth.ok"
        ws.send_json({"type": "recording.start", "mimeType": "video/webm"})
        for _ in range(3):
            if ws.receive_json()["type"] == "error":
                break
        else:
            pytest.fail("clinician upload was not rejected")


def test_mock_windows_are_not_decodable_files():
    segmenter = MockSegmenter(3000)
    assert segmenter.finish(0) == []
    assert segmenter.feed(b"one", 1000) == []
    assert segmenter.feed(b"two", 3000) == [Segment(1, 0, 3000, "mock", None)]
    assert segmenter.finish(3000) == []
    segmenter.feed(b"tail", 3200)
    assert segmenter.finish(3300) == [Segment(2, 3000, 3300, "mock", None)]
