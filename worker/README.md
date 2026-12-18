# Clover Agent

Worker 和一个 SQLite Durable Object 类。每个用户 / 云端项目 / 会话独立寻址。不需要容器。
从完整仓库运行：Worker 与浏览器共用 `src/features/clover-agent/model/{protocol,design-edits}.ts`。

## 发布

1. 在 `worker/` 中执行 `npm ci`、`npm run check`、`npm run dry-run`。确认 Wrangler 的目标账号；多账号用 `CLOUDFLARE_ACCOUNT_ID` 明确选择。以 `npm run deploy` 发布。
2. 将 `openssl rand -hex 32` 生成的同一份随机值分别存入 Worker 和 Enter Cloud 的 `CLOVER_TICKET_SECRET`。Worker 使用控制台 Secret 或交互式 `npx wrangler secret put CLOVER_TICKET_SECRET`。不要把值放入命令参数、项目文件或对话。
3. Enter Cloud 配置 `CLOVER_WORKER_URL` 为部署返回的 HTTPS 根地址。新环境执行 `supabase/migrations/migration_20261217_132749_65a9fd02-7af9-4e5b-a73b-0041b9889b5d` 一次，并部署 `supabase/functions/clover-agent-session/index.ts`。已有环境不重复执行建表。
4. 默认通过同一后端函数的 `/model` 路径请求模型。在 Worker 的 `CLOVER_GATEWAY_KEY` Secret 中配置同一项目公开的 anon key（不是 service role）。公开 key 只用于通过网关；模型请求必须有 Worker 对时间、会话和请求体的签名。模型令牌仍只在 Enter 后端读取。另有专用模型凭据时，配置 Worker 的 `ENTER_AI_TOKEN` 可改走直连。两个模式不需要同时配置。
5. `/health` 返回的 `configured` 只检查 Worker 绑定。上线还要以项目所有者在编辑器里测试换票、跨会话隔离、流式回复、图片、修改、确认、撤销及重连。不要用真实客户设计做冒烟。

## 运行边界

- 票据有效期 60 秒，按签名、用户、项目、会话和一次性 ID 验证。WebSocket 升级用子协议传票据，不写 URL。连接 15 分钟后需重新换票。
- 同一会话一次只运行一轮，每分钟最多 10 轮。以客户端 UUID 去重；按 seq 重放，重启中断的回复显式标记失败，不自动重复调用模型。
- 支持 Steer 的连接发布 `ready.steer=true`。在 `user_message` 携带 `steer.turnId`，有提案时同时指定 `actionId` 与可选校验反馈。Worker 先校验目标、锁、限额与合并容量，然后发 `turn_cancelled(steered)` 或 `action_result(approved=false)`，最后接纳新轮。中断不能撤销已产生的用量；衔接是新推理请求，不是对上游既有 token 流追加输入。
- 回环联调：`CLOVER_TEST_WRANGLER=1 pnpm exec vitest run worker/__tests__/steer.integration.test.mjs`。使用本地 Wrangler、独立存储与签名模型桩，覆盖双窗口、迟到回复、重放、进程重启和图片上限，不使用线上凭据。
- 首页户型生成使用带 draft.catalog 的 user_message，生产必须配置 CLOVER_GATEWAY_KEY，走同一个签名模型中继。结构化 JSON 不作为聊天正文，按 draft_ready 和原始目录映射回放。模型产生的候选、用户主动提交的参考图压缩件与文字同属会话数据，不上传原始 PDF。多层需求一次只出一个楼层。
- 每个会话最多保留最近 200 轮及压缩附图，按 10 轮一页向上加载；最后一次提交后 30 天由 alarm 清空。模型只收到最近 6 轮文字摘要和当前内容，户型快照不另存。删除项目会级联删除 Enter 会话索引，不代表已即时清空远端对象。
- Worker 不写入项目。支持房间改名与地材、家具改名、改色、尺寸、旋转、移动、按目录新增及单件删除。禁止拆墙、改门窗和移动锁定对象。浏览器预览校验后点击应用，先用 `claim_action` 获取当前提案的独占确认权，再按最新设计复验并提交，由 `confirm_action` 同步结果。
- 在仓库根执行 `pnpm test`。已安装 PostgreSQL 命令工具时用 `CLOVER_TEST_POSTGRES=1 pnpm test` 额外验证实际 RLS。Node 22.19+ 执行 `node scripts/clover-fixture.mjs` 使用本地 Wrangler、实际换票函数与模拟 Auth、RPC、模型。只绑定回环地址，退出时删除临时状态，不会切换正常开发页面的数据源。
