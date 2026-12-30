<h1 align="center">Solo</h1>

<p align="center">在自己的电脑上运行编程 Agent，用浏览器或 Android 手机查看进度、接手会话。</p>

<p align="center">
  <a href="README.md">English</a>&thinsp; ·&thinsp;
  <a href="CHANGELOG.md#0200---2026-12-30">0.20.0 更新说明</a>&thinsp; ·&thinsp;
  <a href="docs/agents/usage.md">AI Agent 使用指南</a>&thinsp; ·&thinsp;
  <a href="docs/agents/technical-reference.md">技术参考</a>
</p>

<p align="center">
  <a href="docs/product/assets/android-home.png"><img src="docs/product/assets/android-preview.svg" width="332" alt="Solo 移动网页版首页，展示最近的工作区、Agent Center 和两台示例主机" /></a>
  <a href="docs/product/assets/android-usage.png"><img src="docs/product/assets/android-usage-preview.svg" width="332" alt="移动网页版中的 Kimi 和 Codex 用量示例。彩色进度条表示已用额度占比，红线表示当前周期已过去的时间占比。" /></a>
</p>

## 连接第一台主机

在项目所在的电脑上安装并登录 **Claude Code、Codex、Kimi、OpenCode 或 Pi**。按照[首次设置指南](docs/agents/usage.md#first-time-setup)启动 Solo，连接浏览器或手机。在 **Home** 的主机卡片上打开 **Projects**，选择工作区。

## 从扫码到主机服务

**只扫描可信主机的配对码，请勿转发配对码或链接。** 手机从码中读取主机标识、公钥和 Relay 地址。私钥留在主机上。

![手机加密请求，Relay 转发密文，主机服务校验并解密请求，再将回复加密发回手机。](docs/product/assets/security-zh-CN.svg)

主机主动连接 Relay，无需向公网开放端口。手机与主机服务通过这条连接收发的消息采用[端到端加密](docs/architecture/data-flow.md#end-to-end-encryption-e2ee-flow)。Relay 能看到路由标识和连接活动，但无法读取指令、代码或回复。

## 在手机和浏览器上使用 Solo

- **继续会话。** [Agent Center](docs/product/agent-center.md) 列出 Solo 管理的会话和本机运行的 Agent 进程。可以打开原会话，也可以进入已核实身份的 tmux 窗格。其他运行中的进程仅供查看。命令行可用 `solo-cli agent discover` 查看列表。
- **安排任务。** 在 [Ideas](docs/product/ideas.md) 保存想法，选择立即运行一次或定时执行。在 [Tasks](docs/product/task-scheduler.md) 查看各台主机的进度和验收结果。关闭 App 后，主机会继续执行。服务重启时，Solo 会检查已保存的进度，恢复符合条件的任务。
- **查看产出。** 在工作区打开 HTML、Markdown 或 SVG。宽报表可以横向拖动，也可以只旋转阅读区。在 HTML 预览中搜索正文，或通过 **… → Agent** 将选中文字、截图或控制台错误加入草稿，核对后再发送。

主机断连时，已打开的 HTML 页面仍可阅读。阅读位置会保留到下次启动，最近的页面快照只缓存在内存中。兼容的 CSS 修改会在原页面生效。新版主机会发送文件变更通知。连接支持预览的旧主机时，Solo 会定期检查文件变化。

**升级主机到 0.20.0 前**，请先[停服并备份 Solo 主目录](docs/product/task-storage.md#升级前准备)。首次启动会迁移任务数据库，旧版主机服务无法读取迁移后的最新状态。
