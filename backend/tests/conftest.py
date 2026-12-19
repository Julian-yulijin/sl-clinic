import os

import pytest
from dotenv import dotenv_values
from fastapi.testclient import TestClient
from sqlalchemy import delete
from sqlalchemy.engine import make_url

from signclinic.api.app import create_app
from signclinic.config import ROOT, Settings
from signclinic.db.migrate import migrate
from signclinic.db.models import Clip, Consultation, RecordingStream
from signclinic.db.store import Store


@pytest.fixture(scope="session")
def database_url():
    url = os.environ.get("TEST_DATABASE_URL") or dotenv_values(ROOT / ".env")["TEST_DATABASE_URL"]
    parsed = make_url(url)
    if parsed.get_backend_name() != "mysql" or not parsed.database.endswith("_test"):
        raise RuntimeError(
            "TEST_DATABASE_URL must point to a dedicated MySQL database ending _test"
        )
    migrate(url)
    return url


@pytest.fixture
def store(database_url):
    result = Store(database_url)
    with result.sessions.begin() as db:
        db.execute(delete(Clip))
        db.execute(delete(RecordingStream))
        db.execute(delete(Consultation))
    yield result
    result.close()


@pytest.fixture
def client(store, database_url, tmp_path):
    settings = Settings(
        database_url=database_url,
        data_dir=tmp_path,
        pipeline_mode="mock",
        mock_segment_seconds=0.01,
        poll_seconds=0.01,
    )
    with TestClient(create_app(settings)) as result:
        yield result
