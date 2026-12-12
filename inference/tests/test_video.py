import cv2
import numpy as np
import pytest

from inference.video import InvalidVideo, check_container, extract_poses, sample_indices


def test_sampling_matches_dev_including_endpoints():
    assert sample_indices(1, 256) == [0]
    assert sample_indices(4, 4) == [0, 1, 2, 3]
    assert sample_indices(9, 4) == [0, 2, 5, 8]
    assert sample_indices(825, 256) == [i * 824 // 255 for i in range(256)]


@pytest.fixture
def clip(tmp_path):
    path = tmp_path / "test.mp4"
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), 15, (64, 32))
    assert writer.isOpened()
    try:
        for i in range(9):
            writer.write(np.full((32, 64, 3), i * 30, dtype=np.uint8))
    finally:
        writer.release()
    return path


def test_decode_samples_only_selected_frames_and_normalizes_xy(clip):
    seen = []

    def estimator(frame):
        seen.append(round(frame.mean() / 30))
        points = np.full((1, 133, 2), (16, 24))
        points[0, 5] = [32, 16]
        return points, np.ones((1, 133))

    pose, total, decode_ms, pose_ms = extract_poses(clip, estimator, 4)
    assert total == 9
    assert seen == [0, 2, 5, 8]
    assert decode_ms > 0 and pose_ms > 0
    assert pose["keypoints"][0].shape == (1, 133, 2)
    assert pose["keypoints"][0].dtype == pose["scores"][0].dtype == np.float32
    assert pose["keypoints"][0][0, 0].tolist() == [0.25, 0.75]


def test_low_score_full_frame_estimates_do_not_count_as_a_person(clip):
    def estimator(frame):
        points = np.arange(266).reshape(1, 133, 2)
        return points, np.full((1, 133), 0.1)

    with pytest.raises(InvalidVideo, match="有效人体姿态"):
        extract_poses(clip, estimator, 256)


@pytest.mark.parametrize("data", [b"", b"#EXTM3U", b"\x00\x00\x00\x18ftypisom"])
def test_invalid_file_never_reaches_estimator(tmp_path, data):
    path = tmp_path / "upload.mp4"
    path.write_bytes(data)
    with pytest.raises(InvalidVideo):
        extract_poses(path, pytest.fail, 256)


def test_webm_checks_segment_length_without_relying_on_frame_count(tmp_path):
    path = tmp_path / "clip.webm"
    prefix = b"\x1aE\xdf\xa3\x87\x42\x82\x84webm\x18\x53\x80\x67"
    path.write_bytes(prefix + b"\x01" + b"\xff" * 7 + b"payload")
    check_container(path)
    path.write_bytes(prefix + b"\x40\x07payload")
    check_container(path)
    path.write_bytes(prefix + b"\x40\x07pay")
    with pytest.raises(InvalidVideo, match="不完整"):
        extract_poses(path, pytest.fail, 256)


def test_truncated_mp4_media_box_is_rejected(clip):
    data = clip.read_bytes()
    clip.write_bytes(data[: len(data) // 2])
    with pytest.raises(InvalidVideo, match="不完整"):
        extract_poses(clip, pytest.fail, 256)
