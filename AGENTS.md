# 手语问诊 Demo 开发约定

本仓库交付患者手机采集、医生平板复核和独立 Worker。默认 mock 保留 source=mock。live 在录制结束后通过本机 SSH 隧道上传整段视频，仅展示模型原文，尚未接入校订。

## 项目结构

```text
a313-0/
|-- web/
|   |-- src/
|   |   |-- app/          # B：路由、青绿主题及 ClinicArt.tsx 双端插图与图标
|   |   |-- shared/       # B：公共通信、生成类型、快照合并、Mock 数据集
|   |   `-- features/
|   |       |-- patient/  # A：配对、摄像头、录制生命周期
|   |       `-- clinician/ # B：译文、二维码、医护复核，ReviewTools.tsx 处理场景与重试，replay.ts 校验只读演示脚本并定位视频片段
|   |-- tests/            # A/B：Vitest
|   `-- e2e/              # A/B/C：Playwright，whole-video.spec.ts 使用测试端点验证整段录制
|-- backend/
|   |-- src/signclinic/
|   |   |-- api/          # C：REST、WS、契约导出
|   |   |-- db/           # C：持久化、迁移
|   |   |-- worker/       # C：领取与推进任务
|   |   |-- correction/   # C：校订接口
|   |   `-- recognition/  # D：Mock 切片与整段识别，remote.py 调用独立推理服务
|   |-- migrations/       # C：Alembic 版本迁移，0002 新增核对场景和推理元数据
|   `-- tests/            # C/D：真实 MySQL 测试，test_translation.py 验证整段上传与失败处理
|-- inference/            # 独立的 Uni-Sign 整句翻译服务
|   |-- app.py            # FastAPI 生命周期、健康检查与视频上传
|   |-- schemas.py        # 独立推理响应
|   |-- video.py          # MP4/WebM 解码、抽帧、姿态提取
|   |-- engine.py         # 自动选择整模或 LoRA，后者提供 CTC 手势词解码
|   |-- stage3.py         # 官方姿态版整模的关键点归一化和严格加载
|   |-- requirements-stage3.txt # Linux 独立整模环境
|   |-- requirements.txt  # WSL 训练环境以外的增量依赖
|   |-- Dockerfile        # Stage 3 开发镜像，构建上下文限定 inference/
|   |-- deploy/           # dev.py 本地构建推送 ACR，remote.py 通过 SSH 管理 Rootless 开发容器
|   |-- run.sh            # 安装、启动与验证入口
|   |-- tests/            # 接口、视频与 GPU 一致性测试
|   `-- README.md         # 运行条件、接口、换权重与实测记录
|-- contracts/            # C：生成契约，B 消费类型
|-- scripts/              # B/C：跨平台检查入口
|-- docs/                 # 计划书、协作、预定义接口与 Mock 指南、任务总览与 docs/tasks/ 四人任务书、验证记录和 clinic-rehearsal.md 彩排步骤
|-- .agents/              # 项目级 Agent Skill（pr-rules 协作规范、hallmark 设计 Skill）
|-- .github/              # C：CI、Issue 与 PR 模板
|-- .gitattributes        # 统一源码行尾，保持跨平台检查一致
|-- .hallmark/            # B：已选设计的来源与检查记录
|-- artifacts/            # 本地截图与测试证据，忽略提交
|-- var/                  # 本地录制与 E2E 数据，忽略提交
|-- compose.yaml          # C：本地开发和独立测试数据库
`-- README.md             # 从零启动入口
```

## 修改边界

- 改患者采集读取 A 的交接约定；改公共通信层由 B 负责，A 复用，不复制请求实现。
- 改 REST/WS、数据库或任务状态前，读取 contracts/README.md 和 docs/collaboration.md。后端 Pydantic 定义是消息类型来源，运行 pnpm contracts:generate 更新快照和 TypeScript。
- D 的算法通过 recognition 接口交付结果。数据库与任务状态由 C 的 Store 和 Worker 维护。
- inference/ 只处理整段视频，Linux 或 WSL 单进程串行使用 GPU。独立 OpenAPI 由服务提供，不覆盖问诊契约。运行时不读取训练集，模型和临时上传文件不入库。
- UI 使用已选 Hallmark Dose 青绿会诊，思源黑体优先，普通 CSS。保留必要标签、焦点和 Mock 来源。
- 前端检查使用 Oxlint，格式化使用 Oxfmt，完整类型检查使用 tsrs，单测 Vitest，E2E Playwright。不要另行引入 ESLint、Prettier 或 tsc 检查入口。
- 大模型配置仅使用 LLM_API_KEY、LLM_BASE_URL；本轮 Mock 不调用外部模型。

## 验证与提交

- pnpm check：格式、Oxlint、tsrs、Vitest、构建、Ruff、Pytest 与契约检查。
- pnpm test:e2e 通过真实 API、独立 Worker 和 MySQL 验证双浏览器闭环。Playwright 直接启动 Vite，使 Web 服务在 Linux 上随测试退出。
- pnpm dev:worker 通过 Python 模块启动，避免 Windows 锁住项目自身的可执行启动器。
- 独立推理在 WSL 从仓库根目录运行 bash inference/run.sh install 和 bash inference/run.sh serve。单独执行 bash inference/run.sh lint、bash inference/run.sh test；RUN_GPU_TESTS=1 bash inference/run.sh test 额外核对默认权重的 12 条预测。详见 inference/README.md。
- 用户指定内置浏览器验证时，通过该浏览器操作真实页面；Playwright 测试文件继续用于团队与 CI，分别记录验证范围。
- 测试数据库独立于开发库，TEST_DATABASE_URL 的库名必须以 _test 结束。
- 新增/移动文件、改变职责、命令或交付路径时，同一修改同步本文件的结构与约定。
- 完成一轮闭环并通过检查后提交 Conventional Commit。提交前检查 git status --short、git diff 和 git diff --cached，只暂存本轮源文件。
- 不提交 .env、录样、权重、数据库、证书、依赖或构建产物。没有实际跑过的检查不能记作通过。
