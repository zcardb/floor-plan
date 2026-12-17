# 国际家装与空间设计产品：从户型输入到方案交付

调研日期：2026-12-17。面向筑间的产品、设计和工程团队。依据厂商的公开帮助中心、发布说明、产品页和官方课程章节；未登录这些产品的付费账号实操，没有实测生成质量、速度或准确率，也没有把演示样例视为普遍保证。文中的“可编辑”特指能继续选中、移动或修改设计对象，而不是能继续给一张图片写提示词。

## 结论

最值得验证的体验是：用户圈定两个对象，提出一批要求，能看到每处改动、预算差额，能回到现场继续手改，也能把修改前的方案找回来。对这条路径，最接近的参照不是一家产品：

| 要做的决策 | 优先参考 | 不应混淆的边界 |
| --- | --- | --- |
| 怎样告诉 AI 改哪里，并检查改了哪里 | [Rayon AI Agent 课程](https://academy.rayon.design/video/how-to-use-rayon-s-ai-agent) | 区域标记不是精确对象 ID；回到位置不等于验证结果 |
| 怎样自然地从对话切回手动编辑 | [Planner 5D Copilot](https://support.planner5d.com/en/articles/17139826-how-to-use-copilot-for-projects)、[Homestyler Spark](https://resources.homestyler.com/2026/07/22/meet-spark-homestylers-ai-interior-design-agent-for-editable-3d-design/) | 继续一个会话、复制一个会话和恢复一版设计是三个不同动作 |
| 哪个输出会写入项目、哪个只供参考 | [Coohom AI 工具对照表](https://www.coohom.com/case/ai-room-design-tools)、[RoomSketcher AI Render](https://help.roomsketcher.com/hc/en-us/articles/38255945410973-How-Can-I-Make-Changes-to-an-AI-Render) | 视觉图不能自动变成尺寸、采购量或报价依据 |
| 如何让一次修改有证据、可撤销 | [Autodesk Assistant in Revit 更新记录](https://help.autodesk.com/cloudhelp/2027/ENU/Revit-Assistant/files/GUID-61896EB5-7949-4BC5-A340-33769C54F006.html)、[Planner 5D 项目版本](https://support.planner5d.com/en/articles/9945382-how-to-use-project-history-on-web-and-android) | 撤销最近一步、恢复历史快照、找回被并发覆盖的稿件并不等价 |
| 怎样把选品和几何变成可交付的预算 | [Houzz Pro 从户型出估算单](https://pro.houzz.com/pro-help/r/how-to-create-an-estimate-using-your-3d-floor-plan)、[Coohom 定制家具报价](https://www.coohom.com/helpcenter/real-time-quotation?hl=en) | 估算、规则计价、客户确认和订单分别对应不同责任 |

## 1. 项目、开局与恢复

- **给手头不同资料的人不同入口。** [Planner 5D](https://planner5d.com/use/ai-interior-design)把描述、房间扫描、已有平面图、尺寸向导分开；[RoomSketcher AI Convert](https://help.roomsketcher.com/hc/en-us/articles/31885247016605-Can-AI-Create-My-Floor-Plan-Use-RoomSketcher-s-AI-Convert-Feature)要求先标定一段已知长度，再识别墙、门窗和楼梯。提交前可看原图、叠图或转换后的 2D 图，取消无需为保存付费。手绘草图另走描图流程。可借鉴的是**先问缺少的尺寸信息，再做可核对的转换**。
- **管理项目与管理素材不混用。** [Homestyler 团队版更新](https://www.homestyler.com/forum/view/2042550135343247361)展示了项目文件夹、个人模型和团队模型；个人模型同步到团队后形成独立版本，后续修改个人资产不会自动波及团队副本。对应到筑间，复制项目或从备份恢复时要明确哪些是快照，哪些仍引用账号库。
- **先预览，再恢复。** [Planner 5D 项目历史](https://support.planner5d.com/en/articles/9945382-how-to-use-project-history-on-web-and-android)的 Web 版面向 PRO 项目所有者，手动版本和自动版本共同列出，可在 2D/3D 只读预览、退出后保留原编辑；恢复后保留先前版本，但清空撤销/重做栈。其[跨设备同步说明](https://support.planner5d.com/en/articles/5876734-how-to-synchronize-projects-across-devices)另警告同时编辑可能互相覆盖，不能假设冲突后一定可还原。两份资料的适用条件不同，不能把版本入口宣传成并发保护。

## 2. 对话与对象级编辑

| 产品 | 官方披露的实际操作 | 限制与对筑间的启发 |
| --- | --- | --- |
| [Rayon AI Agent](https://academy.rayon.design/video/how-to-use-rayon-s-ai-agent) | 01:09、01:51：默认读取画布，按小物件、组合、整间房选择标记范围，多个标记进入同一输入框并计数。04:39：分区和统计表分层，数值与分区联动。08:47：正在处理的区域高亮。11:35：点击任务摘要定位到改动。 | 直接对标批量评论。官方课程展示区域，不足以证明每个标记都绑定永久对象。筑间可将对象 ID、创建时名称、执行后结果和定位操作保存在同一条目，删除对象时保留文字而不误指其他对象。 |
| [Planner 5D Copilot](https://support.planner5d.com/en/articles/17139826-how-to-use-copilot-for-projects) | 侧栏与编辑器并行，空态有建议动作，文件可供后续请求引用；可停止、新建、复制和继续同项目的历史会话。手动操作与 AI 共用项目。 | 帮助中心提醒失败前可能已应用部分改动，重试前应检查项目。对筑间，更好的重试应区分“尚未执行”和“已有部分生效”，不要重复摆放同一件家具。 |
| [Homestyler Spark](https://resources.homestyler.com/2026/07/22/meet-spark-homestylers-ai-interior-design-agent-for-editable-3d-design/) | 输入平面图或从样例开始，可继续对话调整布局、替换家具、切换风格，也能进入完整 3D 工具继续修改。 | 同页说明对外 API 与站内交互产品不同，对外接口不提供场景直接编辑。不能凭官网演示判断第三方接入就能复刻整套体验。 |
| [Coohom Agent](https://www.coohom.com/ai-agent-floor-planner) / [应用示例](https://www.coohom.com/case/ai-room-design-tools) | 通过外部 Agent 和连接工具操作可编辑设计。官方示例先增加阅读角，再改椅子材质、移动灯具；基于室内照片重建的房间标明是近似参考。 | 属于预览能力，依赖连接工具；不是浏览器原生聊天栏的直接证据。适合参考“提要求、检查实际设计、继续局部调整”，不宜要求普通用户自行安装开发工具。 |
| [Revit Assistant 发布说明](https://help.autodesk.com/cloudhelp/2027/ENU/Revit-Assistant/files/GUID-61896EB5-7949-4BC5-A340-33769C54F006.html) | 2026-11-23 记录上下文可包含文档、当前视图和选择；05-19 记录操作进入日志，AI 修改在撤销菜单中单独标识。10-15 记录曾修复“报告已调整透明度但实际未生效”。 | 应按编辑器实际写入后回读的结果生成成功摘要，而非让模型自行声称成功。[官方控制边界](https://help.autodesk.com/cloudhelp/ENU/Assistant-User-Guide/files/assistant-topics/AA_Trust_Privacy.html)说按请求或确认执行，通常可用原生撤销；未说明所有请求都逐项审批或整轮原子提交。 |

**建议的修改回执**：例如“餐桌右移 200 mm，已应用；窗边柜未改，原因是对象已删除”。两行分别可定位；只有第一行进入撤销记录。若用户在预览期间手动移动了餐桌，先标出冲突并重新计算，不用旧坐标覆盖。对于“整轮只撤销一次”的产品，分条结果与一次提交可同时成立，但应由编辑器明确给出提交边界。

## 3. 素材、选品与渲染

- [Coohom 模型库](https://www.coohom.com/helpcenter/model-materials-guide-for-using-the-model-library?hl=en)将探索、个人收藏/上传/最近使用、分类目录分开。可从房间分类进入，按风格等条件继续过滤，也能上传或粘贴图片找相似模型。对支持换材质的模型，从已选对象的浮动工具条进入。**先缩小可用范围，再选品**，比单一长目录更适合替换已有家具。
- [SketchUp Generate Object](https://help.sketchup.com/en/generating-object-text-prompt)先由提示生成图片，用户选定图后才生成模型，再展示模型预览与生成信息，最后回到建模窗口放置。与此不同，[AI Render](https://help.sketchup.com/en/sketchup-ai-render)可把生成图叠在模型上作参考。前者给出能放入方案的物件，后者是视图上的图像，不能混称“已替换家具”。
- [RoomSketcher 的对比界面](https://help.roomsketcher.com/hc/en-us/articles/36799195965341-Can-I-Create-Photorealistic-Images-With-RoomSketcher-Yes-with-AI-Render)提供原图/结果滑杆，底部缩略图可回看多版。[编辑说明](https://help.roomsketcher.com/hc/en-us/articles/38255945410973-How-Can-I-Make-Changes-to-an-AI-Render)明确重绘只新建图像，实际布局必须在项目中修改。筑间应区分“参考图”“待应用方案”“已更新项目”，参考图不触发工程量和报价变化。
- [Houzz Pro 设计师工作流](https://pro.houzz.com/pro-help/r/how-to-get-started-in-houzz-pro-designers)用 Clipper 收集真实商品信息和图片，可跨项目复用，按房间在选品板里组织，再引用到报价、发票和采购单。值得记录的是来源、款号、规格、报价及确认状态；商品网页图片本身不是有准确几何尺寸的 3D 模型。

## 4. 预算、协作与交付

| 环节 | 可核对的产品做法 | 筑间可采用的决策 |
| --- | --- | --- |
| 工程量与单价 | [Coohom 企业定制报价](https://www.coohom.com/helpcenter/real-time-quotation?hl=en)支持单柜或整案，改尺寸、材料后按操作指南点计算更新，可纳入五金和安装费。[导出说明](https://www.coohom.com/helpcenter/how-to-export-quotation-list)要求先配置报价模板，包含材料、规格、单位、价格等。 | 不把“实时”误读成每次拖动都自动提交报价。调整模型后标出需重算项，列明计量单位，未定价与免费分开。 |
| 估算范围 | [Houzz Pro 3D 到预算](https://pro.houzz.com/pro-help/r/how-to-create-an-estimate-using-your-3d-floor-plan)可按项目预设或逐项选择，区分新墙和既有墙、设置损耗、选择楼层；AI 人工和材料价可关闭，允许手工补价。 | 默认说明包含什么，显示数量、损耗和价格来源。生成文档时记录项目版本；不能把自动估价当成供应商承诺。 |
| 审阅与协作 | [Rayon 官方协作课程](https://academy.rayon.design/video/how-to-share-and-collaborate-on-models-in-rayon)区分查看者、编辑者和管理员，可邀请或开启公开链接。查看者可测量、评论而不能移动图元；评论能提及成员、定位、回复和解决。 | 给 AI 的修改指令和给同事的审阅意见需要不同收件人、可见范围和状态，不能把打开链接的人默认为可写。 |
| 客户确认 | [Houzz Pro 客户视图](https://pro.houzz.com/pro-help/r/how-to-customize-what-your-client-can-see-on-their-room-plan)先预览再配置价格、预算、商品链接、附件等可见项，可按对象类型允许批准或拒绝。 | 对外报告默认不展示内部备注与进货价。明确确认的是哪一版、哪些商品，不把“查看”当成“同意”。 |
| 方案交付 | [RoomSketcher 项目展示](https://help.roomsketcher.com/hc/en-us/articles/33069938218781-What-is-a-Project-Presentation)用链接汇总已生成的图纸、照片、360°视图和家具；Live 3D 有套餐与开关条件；在应用里打开副本，不是直接修改源稿。 | 先提供可复查的交付快照，再考虑多人同时编辑。共享页可展示生成时间和项目版本，后续编辑不能悄悄改掉客户已确认的内容。 |

## 5. 对筑间的落地顺序

以下为设计建议，不表示这些能力已经发布。仓库依据是项目、画布、成本与报告模块定义，不是对线上账号的审计。

1. **先保护原稿。** [项目模块](../../src/features/projects/README.md)已有游客草稿、云端保存和版本号。将“已保存”“保存失败”“版本冲突”对应到明确动作：重试原版本、保留本机副本、恢复为新项目。云端当前版本、历史备份和未保存编辑都不能被静默覆盖。
2. **让改变可以逐项核对。** 从[对话](../../src/features/clover-agent/README.md)回到[画布](../../src/features/editor/README.md)时显示涉及对象、改动前后值、失败与跳过原因。图片类回复单列，只有已应用的结构化变更进入撤销、保存与成本。
3. **同一份材料清单贯穿编辑和输出。** [成本口径](../../src/features/costs/README.md)和[方案报告](../../src/features/report/README.md)已有规则。优先把修改前后差额、定价覆盖率与缺价明细贯通，再做共享页和审批；不要在报告或对话里重写金额算法。
4. **用同一户型复测，而不是比较宣传图。** 选择带原始尺寸、门窗和家具的两居室，做下表任务，逐步保留 2D、3D、账单、导出文件及错误状态。记录任务完成率、人工纠正次数、未请求变更数、恢复后数据差异；没有付费实测前不要给竞品打精确分。

| 验收任务 | 通过条件 |
| --- | --- |
| A、B 两个窗口分别修改同一项目，A 先保存，B 后保存并尝试新建 | A 版本仍可打开；B 的未保存内容仍可另存或导出；新建不清空失败草稿 |
| 从旧备份恢复，随后再次恢复同一文件 | 生成独立副本；原项目 ID、所有者和版本不会被导入文件替换；损坏文件明确失败 |
| 同批标注两个物件并要求保留门窗，确认前手动改一个 | 能看出哪些修改已失效；保留人工改动；重复确认不产生第二次位移 |
| 用参考图换椅子，再只改渲染色调 | 可追溯到选品来源；真实替换才更新清单；调色不改变几何、成本和件数 |
| 对含未定价家具的方案出报告，再做客户版 | 侧栏与 PDF 的计价合计一致，缺价不被当作 0 元，客户版不含内部字段 |
