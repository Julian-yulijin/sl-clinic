# 本地一键部署推理开发版

在仓库根目录运行 `python inference/deploy/dev.py`。本地 Buildx 构建当前工作区的 Linux amd64 镜像并推送到阿里云 ACR 的 `:dev`。脚本读取本次推送的 SHA-256 摘要，执行团队 auth，再用一次 SSH 登录，由服务器按摘要拉取。无需 Actions 或服务器访问 Docker Hub。推送时禁用 Buildx 的额外构建证明清单，以兼容 ACR 个人版。

开发容器名为 `sl-clinic-inference-dev`，仅发布到 GPU 服务器的 `127.0.0.1:18012`，容器内监听 8010。原有 8010 隧道和业务后端保持原样。仅供开发测试，禁止传入真实患者数据。

## 首次准备

1. 本机准备 Python 3.10+、OpenSSH、Docker 和 Buildx，使用 Linux 容器。构建机需能访问基础镜像、Debian、GitHub 及 PyPI。构建时取固定版本的 Uni-Sign 源码，推理权重、认证程序和密钥均不进入构建上下文。
2. 使用团队私有 ACR 仓库，允许更新 dev 标签。在本地执行 `docker login <ACR域名>`，在 GPU 机 deploy 的 Rootless Docker 下单独登录同一域名。本地需要推送权限，服务端仅需拉取。密码由 Docker 交互接收，不写入项目。
3. 只使用团队提供并核验过的 auth 程序。请向管理员核对 SSH 主机指纹，准备包含 `[frp-hub.com]:17612` 的 known_hosts。默认使用系统 SSH 配置和 `~/.ssh/a313-0_deploy`，可通过 `--key` 覆盖。私钥有口令时可在已启用的本机 SSH agent 中执行 `ssh-add "$HOME/.ssh/a313-0_deploy"`，否则每次 SSH 会提示输入一次。无需将私钥发到服务器。
4. 在本目录新建被 Git 忽略的 `.env.deploy.json`。示例中的路径和仓库地址请换为实际值。已配置系统 known_hosts 可省略 known_hosts 字段。也可设置环境变量 `ACR_REPOSITORY`、`CLINIC_AUTH`、`CLINIC_KNOWN_HOSTS`。命令行参数优先。

```json
{
  "repository": "registry.cn-hangzhou.aliyuncs.com/example/sl-clinic-inference",
  "auth": "D:/tools/auth-guest.exe",
  "known_hosts": "D:/tools/gpu_known_hosts",
  "gpu": "cdi"
}
```

5. 服务器 deploy 需要 Python 3.10+、Rootless Docker 用户套接字和 NVIDIA 容器支持。默认使用 CDI，若管理员配置了另一种 NVIDIA runtime，可选 `--gpu gpus`。请由有权限的模型维护者按[整模说明](../README.md)一次性准备以下文件。只复制列出的模型资源，无需开放其他用户的家目录。

```text
~/sl-clinic-assets/
├── weights/csl_clinic_stage3_best.pth
└── Uni-Sign/pretrained_weight/
    ├── mt5-base/{config.json,spiece.model,tokenizer_config.json,special_tokens_map.json}
    └── rtmlib/hub/checkpoints/  （lightweight 检测和姿态两个 ONNX 文件）
```

RTMLib 缓存使用解压后的 `yolox_tiny_8xb8-300e_humanart-6f3252f9.onnx` 和 `rtmw-dw-l-m_simcc-cocktail14_270e-256x192_20231122.onnx`，不要保留同名 ZIP。缓存以只读方式挂载，容器不会在启动时下载模型。

## 开发和停机

```powershell
python inference/deploy/dev.py --build-only
python inference/deploy/dev.py --dry-run
python inference/deploy/dev.py --check
python inference/deploy/dev.py
python inference/deploy/dev.py --stop
```

- build-only 独立构建并加载本地镜像 `sl-clinic-inference:dev`，不需要 ACR 配置，不推送或登录 GPU。首次构建仍需下载基础镜像和依赖。
- dry-run 只显示目标。check 自动执行 auth 和 SSH，检查用户、Rootless Docker 及模型文件，不拉取镜像或启动模型。auth 的按键提示自动输入回车，返回 1 时可能是已有网络授权，继续由严格核对主机指纹的 SSH 判断。SSH 失败时不会执行远端操作。
- 部署前校验权重摘要，拉取镜像后先在临时容器检查 CUDA。仅替换带项目标签的开发容器。切换期间会短暂停服。启动后轮询 /health，核对 GPU、就绪状态及权重版本。启动或健康检查失败时尝试恢复之前容器及运行状态，ACR 的 dev 标签不会回退。
- stop 只停止本脚本管理的开发容器。开发容器不开机自启。旧版宿主机服务不在本脚本管理范围。SSH 意外断开时可在服务器运行 `docker ps -a` 检查残留的 -previous 容器，确认状态后再部署。
- 调试时在 GPU 服务器执行 `docker logs --tail 80 sl-clinic-inference-dev` 或 `curl -fsS http://127.0.0.1:18012/health`。本地模拟测试运行 `python -m unittest discover -s inference/deploy -v`，不需要 Docker 和 GPU。
