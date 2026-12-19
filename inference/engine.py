import hashlib
from pathlib import Path
from time import perf_counter

import torch
from rtmlib import Wholebody
from torch import nn
from torch.nn import functional as F

from .schemas import ModelInfo, Timing, Translation, VideoInfo
from .video import extract_poses


class InferenceEngine:
    def __init__(self, checkpoint: Path):
        digest = hashlib.sha256()
        with checkpoint.open("rb") as stream:
            while chunk := stream.read(1024 * 1024):
                digest.update(chunk)
            stream.seek(0)
            state = torch.load(stream, map_location="cpu", weights_only=True)

        self.model_info = ModelInfo(version=digest.hexdigest()[:12])
        self.full = "model" in state and "mt5_lora" not in state
        if self.full:
            from .stage3 import load_full_model

            self.max_frames = 256
            self.model = load_full_model(state["model"], "cuda:0")
        else:
            self._load_adapter(state)

        self.device = f"cuda:0 ({torch.cuda.get_device_name(0)})"
        self.estimator = Wholebody(
            to_openpose=False, mode="lightweight", backend="onnxruntime", device="cuda"
        )
        for component in (self.estimator.det_model, self.estimator.pose_model):
            if component.session.get_providers()[0] != "CUDAExecutionProvider":
                raise RuntimeError("Wholebody requires the ONNX Runtime CUDA provider")

    def _load_adapter(self, state: dict) -> None:
        from models import Uni_Sign
        from mt5_lora import LORA_CONFIG, install_lora
        from train import BASE_WEIGHTS, MODEL_OPTIONS, pose_state

        config = state["config"]
        if config.get("gloss_prompt"):
            raise ValueError("This service requires a checkpoint without gloss prompts")
        if any(config["mt5_lora"][key] != LORA_CONFIG[key] for key in ("rank", "alpha", "targets")):
            raise ValueError("Incompatible mT5 LoRA configuration")
        self.max_frames = config["max_frames"]

        model = Uni_Sign(MODEL_OPTIONS)
        base = torch.load(BASE_WEIGHTS, map_location="cpu", weights_only=True)
        model.load_state_dict(base["model"], strict=True)
        del base
        if state["pose"].keys() != pose_state(model).keys():
            raise ValueError("Checkpoint pose modules do not match Uni-Sign")
        model.load_state_dict({**model.state_dict(), **state["pose"]}, strict=True)
        model.mt5_model.requires_grad_(False).bfloat16()
        model.cuda()
        install_lora(model.mt5_model).load_state_dict(state["mt5_lora"], strict=True)
        self.model = model.eval()

        # The saved vocabulary already contains the CTC blank at index zero.
        self.words = state["gloss_ctc"]["words"]
        self.pool_frames = config["gloss_ctc"]["pool_frames"]
        dim = model.pose_proj.out_features
        self.head = nn.Sequential(nn.LayerNorm(dim), nn.Linear(dim, len(self.words)))
        self.head.load_state_dict(state["gloss_ctc"]["head"], strict=True)
        self.head.cuda().eval()

    @torch.inference_mode()
    def translate_pose(self, pose: dict) -> tuple[str, list[str]]:
        if self.full:
            from .stage3 import translate_full

            return translate_full(self.model, pose)

        from datasets import load_part_kp
        from train import forward

        frames = len(pose["keypoints"])
        parts = load_part_kp(pose["keypoints"], pose["scores"], force_ok=True)
        source = {name: part.unsqueeze(0) for name, part in parts.items()}
        source["attention_mask"] = torch.ones(1, frames, dtype=torch.long)
        source["name_batch"] = ["video"]
        # Uni-Sign forward requires a target even during generation. No reference is used.
        result = forward(self.model, (source, {"gt_sentence": [""]}))
        with torch.autocast("cuda", dtype=torch.bfloat16):
            tokens = self.model.generate(result, max_new_tokens=50, num_beams=4)
        text = self.model.mt5_tokenizer.batch_decode(tokens, skip_special_tokens=True)[0]

        # Exclude the mT5 instruction. The CTC head sees only the projected poses.
        poses = result["inputs_embeds"][:, -frames:, :].float()
        pooled = F.avg_pool1d(poses.transpose(1, 2), self.pool_frames, ceil_mode=True)
        logits = self.head(pooled.transpose(1, 2))[0]
        ids = torch.unique_consecutive(logits.argmax(-1)).tolist()
        return text, [self.words[i] for i in ids if i != 0]

    def translate_video(self, path: Path) -> Translation:
        start = perf_counter()
        pose, total, decode_ms, pose_ms = extract_poses(path, self.estimator, self.max_frames)
        translation_start = perf_counter()
        text, gloss = self.translate_pose(pose)
        end = perf_counter()
        return Translation(
            text=text,
            gloss=gloss,
            model=self.model_info,
            video=VideoInfo(total_frames=total, sampled_frames=len(pose["keypoints"])),
            timing_ms=Timing(
                decode=round(decode_ms, 2),
                pose=round(pose_ms, 2),
                translation=round((end - translation_start) * 1000, 2),
                total=round((end - start) * 1000, 2),
            ),
        )
