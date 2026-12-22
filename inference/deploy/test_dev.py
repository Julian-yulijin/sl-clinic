import json
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

import dev
import remote

REPO = "registry.cn-test.aliyuncs.com/team/clinic"
DIGEST = "sha256:" + "a" * 64


class DeployTests(unittest.TestCase):
    def setUp(self):
        self.options = ["--repo", REPO, "--key", __file__, "--auth", __file__]

    @patch("dev.subprocess.run")
    def test_order_and_digest(self, run):
        def emulate(cmd, **kwargs):
            if cmd[0] == "docker":
                self.assertIn(REPO + ":dev", cmd)
                self.assertIn("--push", cmd)
                self.assertIn("--provenance=false", cmd)
                path = Path(cmd[cmd.index("--metadata-file") + 1])
                path.write_text(json.dumps({"containerimage.digest": DIGEST}))
            return subprocess.CompletedProcess(cmd, 0)

        run.side_effect = emulate
        dev.main(self.options)
        build, auth, ssh = run.call_args_list
        self.assertEqual(build.args[0][:3], ["docker", "buildx", "build"])
        self.assertEqual(auth.args[0], [str(Path(__file__).resolve())])
        self.assertEqual(ssh.args[0][-1], REPO + "@" + DIGEST)
        self.assertIn("deploy@frp-hub.com", ssh.args[0])
        self.assertIn("StrictHostKeyChecking=yes", ssh.args[0])

    @patch("dev.subprocess.run")
    def test_local_build_skips_registry_and_ssh(self, run):
        dev.main(["--build-only"])
        run.assert_called_once()
        command = run.call_args.args[0]
        self.assertIn("sl-clinic-inference:dev", command)
        self.assertIn("--load", command)
        self.assertNotIn("--push", command)
        self.assertEqual(command[-1], str(dev.HERE.parent))

    @patch("dev.subprocess.run")
    def test_no_side_effects(self, run):
        dev.main(self.options + ["--dry-run"])
        for bad in (REPO + ":latest", "docker.io/team/clinic", REPO + ";id"):
            with self.assertRaises(ValueError):
                dev.main(["--repo", bad])
        run.assert_not_called()

    @patch("dev.subprocess.run")
    def test_failure_stops_pipeline(self, run):
        run.side_effect = subprocess.CalledProcessError(2, "failed")
        for args in ([], ["--check"], ["--stop"]):
            run.reset_mock()
            with self.assertRaises(subprocess.CalledProcessError):
                dev.main(self.options + args)
            self.assertEqual(run.call_count, 1)
            self.assertNotEqual(run.call_args.args[0][0], "ssh")

    @patch("dev.subprocess.run")
    def test_missing_digest(self, run):
        def invalid(cmd, **kwargs):
            Path(cmd[cmd.index("--metadata-file") + 1]).write_text("{}")

        run.side_effect = invalid
        with self.assertRaises(ValueError):
            dev.main(self.options)
        self.assertEqual(run.call_count, 1)

    @patch("remote.healthy", side_effect=[RuntimeError("bad health"), None])
    @patch("remote.docker")
    def test_rollback(self, docker, healthy):
        docker.side_effect = lambda *args: {
            "inspect": "true",
            "create": "candidate",
        }.get(args[0], "")
        with self.assertRaisesRegex(RuntimeError, "bad health"):
            remote.deploy(REPO + "@" + DIGEST, ["--gpus", "all"], True)
        calls = [c.args for c in docker.call_args_list]
        self.assertEqual(calls[0][0], "pull")
        self.assertIn("127.0.0.1:18012:8010", calls[5])
        self.assertEqual(
            calls[-3:],
            [
                ("rm", "-f", "candidate"),
                ("rename", remote.NAME + "-previous", remote.NAME),
                ("start", remote.NAME),
            ],
        )
        healthy.assert_called_with(remote.NAME)

    @patch("remote.docker", side_effect=RuntimeError("ACR unavailable"))
    def test_pull_error_preserves_old(self, docker):
        with self.assertRaises(RuntimeError):
            remote.deploy("image", [], True)
        docker.assert_called_once_with("pull", "image")

    @patch("dev.subprocess.run")
    def test_already_authenticated_requires_verified_ssh(self, run):
        run.side_effect = [
            subprocess.CompletedProcess(["auth"], 1),
            subprocess.CalledProcessError(255, "ssh"),
        ]
        with self.assertRaises(subprocess.CalledProcessError):
            dev.main(self.options + ["--check"])
        self.assertEqual(run.call_args_list[0].kwargs["input"], b"\r\n")
        self.assertEqual(run.call_args.args[0][0], "ssh")
        self.assertEqual(run.call_args.args[0][-2], "check")

    @patch("dev.subprocess.run")
    def test_auth_error_aborts(self, run):
        run.return_value = subprocess.CompletedProcess(["auth"], 2)
        with self.assertRaises(subprocess.CalledProcessError):
            dev.main(self.options + ["--stop"])
        run.assert_called_once()

    @patch("remote.docker", side_effect=["pulled", RuntimeError("No GPU")])
    def test_broken_gpu_keeps_existing_container(self, docker):
        with self.assertRaisesRegex(RuntimeError, "No GPU"):
            remote.deploy("image", ["--gpus", "all"], True)
        self.assertEqual([c.args[0] for c in docker.call_args_list], ["pull", "run"])

    @patch("remote.docker")
    def test_initial_deploy_does_not_touch_other_containers(self, docker):
        docker.side_effect = lambda *args: "candidate" if args[0] == "create" else ""
        with patch("remote.healthy") as ready:
            remote.deploy("image", ["--device", "nvidia.com/gpu=all"], False)
        ready.assert_called_once_with("candidate")
        self.assertEqual(
            [c.args[0] for c in docker.call_args_list],
            ["pull", "run", "create", "start"],
        )
        create = docker.call_args_list[2].args
        self.assertIn("--restart=no", create)
        self.assertEqual(sum(value.endswith(",readonly") for value in create), 2)
