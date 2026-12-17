# ai-design · AI 设计

## 职责

AI 辅助设计：按房间生成布局（`AiRoomDialog`）、AI 对话侧栏（`AiChatPanel`）、AI 新建项目（`AiCreateProjectDialog`）、家具的 AI 调整（`FurnitureAiDialog`：2D 生成俯视图、3D 用基本体建简易 3D 模型；`useFurnitureImage`）、小助手（常用设计偏好 Prompt）管理页；以及生成用的家具目录、上下文、范例户型、结果落库校正。

## 公开入口

- Hook：`useRoomAi`（类型 `AiEntryTone`）、`useAiCatalog`、`useFurnitureImage`
- lazy 组件：`AiRoomDialog`、`AiChatPanel`、`AiCreateProjectDialog`、`FurnitureAiDialog`（`view` 为 `top` / `perspective`，类型 `FurnitureAiResult`、`FurnitureView`）、`AssistantManager`
- 轻量函数：`defaultAdjustImage(item, view)`（AI 调整默认带的参考图，家具详情据此决定是否截取 3D 画面）

## 目录

`api/`（`ai-client.ts` 调用 Edge Function `interior-ai-design`、`assistants.ts` 小助手读写与分页）、`hooks/`、`components/`、`model/`（目录、上下文、范例、模型白名单 `models.ts`、结果校正 `apply.ts`）、`types.ts`。

## 规则

- `model/models.ts` 的模型白名单与 Edge Function `interior-ai-design` 保持一致；3D 建模走 Edge Function `interior-furniture-model`（`generateFurnitureModel`），返回的部件再经 `lib/floor-plan/furniture-3d.ts` 的 `sanitizeModel3d` 校验；布局规则与 `lib/floor-plan/layout-rules.ts` 同一套定义。
- 所有 AI 界面都按需加载，不进首屏包。
- 小助手列表遵守统一分页（`interior_assistant_page`）。
- 小助手管理页可从预设创建，或导入本地 / 粘贴的 SKILL.md（UTF-8，最多 64 KB）。只解析 YAML 的名称和描述与 Markdown 正文，不执行脚本、下载资源或导入任何工具授权。保存前须确认已审阅；超出名称或提示词上限时保留原文，需手动缩短。
- 设计对话经公开入口读取 `assistantPage` 和 `ASSISTANT_PRESETS`，只采用名称和提示词。旧版 AI 布局和户型创建仍使用小助手绑定的模型。
