# render-studio · 实时渲染效果图

经 `@/features/render-studio` 按需加载 `RenderStudio`。复用只读 `Scene3D`，取景、调整日照、曝光、视野和试用风格不写入原设计；用户确认后才将风格交给 `onApplyStyle`。相机计算及 WebGL 出图属于 `scene-3d`，本模块不导入 three。

出图直接按目标长边在本机重绘，PNG 保存至当前浏览器的 IndexedDB，按账号与项目隔离，仅保留最近 12 张，不上传或调用付费生成模型。用户选择添加到对话时才由 `onDiscuss` 交给工作台作为待发图片。历史可预览、下载、单张删除，不是方案历史或跨设备云备份。
