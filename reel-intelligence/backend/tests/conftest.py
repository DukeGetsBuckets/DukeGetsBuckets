import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).parent


@pytest.fixture()
def data_dir(tmp_path, monkeypatch):
    d = tmp_path / "data"
    monkeypatch.setenv("RI_DATA_DIR", str(d))
    monkeypatch.setenv("RI_ACCESS_TOKEN", "test-token")
    return d


@pytest.fixture(scope="session")
def sample_video(tmp_path_factory) -> Path:
    """Synthetic narrated reel (see make_sample.py). Skips if no TTS engine is available."""
    if not shutil.which("ffmpeg"):
        pytest.skip("ffmpeg not installed")
    if not shutil.which("espeak-ng") and sys.platform != "win32":
        pytest.skip("espeak-ng not installed (needed to synthesise narration)")
    out = tmp_path_factory.mktemp("media") / "sample_reel.mp4"
    subprocess.run([sys.executable, str(HERE / "make_sample.py"), str(out)], check=True, capture_output=True)
    return out


def whisper_model_for_tests() -> str:
    return os.environ.get("RI_TEST_WHISPER", "base")
