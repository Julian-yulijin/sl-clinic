from concurrent.futures import ThreadPoolExecutor
from threading import Event

import pytest
from fastapi.testclient import TestClient

from inference import engine
from inference.app import app
from inference.schemas import ModelInfo, Timing, Translation, VideoInfo
from inference.video import InvalidVideo


class StubEngine:
    device = "test"
    model_info = ModelInfo(version="0123456789ab")

    def __init__(self, checkpoint):
        self.checkpoint = checkpoint
        self.paths = []
        self.entered = Event()
        self.release = Event()

    def translate_video(self, path):
        self.paths.append(path)
        data = path.read_bytes()
        if data == b"wait":
            self.entered.set()
            assert self.release.wait(timeout=5)
        elif not data:
            raise InvalidVideo("视频文件为空")
        elif data == b"error":
            raise RuntimeError("inference failed")
        return Translation(
            text=data.decode(),
            gloss=["问", "哪里"],
            model=self.model_info,
            video=VideoInfo(total_frames=320, sampled_frames=256),
            timing_ms=Timing(decode=1, pose=8, translation=2, total=11),
        )


@pytest.fixture
def service(monkeypatch, tmp_path):
    checkpoint = tmp_path / "test.pth"
    monkeypatch.setenv("MODEL_CHECKPOINT", str(checkpoint))
    instances = []

    def load(path):
        instances.append(StubEngine(path))
        return instances[-1]

    monkeypatch.setattr(engine, "InferenceEngine", load)
    with TestClient(app) as client:
        yield client, instances[0]
    assert len(instances) == 1
    assert instances[0].checkpoint == checkpoint
    assert all(not path.exists() for path in instances[0].paths)


def test_upload_and_health_share_checkpoint(service):
    client, model = service
    assert client.get("/health").json() == {
        "status": "ready",
        "device": "test",
        "model": model.model_info.model_dump(),
    }
    assert client.get("/docs").status_code == 200
    response = client.post("/v1/translate", files={"file": ("clip.webm", b"example")})
    assert response.status_code == 200
    assert response.json() == {
        "text": "example",
        "gloss": ["问", "哪里"],
        "model": {"name": "uni-sign-clinic", "version": "0123456789ab"},
        "video": {"total_frames": 320, "sampled_frames": 256},
        "timing_ms": {"decode": 1, "pose": 8, "translation": 2, "total": 11},
    }
    assert not model.paths[0].exists()


def test_failed_uploads_remove_files_and_release_lock(service):
    client, model = service
    assert client.post("/v1/translate").status_code == 422
    response = client.post("/v1/translate", files={"file": ("empty.mp4", b"")})
    assert response.status_code == 422
    assert response.json() == {"detail": "视频文件为空"}
    with pytest.raises(RuntimeError, match="inference failed"):
        client.post("/v1/translate", files={"file": ("a.mp4", b"error")})
    assert all(not path.exists() for path in model.paths)
    assert client.post("/v1/translate", files={"file": ("b.mp4", b"ok")}).is_success


def test_concurrent_uploads_are_serial_and_health_remains_available(service):
    client, model = service

    def send(data):
        response = client.post("/v1/translate", files={"file": ("same.webm", data)})
        return response.json()["text"]

    with ThreadPoolExecutor(2) as pool:
        first = pool.submit(send, b"wait")
        assert model.entered.wait(timeout=5)
        second = pool.submit(send, b"second")
        try:
            assert client.get("/health").status_code == 200
            assert not second.done()
            assert len(model.paths) == 1
        finally:
            model.release.set()
        assert [first.result(), second.result()] == ["wait", "second"]
    assert model.paths[0] != model.paths[1]


def test_missing_checkpoint_prevents_startup(monkeypatch, tmp_path):
    monkeypatch.setenv("MODEL_CHECKPOINT", str(tmp_path / "missing.pth"))
    with pytest.raises(FileNotFoundError, match="missing.pth"), TestClient(app):
        pytest.fail("service accepted a missing checkpoint")
