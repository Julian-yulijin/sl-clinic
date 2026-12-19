from pathlib import Path
from typing import Literal

from pydantic import Field, HttpUrl, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url

ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=ROOT / ".env", extra="ignore")
    database_url: str
    pipeline_mode: Literal["mock", "live"] = "mock"
    inference_base_url: HttpUrl = HttpUrl("http://127.0.0.1:8010")
    inference_timeout_seconds: float = Field(default=60, gt=0, allow_inf_nan=False)
    data_dir: Path = ROOT / "var"
    mock_segment_seconds: float = Field(default=3, gt=0)
    poll_seconds: float = Field(default=0.3, gt=0)

    @field_validator("inference_base_url")
    @classmethod
    def local_tunnel(cls, url: HttpUrl) -> HttpUrl:
        if url.host not in {"127.0.0.1", "localhost", "[::1]"} or any(
            (url.username, url.password, url.query, url.fragment, url.path != "/")
        ):
            raise ValueError("Use a local SSH tunnel origin for video uploads")
        return url


class TestDatabaseSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=ROOT / ".env", extra="ignore")
    test_database_url: str


def get_test_database_url():
    url = TestDatabaseSettings().test_database_url
    parsed = make_url(url)
    if (
        parsed.get_backend_name() != "mysql"
        or not parsed.database
        or not parsed.database.endswith("_test")
    ):
        raise ValueError("TEST_DATABASE_URL must be a dedicated MySQL database ending _test")
    return url
