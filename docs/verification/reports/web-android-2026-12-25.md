# Web 与 Android 验证记录 · 2026-12-25

本轮验证覆盖 [Web 与 Android 体验改动](../../../CHANGELOG.md#0200---2026-12-30)。Android 本地 Release 构建为 `0.19.0-20261225-2056`，沿用基础版本 `0.19.0`。未发布新版本标签或商店包。

## 自动化结果

| 范围 | 结果 |
|---|---|
| `make ci` | 通过。包含架构边界、重复 schema 检查、lint、Go 测试、JS 单测、协议生成及类型检查。 |
| App | 317 个测试文件，2,332 条通过。 |
| App Bridge | 232 条通过，1 条跳过。 |
| Highlight | 25 条通过。 |
| Web 端到端 | 隔离测试主机和 Desktop Chrome 上共执行 20 次，19 个不同用例通过。Tmux 用例执行两次。 |

Web 只运行了与本轮改动相关的用例，覆盖范围如下。

| 场景 | 检查内容 |
|---|---|
| [Loop 表单](../../../app/e2e/experience.spec.ts)与[运行管理](../../../app/e2e/loop-crud.spec.ts) | 767、768 px 首次进入。390 至 1024 px 间调整宽度，保留提示词、目录和验证命令。创建、重跑、区分实例、修改和删除。 |
| [定时任务](../../../app/e2e/schedule-create.spec.ts) | 新建、加载列表和编辑后回显。 |
| [Web 工作区](../../../app/e2e/solo-local-core.spec.ts)和[侧边栏](../../../app/e2e/sidebar-screen-navigation.spec.ts) | 检查命令中心、768 至 1440 px 的文件面板布局、CLI 创建代理后同步到侧边栏和五个导航入口。 |
| [启动](../../../app/e2e/startup-loading.spec.ts)与[设置](../../../app/e2e/settings-navigation.spec.ts) | 启动和离线状态、设置页面导航。 |
| [Tmux](../../../app/e2e/tmux-pane-scroll-to-bottom.spec.ts) | 返回最新输出，刷新浏览器后恢复未发送的草稿。 |

## Android 真机检查

在 PLT140（Android 16）上用 `adb install -r` 将 `sh.solo` 从 `0.18.0` 覆盖安装到 `0.19.0-20261225-2056`。本地 APK 使用 debug 签名。设备上的 `base.apk` 与本地 APK 的 SHA-256 一致。

```text
5117a77f462a8a3326a1f6e77be9ac79dc17697baecc9533c667380900499ade
```

- 解锁后分别从深链接和侧边栏 **Settings → About Solo** 打开关于页，均显示 `v0.19.0-20261225-2056`，与系统安装记录一致。
- 返回后原工作区仍在，标签切换器显示 21 个已打开的标签。侧边栏和 Tmux 会话列表可打开。
- 在 **Tmux → New** 表单中验证软键盘、输入文本和取消。取消后输入框关闭，键盘收起，未创建测试会话，也未向现有窗格发送命令。
- 检查期间未在所查系统事件日志中发现 Solo 崩溃或无响应记录。

## 验证边界

Web 生产包和 macOS 守护进程已在本地构建。现有主机服务未替换或重启。生产 Firebase 配置缺失，未实测公网推送、锁屏通知内容或两台设备同时审批。Android 检查也未覆盖 TalkBack 或真实终端命令投递。后续可按[真机验证步骤](../../release/mobile-app.md#验证)和[通知排查步骤](../../architecture/push-notifications.md#diagnosing-delivery)复测。
