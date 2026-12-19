"""Full pose-only Uni-Sign checkpoint. No LoRA, prompt glosses or CTC head."""

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import torch

from .video import InvalidVideo

# COCO WholeBody order used by Uni-Sign eed438b.
PARTS = {
    "body": [0, *range(3, 11)],
    "left": list(range(91, 112)),
    "right": list(range(112, 133)),
    "face_all": [*range(23, 40, 2), *range(83, 91), 53],
}


def normalize_pose(pose: dict) -> dict[str, torch.Tensor]:
    points = np.stack([frame[0] for frame in pose["keypoints"]]).astype(np.float32)
    scores = np.stack([frame[0] for frame in pose["scores"]]).astype(np.float32)
    body = PARTS["body"]
    valid = points[:, body][scores[:, body] > 0.3]
    if len(valid) < 4:
        raise InvalidVideo("人体姿态不足，请重新录制")
    lo, hi = valid.min(axis=0), valid.max(axis=0)
    scale = (hi - lo).max()
    if not np.isfinite(scale) or scale <= 0:
        raise InvalidVideo("人体姿态无效，请重新录制")
    parts = {}
    for name, indices in PARTS.items():
        xy = points[:, indices]
        if name == "body":
            xy = (xy - (lo + hi - scale) / 2) / scale
            xy = (xy - 0.5) * 2
        else:
            anchor = xy[:, -1:] if name == "face_all" else xy[:, :1]
            xy = (xy - anchor) / scale
        data = np.concatenate((xy, scores[:, indices, None]), axis=-1)
        np.clip(data, -1, 1, out=data)
        data[data[..., 2] <= 0.3] = 0
        parts[name] = torch.from_numpy(data).unsqueeze(0)
    parts["attention_mask"] = torch.ones(1, len(points), dtype=torch.long)
    return parts


def load_full_model(state: dict, device: str):
    import models
    from transformers import MT5Config, MT5ForConditionalGeneration

    # Uni_Sign normally reads a second mT5 checkpoint in its constructor.
    # Only replace that module's factory during initialization. The full state
    # already includes the encoder, decoder, embeddings and LM head.
    config = MT5Config.from_json_file(str(Path(models.mt5_path) / "config.json"))
    options = SimpleNamespace(
        dataset="CSL_Daily", hidden_dim=256, rgb_support=False, label_smoothing=0.0
    )
    with torch.device("meta"):
        skeleton = MT5ForConditionalGeneration(config)
    factory = SimpleNamespace(from_pretrained=lambda _: skeleton)
    with patch.object(models, "MT5ForConditionalGeneration", factory):
        model = models.Uni_Sign(options)
    model.load_state_dict(state, strict=True, assign=True)
    if device == "cpu":
        model = model.float()
    return model.to(device).eval()


@torch.inference_mode()
def translate_full(model, pose: dict) -> tuple[str, list[str]]:
    parameter = model.part_para
    source = normalize_pose(pose)
    for key, value in source.items():
        dtype = parameter.dtype if value.is_floating_point() else value.dtype
        source[key] = value.to(device=parameter.device, dtype=dtype)
    result = model(source, {"gt_sentence": [""]})
    tokens = model.generate(result, max_new_tokens=50, num_beams=4)
    text = model.mt5_tokenizer.batch_decode(tokens, skip_special_tokens=True)[0].strip()
    if not text:
        raise InvalidVideo("未生成有效译文，请重新录制")
    return text, []
