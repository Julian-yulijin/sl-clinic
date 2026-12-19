# 接口与模块交接

C 维护 backend/src/signclinic/api/schemas.py；pnpm contracts:generate 将 REST OpenAPI 与 WS 消息联合类型导出到 openapi.json，再生成 web/src/shared/api/schema.gen.ts。生成文件不手改。B 维护公共 REST/WS 客户端，A 直接复用。

完整的预定义 REST/WS 请求响应 JSON 示例、错误码表、状态机与前端离线 Mock 数据样例见 [docs/api-contract-and-mock.md](../docs/api-contract-and-mock.md)。

## 配对与身份

POST /api/sessions 返回 sessionId、pairToken 和 clinicianToken。配对令牌 15 分钟内有效，成功加入后只能消费一次。患者页链接使用 /patient#pair=令牌；POST /api/sessions/join 用 pairToken 换取 patientToken。加入成功后清理 fragment，并按角色保存到当前标签页 sessionStorage。

数据库只保存凭据的 SHA-256 摘要。GET /api/sessions/{sessionId} 和 POST /api/clips/{clipId}/review 使用医护 Bearer 凭据；患者不能读取医护快照或提交复核，其他会话的凭据不能越权。

## WebSocket

路径 /api/sessions/{sessionId}/live。先发送鉴权 JSON，10 秒未鉴权断开；消息结构以生成契约为准：

```json
{"type":"auth","token":"当前角色凭据"}
{"type":"recording.start","mimeType":"video/webm;codecs=vp8"}
{"type":"recording.stop","streamId":"开始响应中的 streamId"}
```

1. 收到 auth.ok 后，患者发送 recording.start。
2. 收到 recording.started 和 streamId 后才启动 MediaRecorder。
3. 按顺序发送二进制 Blob。每个块属于同一条流，不能当作独立视频解码；单条消息上限 8 MiB。
4. 结束时等待浏览器最后一次 dataavailable，再发送 recording.stop。
5. 收到 recording.stopped 表示完整录制和对应任务已经落地，翻译可能尚未完成，随后服务端关闭该连接。

一个患者连接只负责一条流；每个会话只允许一条活跃录制流。前端 bufferedAmount 超过 4 MiB 时中断录制并释放摄像头；重新录制使用新的连接和 streamId。断线时旧流标记 interrupted，已入队任务继续处理。

医护连接仅订阅结果：session.snapshot 提供配对、录制流和片段快照；clip.updated 提供单个片段的状态、结果或复核变更。按 clipId 和递增 version 合并，按 streamOrder、sequence 排序。不要用到达顺序排序，也不要用旧快照覆盖较新的版本。

## 任务与复核

GET /api/health 的 pipeline 返回 mock 或 live，表示 API 配置，不保证模型在线。live 在关闭完整视频文件后以单个事务完成录制并创建唯一任务，中断或空录制不入队。live 走 queued → recognizing → completed，rawText 保存原始译文，correctedText 留空。mock 走 queued → recognizing → correcting → completed。识别故障变为 failed。校订失败时保留 rawText 作为 correctedText，添加 correction_failed 核对项。复核状态独立为 pending / confirmed / repeat_requested，仅 completed 片段可以提交复核。

Worker 使用 MySQL 事务和 FOR UPDATE SKIP LOCKED 领取任务；部署约定为一个 API 进程和一个 Worker。Worker 持有数据库命名锁，只领取 source 与进程模式一致的任务。重启时仅将本模式中断的 recognizing/correcting 任务标为 failed，其他模式的任务保留到下次切回。API 使用短连接事务读取变化，数据库 Session 不跨线程共享。

## D 的接入接口

recognition/interfaces.py 定义 StreamSegmenter 和 Recognizer：

- 每条录制流创建独立切片器。feed 接收有序字节和流内时间，输出零个或多个已完成片段；finish 封口尾段；abort 释放进程和流资源。
- 真切片只在文件已封口、能独立解码后输出 Segment，video_path 必须指向文件，source=live。C 负责将这些片段写入任务表。
- Recognizer 接收 RecognitionInput 并返回 RecognitionResult，含类别 ID、raw_text、confidence 和 review_flags。低置信/词表外结果明确拒识，不能映射成默认医疗短句。
- MockSegmenter 仅模拟任务时间窗；MockRecognizer 按序号返回固定用例，confidence=None。它们不解析或识别视频。
- C 的 correction 接口只接收文本识别结果。真实 LLM 接入时优先读取 LLM_API_KEY、LLM_BASE_URL，使用 Anthropic Messages API，并验证否定、时间、数字和药名等事实。

接入 PR 附真实录制流样例位置、MIME、设备与浏览器版本、输入输出示例、纯 CPU 环境和测量结果；样例文件不进入代码仓库。重型模型依赖在 D 的接入任务中单独增加，不影响基础 Mock 安装。
