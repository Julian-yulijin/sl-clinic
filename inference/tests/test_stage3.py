import os
from pathlib import Path

import numpy as np
import pytest
import torch

from inference.stage3 import load_full_model, normalize_pose, translate_full
from inference.video import InvalidVideo


def sample():
    rng = np.random.default_rng(7)
    return {
        "keypoints": rng.random((8, 1, 133, 2), dtype=np.float32),
        "scores": np.ones((8, 1, 133), dtype=np.float32),
    }


def test_parts_are_body_scaled_and_relative_to_the_correct_anchors():
    pose = sample()
    pose["scores"][0, 0, 92] = 0.2
    result = normalize_pose(pose)
    assert result["body"].shape == (1, 8, 9, 3)
    assert result["left"].shape == result["right"].shape == (1, 8, 21, 3)
    assert result["face_all"].shape == (1, 8, 18, 3)
    assert result["attention_mask"].tolist() == [[1] * 8]
    assert not result["left"][0, 0, 1].any()
    assert not result["face_all"][0, :, -1, :2].any()
    for part in ("left", "right"):
        assert not result[part][0, :, 0, :2].any()
    pose["keypoints"] = 0.5 * pose["keypoints"] + 0.1
    shifted = normalize_pose(pose)
    for key in result:
        torch.testing.assert_close(result[key], shifted[key])


def test_invalid_pose_is_not_translated():
    pose = sample()
    pose["scores"].fill(0)
    with pytest.raises(InvalidVideo):
        normalize_pose(pose)
    pose = sample()
    pose["keypoints"].fill(0)
    with pytest.raises(InvalidVideo):
        normalize_pose(pose)


@pytest.mark.skipif(os.getenv("RUN_STAGE3_TESTS") != "1", reason="requires full checkpoint")
def test_full_checkpoint_load_and_generation():
    path = Path(os.environ["MODEL_CHECKPOINT"])
    weights = torch.load(path, map_location="cpu", weights_only=True)["model"]
    device = "cuda:0" if torch.cuda.is_available() else "cpu"
    model = load_full_model(weights, device)
    assert set(model.state_dict()) == set(weights)
    assert model.lang == "Chinese"
    text, gloss = translate_full(model, sample())
    assert isinstance(text, str) and text
    assert gloss == []
