# 白模视频审核

逐帧比较原片与白模，按 40×40 px 网格定位差异。页面支持上下合成片和双文件，输出 JSON 报告与带帧号的 PNG 格子图。正式分析使用Node.js、OpenCV.js 和本机 FFmpeg/ffprobe，视频与结果存放在本机的 `.runtime/`。

[审核方案](docs/white-model-review-plan.md)

## 本地启动

准备 Node.js 22.12+、pnpm 和可在终端运行的 FFmpeg/ffprobe。在项目根目录执行：

```bash
pnpm install
pnpm dev
```

页面和审核 API 由 Vite 同时启动，共用本机端口。默认素材和结果均写入本地目录。

打开 Vite 输出的本机地址，选择输入模式、载入视频、核对首帧并开始审核。仓库本机目录含样片时，页面会提供对应的载入按钮。网页分析所有可配对帧，双文件按 PTS 自动配对并计算容差。

需要调整二值阈值、合成片分割线、双文件的白模偏移或裁切时，可展开「高级设置」。裁切坐标相对于各自画面，需圈出与 1920×804 画布比例匹配的有效区域。

网页复核支持告警列表、上一帧/下一帧、开关格子、下载单帧 PNG 和完整 JSON。5% 是格子告警初值，复核员根据原片和白模画面判断对应关系。文件、报告和 PNG 默认保存在 `.runtime/inputs/` 与 `.runtime/jobs/`，需要留存的报告可以直接下载。结束本地服务后，可按需清理这两个目录中的素材和任务产物。

`pnpm build` 生成前端产物。`pnpm preview` 同样会提供本地 Node.js 审核 API。

## 命令行

与页面共用同一条分析链路。在项目根目录执行：

```bash
pnpm review --mode stacked --stacked src/assets/飞书20261211-104710.mp4
pnpm review --mode dual --source src/assets/Case230020.mp4 --model src/assets/飞书20261211-104703.mp4
```

CLI 会输出任务目录。使用 `pnpm review --help` 查看帧范围、步长和配对容差选项。`--defer` 可记录已知的待对齐区间，`--exclude` 可在 1920×804 的分析画布上排除指定区域。
