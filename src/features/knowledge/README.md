# knowledge · 知识库

## 入口和范围

- 登录后管理端「知识库」对应 `/knowledge`，直接访问和浏览器后退都走应用路由。未登录访问该页返回首页。
- `index.ts` 公开 `KnowledgeManager`（按需加载）、`retrieveKnowledge` 与 `KnowledgeHit`、`CatalogContext` 类型。其他 Feature 不直接引用内部文件。
- 个人条目属于当前账号；仅启用的条目参与检索。家具、材料单价和装修风格来自现有账号库与内置目录，编辑入口回到对应管理页，不另建副本。

## 流程

1. `components/knowledge-manager.tsx` 复用 CMS 页头、搜索、分类筛选、读取失败和分页控件。列表每页 20 条，分类数量独立于当前搜索；启停和删除均携带旧修订号。
2. `components/knowledge-editor.tsx` 处理创建、查看、编辑和导入确认。文件只在浏览器中按 UTF-8 读取，限 `.md` / `.txt`，确认后才写入条目。正文可含 Markdown，按需预览不执行 HTML、不加载外部图片。关闭脏表单或切换页面需要确认。保存失败不清空内容。
3. 每个账号最多 200 条；标题不超过 80 字、正文 20,000 字；标签去重，最多 10 个，每个最多 24 字。客户端提示用于提前反馈，后端校验与权限控制仍是最终判定。
4. `components/knowledge-search.tsx` 只在打开检索测试时加载账号库。使用 `catalogOnly: true`、账号价格和目录，不传入真实项目，不调用生成模型。结果按来源展示片段；账号价格或素材加载出错时显示独立提示。

## 数据边界

- `api/knowledge.ts` 通过 `@/lib/backend` 调用个人知识分页、保存、删除与搜索接口。
- `model/catalog.ts` 从调用方提供的方案和账号数据组织检索材料；管理端不使用项目实例或预算。工作台的项目上下文由其调用方提供。
- `api/retrieve.ts` 提供统一检索入口。检索内容只作为参考资料，不等于自动修改账号价格或编辑器内的方案。
- UI 与导入相关测试在 `__tests__/knowledge-manager.test.tsx`，目录检索测试在 `__tests__/catalog.test.ts`。
