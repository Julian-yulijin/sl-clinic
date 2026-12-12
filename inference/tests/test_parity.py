import json
import os
import pickle
from pathlib import Path

import pytest


@pytest.mark.skipif(os.environ.get("RUN_GPU_TESTS") != "1", reason="requires WSL GPU and dev cache")
def test_control_checkpoint_matches_dev_predictions():
    from inference.engine import InferenceEngine
    from inference.video import sample_indices

    checkpoint = Path(os.environ["MODEL_CHECKPOINT"])
    engine = InferenceEngine(checkpoint)
    assert engine.model_info.version == "b23e8e8f4bdf"
    predictions = checkpoint.with_name("dev-001-predictions.json")
    expected = {row["clip_id"]: row for row in json.loads(predictions.read_text())}

    data = Path(os.environ["CLINIC_ROOT"]) / "data" / "full"
    manifest = json.loads((data / "manifest.json").read_text())
    dev = sorted((row["frames"], row["clip_id"]) for row in manifest if row["split"] == "dev")
    short, long = dev[:6], dev[-6:]
    assert len(short) == len(long) == 6
    assert short[-1][0] <= engine.max_frames < long[0][0]

    mismatches = []
    for frames, clip_id in short + long:
        with (data / "poses" / f"{clip_id}.pkl").open("rb") as stream:
            cache = pickle.load(stream)
        assert len(cache["keypoints"]) == len(cache["scores"]) == frames, clip_id
        indices = sample_indices(frames, engine.max_frames)
        pose = {key: [cache[key][i] for i in indices] for key in ("keypoints", "scores")}
        text, gloss = engine.translate_pose(pose)
        if text != expected[clip_id]["prediction"]:
            mismatches.append((clip_id, "translation"))
        if gloss != expected[clip_id]["gloss_prediction"].split():
            mismatches.append((clip_id, "gloss"))
    assert not mismatches
