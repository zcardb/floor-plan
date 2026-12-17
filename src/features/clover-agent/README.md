# clover-agent

克洛弗 Agent（Cloudflare Worker + 自定义 Agent + 沙箱）接入室内设计工作台。当前是**第一阶段**：界面、评论与状态机已就位，Worker 与 Enter Cloud 换票函数尚未部署。

## 已有内容（第一阶段）

- `components/clover-chat-column.tsx`：左侧对话栏（连接状态、空状态说明、待发送评论列表、发送按钮）与画布底部的评论输入框。
- `hooks/use-clover-agent.ts`：连接状态机（`connectionMachine`）与评论归约（`commentsReducer`）的 React 绑定；登录后向 Enter Cloud 请求换票（`api/session.ts`，函数名 `clover-agent-session`），未部署时如实停在「服务未接入」。
- `model/comments.ts`：评论生命周期、目标对象名称 / 存在性 / 图钉位置、图片限额、发送规则（`sendIntent`）。
- `model/connection.ts`：连接状态与中文标签。
- `model/protocol.ts`：浏览器 ↔ Worker 的 WebSocket 消息类型与边界校验（不依赖第三方库）。
- 共享 `lib/state-machine`：显式状态机与重连退避。

## 交互约定

- 工具栏竖条的「评论」进入评论模式：点画布上的部件只作为评论目标，不拖动、不改方案；确认后评论进入左侧输入框并画出图钉，取消不留痕迹。
- 选中对象后浮动工具条的「评论」直接以当前对象为评论目标。
- 游客可见对话栏，点击发送触发登录；登录后待发送评论通过内存缓存保留（刷新页面清空）。已登录但 Worker 未连接时发送禁用并说明原因。
- 已解决 / 已撤回的评论不画图钉；目标被删除的评论标为「对象已不存在」且不画图钉，文字仍保留。

## 尚未完成（后续阶段）

- Cloudflare Worker（Agent、Durable Object、Sandbox）、WebSocket 传输与断线补发、Enter Cloud 换票函数与鉴权。
- 工具调用卡片、网页搜索来源、方案修改指令的校验与应用、撤销、破坏性操作确认。
- 材料上传（图片 / 视频 / 语音 / 图纸）与户型草案、全部旧 AI 入口迁入。
