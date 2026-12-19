# Uni-Sign 手语整句翻译服务

一条完整视频对应一句话。服务在 WSL2 的 NVIDIA GPU 上提取 133 个全身关键点，返回中文译文、CTC 预测手势词和分阶段耗时。问诊 API、MySQL、Worker 和外部 LLM 均无需启动。

开发版使用 [ACR 一键部署](deploy/README.md)。首次准备后，在仓库根目录运行 `python inference/deploy/dev.py`。

## 完整 Stage 3 权重

[项目归档](https://gitcode.com/rrrrryw/ruanchuang1)中的 `weights/csl_clinic_stage3_best.pth` 是姿态版整模。先核对 SHA-256 为 `f4c5dd31ac1d1831fe42267211420e169fbacdd37f4b8a6066048d8b3a7d4674`。这种格式已经包含 mT5 参数，无需另一个 CSL-Daily 检查点或训练仓库。没有 CTC 分类头，接口的 `gloss` 返回空列表。不要用手势词是否为空判断翻译质量。

使用 [Uni-Sign eed438b](https://github.com/ZechengLi19/Uni-Sign/tree/eed438bcb49e30405cd6ccdfcccca330c134e830) 的 models.py、config.py、deformable_attention_2d.py 和 stgcn_layers。将 [google/mt5-base](https://huggingface.co/google/mt5-base/tree/main) 的 config.json、spiece.model、tokenizer_config.json、special_tokens_map.json 放入 Uni-Sign/pretrained_weight/mt5-base。首次运行时 RTMLib 需要下载 lightweight 模式的检测和姿态 ONNX 文件，可提前缓存至 Uni-Sign/pretrained_weight/rtmlib/hub/checkpoints。

在 Linux 上准备独立的 Python 3.12 虚拟环境，在问诊仓库根目录执行以下命令。按机器实际路径设置变量，模型及环境放在仓库外。

```bash
export CLINIC_ROOT="$HOME/sl-clinic-workspace/stage3-52c68d6"
export UNI_SIGN_ROOT="$CLINIC_ROOT/Uni-Sign"
export MODEL_CHECKPOINT="$CLINIC_ROOT/weights/csl_clinic_stage3_best.pth"
export INFERENCE_PROFILE=stage3
uv venv --python 3.12 "$CLINIC_ROOT/.venv"
bash inference/run.sh install stage3
RUN_STAGE3_TESTS=1 bash inference/run.sh test -q
bash inference/run.sh serve
```

`INFERENCE_PROFILE=stage3` 隔离旧版 Python 3.10 的扩展依赖，权重结构由加载器严格检查。仅支持姿态版，采样上限为 256 帧。测试使用合成关键点检查生成通路，不评价语义准确度。实际使用前请在授权手语样例上另行复核。

## LoRA 权重启动

在 Debian WSL 的仓库根目录运行。使用现有的 Python 3.10.21 训练环境和 CUDA，首次安装会把服务依赖写入 `~/.local/share/signclinic/inference-py310`，训练虚拟环境保持原样。

```bash
cd /mnt/c/Users/AimMetal/Documents/code/project/a313-0
bash inference/run.sh install
bash inference/run.sh serve
```

打开 [Swagger](http://127.0.0.1:8010/docs)，在 `POST /v1/translate` 选择 **Try it out**，上传完整视频并执行。按 Ctrl+C 退出服务并释放显存。

| 环境变量           | 默认位置                                                 | 用途                                                            |
| ------------------ | -------------------------------------------------------- | --------------------------------------------------------------- |
| `CLINIC_ROOT`      | `$HOME/code/stl/clinic-pose-finetune`                    | 训练仓库、LoRA 模块和 .venv                                     |
| `UNI_SIGN_ROOT`    | `$HOME/models/Uni-Sign`                                  | Uni-Sign 源码、CSL-Daily 基础权重、mT5、RTMLib 和两份 ONNX 模型 |
| `MODEL_CHECKPOINT` | `$CLINIC_ROOT/runs/predicted-gloss-256/control/best.pth` | 临床整句微调检查点                                              |

已验证的本地版本为训练仓库 `70e3497`、Uni-Sign `eed438b`。更换机器时需准备这两个项目及本地模型，两个根目录请使用绝对路径。普通推理无需原始数据集、缓存姿态或人工标注。

## 调用

在第二个 WSL 终端执行。示例使用 Uni-Sign 本机已有的 MP4。

```bash
curl -fsS http://127.0.0.1:8010/health
curl -fsS -F "file=@$HOME/models/Uni-Sign/deployment/samples/S000362_P0004_T00.mp4" \
  http://127.0.0.1:8010/v1/translate
```

上传字段为 `file`，使用 `multipart/form-data`。浏览器录制的 WebM 需要包含从首块到尾块的完整内容。服务根据实际解码帧数均匀取样，保留首尾帧。每个请求使用独立临时文件，结束后自动删除。

以下响应来自用 CSL-Clinic 验证样本 `IMG_2481` 编码的 WebM。

```json
{
  "text": "如果用什么药效果好吗?",
  "gloss": ["该", "什么", "好", "好"],
  "model": { "name": "uni-sign-clinic", "version": "b23e8e8f4bdf" },
  "video": { "total_frames": 200, "sampled_frames": 200 },
  "timing_ms": { "decode": 57.38, "pose": 5344.07, "translation": 372.26, "total": 5773.75 }
}
```

这条样本的参考句是“该用什么药效果好呢?”。模型仍有误译，输出保留原始预测。手势词单独解码，不加入 mT5 提示。单进程串行执行推理，`timing_ms.total` 从开始解码算到获得结果，不含上传和排队时间。

空文件、无法解码、容器声明长度超过文件大小或无有效人体姿态时返回 HTTP 422，原因见 `detail`。浏览器生成的 [WebM Segment](https://www.rfc-editor.org/rfc/rfc9559.html#section-5.1) 可标记为[长度未知](https://www.rfc-editor.org/rfc/rfc8794.html#section-6.2)，这类录制仅凭文件头无法判定尾块是否丢失，调用方应在录制结束并收齐尾块后上传。模型加载失败会阻止启动。服务只监听本机回环地址。

## 替换 LoRA 权重

停止服务，指定新检查点并重新启动。通过 `/health` 的 `model.version` 核对检查点 SHA-256 前 12 位。

```bash
MODEL_CHECKPOINT=/absolute/path/to/best.pth bash inference/run.sh serve
```

默认权重来自第 1 轮对照组，472 条 dev 样本的字符 BLEU-4 为 24.21。兼容的检查点需使用相同的基础模型、姿态模块和 mT5 LoRA 结构，保存 CTC 分类头及词表，关闭 `gloss_prompt`。采样上限与池化步长从检查点配置读取，当前分别为 256 帧和 8 帧。生成使用 BF16、4 束搜索和最多 50 个新 token。

## 验证

```bash
bash inference/run.sh lint
bash inference/run.sh test -q
RUN_GPU_TESTS=1 bash inference/run.sh test -q
```

常规检查覆盖文件解码、采样、归一化、错误响应、并发、临时文件清理及权重缺失。GPU 检查额外使用默认检查点、同目录的 `dev-001-predictions.json` 和训练项目下 `data/full` 的清单与姿态缓存，比较最短和最长各 6 条 dev 样本的中文及手势词。参考中文和人工手势词均不作为模型输入。

### 2026-12-12 本机实测

WSL2，RTX 4060 Laptop 8 GiB。服务启动阶段加载耗时 16.04 秒。下表为单次请求记录，单位为毫秒。

| 输入             | 采样帧 / 总帧 |   解码 | 姿态提取 |    翻译 |    总计 |
| ---------------- | ------------: | -----: | -------: | ------: | ------: |
| WebM 首次        |     200 / 200 |  59.52 |  6903.37 | 1695.51 | 8658.41 |
| 同一 WebM 预热后 |     200 / 200 |  57.38 |  5344.07 |  372.26 | 5773.75 |
| MP4 预热后       |     256 / 443 | 612.32 |  6850.26 |  357.64 | 7820.25 |

`nvidia-smi` 整卡已用显存从启动前的 3594 MiB 增至模型就绪时的 5163 MiB，三次请求期间采样最高 5499 MiB。数值包含其他程序的显存。并发上传 WebM 和 MP4 时，两次请求均成功，期间一次健康检查耗时 3.5 毫秒。
