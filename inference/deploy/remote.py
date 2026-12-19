"""Read from SSH stdin. Run only against the deploy user's local rootless Docker socket."""

import getpass
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

NAME = "sl-clinic-inference-dev"
LABEL = "sl-clinic.inference.dev"
SHA = "f4c5dd31ac1d1831fe42267211420e169fbacdd37f4b8a6066048d8b3a7d4674"
ROOT = Path.home() / "sl-clinic-assets"
WEIGHTS = ROOT / "weights" / "csl_clinic_stage3_best.pth"
CACHE = ROOT / "Uni-Sign" / "pretrained_weight"


def docker(*args):
    result = subprocess.run(
        ["docker", *args], check=True, stdout=subprocess.PIPE, text=True
    )
    return result.stdout.strip()


def verify_assets():
    for file in (
        "config.json",
        "spiece.model",
        "tokenizer_config.json",
        "special_tokens_map.json",
    ):
        if not (CACHE / "mt5-base" / file).is_file():
            raise RuntimeError(f"Missing mT5 asset: {file}")
    for model in (
        "yolox_tiny_8xb8-300e_humanart-6f3252f9",
        "rtmw-dw-l-m_simcc-cocktail14_270e-256x192_20231122",
    ):
        path = CACHE / "rtmlib/hub/checkpoints" / (model + ".onnx")
        if (
            not path.is_file()
            or not path.stat().st_size
            or path.with_suffix(".zip").exists()
        ):
            raise RuntimeError(f"Preload {path} without the zip archive")
    digest = hashlib.sha256()
    with WEIGHTS.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != SHA:
        raise RuntimeError("Unexpected Stage 3 checkpoint")


def healthy(container):
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for _ in range(90):
        if docker("inspect", "-f", "{{.State.Running}}", container) != "true":
            break
        try:
            with client.open("http://127.0.0.1:18012/health", timeout=2) as response:
                data = json.load(response)
            if (
                data["status"] == "ready"
                and data["model"]["version"] == SHA[:12]
                and data["device"].startswith("cuda:")
            ):
                return
        except (OSError, ValueError, KeyError):
            pass
        time.sleep(2)
    raise RuntimeError("Inference did not become ready on GPU")


def deploy(image, gpu, old):
    previous = NAME + "-previous"
    docker("pull", image)
    # Check that this rootless daemon can actually expose CUDA before stopping the old service.
    docker(
        "run",
        "--rm",
        "--network=none",
        *gpu,
        image,
        ".venv/bin/python",
        "-c",
        "import torch; raise SystemExit(0 if torch.cuda.is_available() else 'CUDA unavailable')",
    )
    restart = False
    if old:
        restart = docker("inspect", "-f", "{{.State.Running}}", NAME) == "true"
        docker("rename", NAME, previous)
    new = None
    try:
        if restart:
            docker("stop", previous)
        new = docker(
            "create",
            "--name",
            NAME,
            "--label",
            LABEL + "=1",
            "--restart=no",
            "--publish",
            "127.0.0.1:18012:8010",
            "--mount",
            f"type=bind,src={WEIGHTS},dst=/weights/{WEIGHTS.name},readonly",
            "--mount",
            f"type=bind,src={CACHE},dst=/opt/clinic/Uni-Sign/pretrained_weight,readonly",
            *gpu,
            image,
        )
        docker("start", new)
        healthy(new)
    except BaseException:
        if new:
            docker("rm", "-f", new)
        if old:
            docker("rename", previous, NAME)
            if restart:
                docker("start", NAME)
                healthy(NAME)
        raise
    if old:
        docker("rm", previous)
    print("GPU ready:", image)


def main(action, mode, image=""):
    import fcntl

    if getpass.getuser() != "deploy" or os.getuid() == 0:
        raise RuntimeError("Use the unprivileged deploy account")
    runtime = Path("/run/user") / str(os.getuid())
    os.environ.pop("DOCKER_CONTEXT", None)
    os.environ["DOCKER_HOST"] = "unix://" + str(runtime / "docker.sock")
    with (runtime / (NAME + ".lock")).open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if "name=rootless" not in json.loads(
            docker("info", "-f", "{{json .SecurityOptions}}")
        ):
            raise RuntimeError("Rootless Docker required")
        names = docker("ps", "-a", "--format", "{{.Names}}").splitlines()
        old = NAME in names
        if old:
            labels = json.loads(
                docker("inspect", "-f", "{{json .Config.Labels}}", NAME)
            )
            if not labels or labels.get(LABEL) != "1":
                raise RuntimeError("Refusing to replace an unmanaged container")
        if action == "stop":
            if old:
                docker("stop", NAME)
            print("Development container stopped or absent")
            return
        print("Rootless Docker verified. Checking assets at", ROOT, flush=True)
        verify_assets()
        gpu = ["--device", "nvidia.com/gpu=all"] if mode == "cdi" else ["--gpus", "all"]
        if action == "check":
            print("Rootless Docker and assets OK. GPU access checked at startup.")
            return
        if action != "deploy" or not image:
            raise ValueError("Invalid action")
        deploy(image, gpu, old)


if __name__ == "__main__":
    main(*sys.argv[1:])
