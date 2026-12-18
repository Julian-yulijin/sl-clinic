# 手语问诊 Demo

React + TypeScript 双端页面，FastAPI + MySQL 会话与任务，独立 Worker。默认 mock 生成固定模拟结果，live 在停止录制后提交整段视频。

[独立手语翻译服务](inference/README.md) 在 Linux 或 WSL2 中使用 GPU 将整段 MP4 或 WebM 翻译为中文，接口文档位于 http://127.0.0.1:8010/docs。它与问诊服务分别启动，接入步骤见下方整段翻译联调和[演示彩排](docs/clinic-rehearsal.md)。

## 本地启动

需要 Node.js 24、pnpm 12.6.0、Python 3.12、uv 和已启动的 Docker Desktop。基础闭环不需要模型、GPU、FFmpeg 或 LLM 密钥。

在仓库根目录执行（PowerShell；macOS/Linux 将 Copy-Item 换为 cp）：

```powershell
Copy-Item .env.example .env
pnpm install --frozen-lockfile
uv sync --project backend --frozen
pnpm db:up
pnpm db:migrate
```

分别在三个终端启动：

```powershell
pnpm dev:api
pnpm dev:worker
pnpm dev:web
```

打开 http://localhost:5173/clinician，创建会话。桌面联调用「打开患者页」在另一个标签页加入；点击开始录制，约每 3 秒生成一个 Mock 任务。医生在录制结束前即可收到结果，结束后尾段继续处理。API 文档：http://localhost:8000/api/docs。

默认开发数据库位于 127.0.0.1:23306，独立测试数据库位于 127.0.0.1:23307。使用已有 MySQL 8.4 时，在 .env 修改 DATABASE_URL 和 TEST_DATABASE_URL，预先创建对应数据库；测试库名必须以 _test 结束。修改示例密码时，已有 Docker 数据卷中的密码不会自动更新。

pnpm db:down 停止本项目容器并保留开发数据卷。原始录制位于 var/recordings，每条录制流对应一个完整文件；文件路径只保存在后端。Mock 片段没有可解码的视频文件。录样与模型不进入 Git。

## 前端工具链

| 用途         | 工具 / 命令                                              |
| ------------ | -------------------------------------------------------- |
| 开发与构建   | Vite 8、React 插件的 Oxc 转换，pnpm dev:web / pnpm build |
| 检查         | Oxlint + tsrs 类型分析，pnpm lint                        |
| 格式化       | Oxfmt，pnpm format / pnpm format:check                   |
| 完整类型检查 | tsrs --noEmit --fast，pnpm typecheck                     |
| 单元测试     | Vitest，pnpm test:web                                    |
| 双端 E2E     | Playwright，pnpm test:e2e                                |

工具版本通过 package.json、pnpm-lock.yaml 固定。当前 tsrs 为 7.1.0-beta.tsrs7；升级时在独立 PR 复验类型检查和 lint，不替换为 tsc。后端使用 Ruff 和 Pytest，依赖由 backend/uv.lock 固定。

## 检查与契约生成

```powershell
pnpm check
pnpm exec playwright install chromium
pnpm test:e2e
```

pnpm check 包含 Oxfmt、Oxlint、tsrs、Vitest、构建、Ruff、Pytest 和契约漂移检查。Pytest 使用真实 MySQL 并清理独立测试库，不能指向开发库。E2E 自动迁移测试库，在 8001/5174 启动独立 API、Worker 和前端；结束后关闭这些进程，保留测试结果供排查。首次在 Linux CI 安装浏览器使用 playwright install --with-deps chromium。

修改后端消息模型后运行 pnpm contracts:generate，连同 contracts/openapi.json、生成的前端类型、调用方和测试一起提交。pnpm contracts:check 会重新生成并比较文件，漂移时失败并保留生成结果。

E2E 截图位于 artifacts/，失败追踪位于 test-results/，HTML 报告位于 playwright-report/，均不进入 Git。浏览器模拟摄像头测试不等于实体手机验证。

## 真机连接

### Android USB

开发服务照常运行，手机打开 USB 调试并连接开发机：

```powershell
adb reverse tcp:5173 tcp:5173
```

