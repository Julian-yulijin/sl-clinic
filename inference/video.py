from pathlib import Path
from time import perf_counter

import cv2
import numpy as np


class InvalidVideo(ValueError):
    pass


def sample_indices(total_frames: int, max_frames: int) -> list[int]:
    if total_frames <= max_frames:
        return list(range(total_frames))
    return [i * (total_frames - 1) // (max_frames - 1) for i in range(max_frames)]


def check_container(path: Path) -> None:
    # FFmpeg can treat a truncated file as a complete, shorter recording.
    length = path.stat().st_size
    with path.open("rb") as stream:
        header = stream.read(128)
        if not header:
            raise InvalidVideo("视频文件为空")
        if header.startswith(b"\x1aE\xdf\xa3") and b"webm" in header:
            # WebM Segment length is an EBML VINT. MediaRecorder uses all ones for unknown.
            prefix, marker, data = header.partition(b"\x18\x53\x80\x67")
            if data:
                width = 9 - data[0].bit_length()
                if width > 8 or width > len(data):
                    raise InvalidVideo("WebM 长度字段损坏")
                unknown = (1 << (7 * width)) - 1
                size = int.from_bytes(data[:width], "big") & unknown
                if size != unknown and len(prefix) + len(marker) + width + size > length:
                    raise InvalidVideo("WebM 视频不完整")
            return
        if header[4:8] != b"ftyp":
            raise InvalidVideo("请上传 MP4 或 WebM 视频")

        # A fast-start MP4 can have a readable index before an incomplete media box.
        offset = 0
        while offset < length:
            stream.seek(offset)
            box = stream.read(16)
            if len(box) < 8:
                raise InvalidVideo("MP4 视频不完整")
            size = int.from_bytes(box[:4], "big")
            if size == 0:  # Box extends to EOF.
                return
            if size == 1:
                size = int.from_bytes(box[8:16], "big")
                if size < 16:
                    raise InvalidVideo("MP4 长度字段损坏")
            if size < 8 or offset + size > length:
                raise InvalidVideo("MP4 视频不完整")
            offset += size


def extract_poses(path: Path, estimator, max_frames: int) -> tuple[dict, int, float, float]:
    start = perf_counter()
    check_container(path)

    # MediaRecorder WebM files can report a negative frame count. Count decoded frames.
    cap = cv2.VideoCapture(str(path), cv2.CAP_FFMPEG)
    total = 0
    try:
        while cap.grab():
            total += 1
    finally:
        cap.release()
    if not total:
        raise InvalidVideo("视频无法解码或没有画面")

    indices = set(sample_indices(total, max_frames))
    pose = {"keypoints": [], "scores": []}
    pose_time = 0.0
    valid_body = False
    cap = cv2.VideoCapture(str(path), cv2.CAP_FFMPEG)
    try:
        for i in range(total):
            if not cap.grab():
                raise InvalidVideo("视频解码提前中断")
            if i not in indices:
                continue
            ok, frame = cap.retrieve()
            if not ok:
                raise InvalidVideo("无法读取视频帧")

            pose_start = perf_counter()
            keypoints, scores = estimator(frame)
            keypoints = np.asarray(keypoints, dtype=np.float32)
            scores = np.asarray(scores, dtype=np.float32)
            if not len(keypoints):
                raise InvalidVideo("画面中未检测到人体")
            if keypoints.shape != (len(keypoints), 133, 2) or scores.shape != keypoints.shape[:2]:
                raise ValueError("Unexpected Wholebody output shape")
            if not np.isfinite(keypoints).all() or not np.isfinite(scores).all():
                raise InvalidVideo("人体关键点包含无效数值")

            # Uni-Sign uses the first person. RTMLib can return full-frame estimates on blanks.
            body = [0, 3, 4, 5, 6, 7, 8, 9, 10]
            points = keypoints[0, body][scores[0, body] > 0.3]
            if len(points) >= 4 and np.ptp(points, axis=0).any():
                valid_body = True
            height, width = frame.shape[:2]
            pose["keypoints"].append(keypoints / np.asarray((width, height), dtype=np.float32))
            pose["scores"].append(scores)
            pose_time += perf_counter() - pose_start
    finally:
        cap.release()

    if not valid_body:
        raise InvalidVideo("视频中未检测到有效人体姿态")
    decode_time = perf_counter() - start - pose_time
    return pose, total, decode_time * 1000, pose_time * 1000
