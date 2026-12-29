# Markdown 预览真机验收

在一个已连接 Solo 的工作区根目录运行以下命令。脚本将样本写入指定目录，遇到同名文件时会停止。

```sh
node app/scripts/markdown-stress.mjs output/markdown-preview
```

## 公式和图形

1. 在手机上打开 `figures.md`。正文应先出现。行内公式应与正文对齐，错误公式应保留原始 LaTeX，后面的公式应正常显示。
2. 左右滑动长公式，确认两侧抽屉都保持关闭。上下滑动文档，确认纵向滚动正常。
3. 点击公式、圆点图、简单 SVG 和 Mermaid 图表，检查双指缩放、双击、拖动和关闭。长按公式会替换剪贴板内容，可在测试设备上粘贴检查原始 LaTeX。
4. 先单独预览 `simple.svg` 再回到文档，反向操作一次。两处均应显示完整图形。切换主题后，公式颜色应适配当前背景。
5. 圆点图含 5000 个圆。复杂 SVG 经离线解码后显示为位图，放大时清晰度受像素上限影响。简单 SVG 直接绘制。

## 长文档

依次打开 `math-100.md`、`math-500.md` 和 `math-1000.md`。快速滚动并在不同位置停下，检查分母和上下标与位置是否一致。滚到最后应能看到对应的 `End` 标记。切换标签或返回后，离屏任务的结果不应替换当前内容。

用以下命令在同一滚动位置比较视图数和内存。内存包含应用的其他页面，单次采样无法说明峰值或是否存在泄漏。

```sh
adb shell dumpsys meminfo sh.solo
adb logcat -d --pid="$(adb shell pidof -s sh.solo | tr -d '\r')" | grep -E 'ReactNativeJS|handleHostException|FATAL EXCEPTION'
```