手机访问 http://localhost:5173/patient；如需扫码，医生页面也从 http://localhost:5173 生成链接。平板要使用该 localhost 地址，也必须单独配置 USB 转发。每台设备的 localhost 指向设备自身。

### 局域网 HTTPS

1. 手机、平板和开发机连接同一局域网，确定开发机 IP。
2. 安装 mkcert，运行 mkcert -install；在本地 certs/ 目录生成包含 localhost、127.0.0.1 和开发机局域网 IP 的证书。
3. 在手机和平板安装并信任 mkcert 的根证书。iOS 还需在「证书信任设置」中启用完全信任。
4. 在 .env 设置 DEV_HTTPS_CERT=./certs/local.pem 和 DEV_HTTPS_KEY=./certs/local-key.pem；使用 pnpm --dir web dev --host 0.0.0.0 启动。
5. 医生平板访问 https://开发机IP:5173/clinician，扫码链接会沿用该站点源。前端自动使用 WSS，并由 Vite 转发到本地 API。

证书文件不要提交。直接打开局域网明文 HTTP 不能调用手机摄像头。

## 队员入口

- [协作与交接](docs/collaboration.md)：负责人、分支、PR、契约变更。
- [14 天总览与任务导航](docs/tasks.md)：阶段里程碑与四人独立任务入口（[A](docs/tasks/member-a-patient-capture.md) / [B](docs/tasks/member-b-clinician-web.md) / [C](docs/tasks/member-c-backend-llm-deploy.md) / [D](docs/tasks/member-d-video-recognition-data.md)）。
- [后端预定义接口与前端 Mock 指南](docs/api-contract-and-mock.md)：完整 REST/WS JSON 契约、状态机、错误码与前端 Mock 数据样例。
- [接口与算法边界](contracts/README.md)：契约生成命令、鉴权摘要与 C/D 接入约定。
- [验证记录](docs/verification.md)：自动化结果与待完成的真机检查。
- [原始计划书](docs/source-plan.md)：保留原报告（`手语医疗问诊Demo-技术栈与分工报告.md` 全文副本）；前端选型以本 README 和锁文件为准。

本轮没有实现 FFmpeg 真切片、RTMPose/GRU、真实 LLM 校订、CSL-Clinic 回放或云端部署。后续接入必须继续区分 source=live/mock/replay。

## 整段翻译联调

默认使用 mock。启用 live 前按 [推理说明](inference/README.md) 在 GPU 服务器启动服务，使用 SSH 将本地 127.0.0.1:8010 转发至服务器的 127.0.0.1:8010。先通过本机 GET /health 核对模型版本，再用获准使用的测试视频验证 POST /v1/translate。仅使用授权录样，原始文件会保存在本地 var/recordings。

在根目录 .env 设置 PIPELINE_MODE=live，重启 API 和唯一的 Worker。INFERENCE_BASE_URL 默认是 http://127.0.0.1:8010，仅接受回环地址。INFERENCE_TIMEOUT_SECONDS 默认 60 秒，限制各阶段网络等待。前端使用 /clinician。问诊 /api/health 显示配置模式，医护端通过 /api/inference/health 单独检测推理服务，显示就绪也需做整段验证。

每次录制一句。停止并收齐尾块后，Worker 用 multipart 字段 file 上传完整 WebM 或 MP4。核对医护端收到的模型原文，继续补充第二句，确认两条任务分别可复核。中断不提交，推理失败显示错误，不回退为模拟译文。切回 mock 前等任务处理完毕并同时重启两个进程。测试使用独立数据库，运行 E2E 前先停同一 MySQL 实例的开发 Worker。

在 PowerShell 中运行 `$env:E2E_WHOLE_VIDEO='1'` 后执行 `pnpm test:e2e`，使用独立测试库、浏览器模拟摄像头和本机 18010 测试端点验证整段上传、复核和异常。测试译文是固定标记，不代表模型输出。完成后执行 `Remove-Item Env:E2E_WHOLE_VIDEO` 恢复默认 Mock 套件。可选 `$env:E2E_EDGE='1'` 使用已安装的 Edge。
