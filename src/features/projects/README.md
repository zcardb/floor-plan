# projects · 项目与会话

## 职责

登录会话与项目的保存：云端项目（自动保存、乐观并发版本号）、游客本机草稿、内置模板；项目管理页（`/projects`，卡片、搜索、分类、新建 / 重命名 / 复制 / 删除）；编辑器顶栏的项目菜单（切换项目、新建项目）；新建项目的各种方式（模板、空白、导入 DXF / JSON、AI 生成）。

## 公开入口

- `useProjects()`：会话与项目状态（工作室页面持有唯一实例），类型 `ProjectSummary`、`SaveStatus`
- `projectPage(request, filters)`：云端项目分页列表（`interior_project_page`）
- `ProjectMenu` 与类型 `ProjectNavigation`：编辑器项目菜单。对话栏传入 `triggerTitle` 和 `history` 时，Logo 旁显示当前会话名，项目操作下方改为会话历史；不传历史时保留原项目菜单。
- `ProjectManager`：项目管理页（lazy）
- 类型 `NewProjectInput`：新建项目的输入（AI 新建项目也产出它）

## 目录

`api/`（`project-pages.ts` 列表接口、`guest-store.ts` 游客草稿）、`hooks/`（`use-projects.ts`、`use-project-creation.tsx`、`use-project-import.ts`）、`components/`（项目管理页、项目卡片与菜单、新建项目弹窗）、`model/`（筛选、模板状态、卡片操作）。

## 规则

- 会话客户端只在 `use-projects.ts` 里用（`@/lib/backend/supabase`，启动即订阅登录态）；其余读写走 `@/lib/backend`。
- 列表遵守统一分页（`docs/architecture.md` §5）。
- 新建项目时 AI 新建、DXF 导入分别经 `ai-design`、`dxf-import` 的公开入口接入。
- 「保存 → 立即保存」与自动保存共用 `save()`；网络失败保留当前稿并提供「重试保存」。有在途请求时复用它，收到回执后若又有新编辑，必须保存最新状态才允许切走。游客登录并保存时，以打开登录框前选中的本机方案为准。
- 乐观锁更新未命中时保留当前稿、停止自动重试旧版本。「另存为新项目」只将当前稿用新 ID 插入，绝不更新发生冲突的来源项目。若插入过程中继续编辑，留在原稿并提示副本已创建。除明确另存外，任何新建、切换、导入均须先保存当前稿，失败时不切换。
- 「保存 → JSON 方案备份」导出设计快照。登录后经项目管理页或左上角菜单「新建项目 → 导入图纸或恢复备份…」选择 JSON；校验通过后新建「恢复副本」，不继承原文件的项目 ID、权限或版本号。备份不是账号、历史会话或者素材文件的完整归档。
