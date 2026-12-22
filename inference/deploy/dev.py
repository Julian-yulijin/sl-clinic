"""Build the local inference tree, publish :dev to ACR, then deploy its exact digest."""

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_KEY = Path.home() / ".ssh" / "a313-0_deploy"


def repository(value):
    part = r"[a-z0-9]+(?:[._-]+[a-z0-9]+)*"
    if not re.fullmatch(rf"(?:{part}\.)+aliyuncs\.com/{part}/{part}", value):
        raise ValueError(
            "Set ACR_REPOSITORY to the ACR host/namespace/repository without a tag"
        )
    return value


def build(repo, *, local=False):
    with tempfile.TemporaryDirectory() as directory:
        metadata = Path(directory) / "result.json"
        subprocess.run(
            [
                "docker",
                "buildx",
                "build",
                "--platform",
                "linux/amd64",
                # ACR Personal rejects the extra provenance manifest exported by Buildx.
                *(["--load"] if local else ["--push", "--provenance=false"]),
                "--tag",
                repo + ":dev",
                "--metadata-file",
                str(metadata),
                str(HERE.parent),
            ],
            check=True,
        )
        if local:
            return None
        digest = json.loads(metadata.read_text(encoding="utf-8")).get(
            "containerimage.digest"
        )
        if not isinstance(digest, str) or not re.fullmatch(
            "sha256:[0-9a-f]{64}", digest
        ):
            raise ValueError("Missing or invalid Buildx image digest")
        return repo + "@" + digest


def credentials(args):
    if args.known_hosts and not Path(args.known_hosts).is_file():
        raise ValueError("Missing verified SSH known_hosts file")
    if not args.auth or not Path(args.auth).expanduser().is_file():
        raise ValueError("Set CLINIC_AUTH to the path of the team auth executable")
    if not args.key.expanduser().is_file():
        raise ValueError("Missing deploy SSH key")


def remote(args, action, image=""):
    key = args.key.expanduser()
    credentials(args)
    auth = Path(args.auth).expanduser().resolve()
    # auth-guest pauses for Enter and may exit 1 for an already authorised address.
    result = subprocess.run([str(auth)], cwd=auth.parent, input=b"\r\n", timeout=90)
    if result.returncode == 1:
        print("auth returned 1, checking access via verified SSH", file=sys.stderr)
    else:
        result.check_returncode()
    command = [
        "ssh",
        "-T",
        "-o",
        "IdentitiesOnly=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "ConnectTimeout=15",
        "-i",
        str(key),
        "-p",
        "17612",
        "deploy@frp-hub.com",
        "python3",
        "-",
        action,
        args.gpu,
    ]
    if args.known_hosts:
        command[1:1] = [
            "-o",
            'UserKnownHostsFile="' + Path(args.known_hosts).resolve().as_posix() + '"',
        ]
    if image:
        command.append(image)
    subprocess.run(command, input=(HERE / "remote.py").read_bytes(), check=True)


def main(argv=None):
    settings = HERE / ".env.deploy.json"
    config = (
        json.loads(settings.read_text(encoding="utf-8-sig"))
        if settings.is_file()
        else {}
    )
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--repo", default=os.environ.get("ACR_REPOSITORY", config.get("repository", ""))
    )
    parser.add_argument("--key", type=Path, default=DEFAULT_KEY)
    parser.add_argument(
        "--gpu", choices=["cdi", "gpus"], default=config.get("gpu", "cdi")
    )
    parser.add_argument(
        "--auth", default=os.environ.get("CLINIC_AUTH", config.get("auth"))
    )
    parser.add_argument(
        "--known-hosts",
        default=os.environ.get("CLINIC_KNOWN_HOSTS", config.get("known_hosts")),
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--build-only",
        action="store_true",
        help="Load a local :dev image without pushing or connecting to SSH",
    )
    mode.add_argument("--check", action="store_true")
    mode.add_argument("--stop", action="store_true")
    mode.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    if args.gpu not in ("cdi", "gpus"):
        parser.error("gpu must be cdi or gpus")
    if args.build_only:
        build("sl-clinic-inference", local=True)
        return
    if args.stop:
        remote(args, "stop")
        return
    if args.check:
        remote(args, "check")
        return
    repo = repository(args.repo)
    print(
        f"linux/amd64 -> {repo}:dev -> deploy@frp-hub.com:17612 (127.0.0.1:18012)",
        flush=True,
    )
    if not args.dry_run:
        credentials(args)
        remote(args, "deploy", build(repo))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
