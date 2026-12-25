# Mobile App 发版（app）

> App 基于 Expo / React Native，云构建走 EAS（Expo Application Services），也可本地构建 Android APK。
> app 版本（`app/package.json`）是整个仓库 release tag 的锚点（见 [versioning.md](versioning.md)）。

## 构建配置

- EAS profile 定义在 [`app/eas.json`](../../app/eas.json)；
- 应用变体（名称 / bundleId / Firebase 密钥）由 `APP_VARIANT` 驱动，见 [`app/app.config.js`](../../app/app.config.js)；
- `cli.appVersionSource: "remote"`：版本号由 EAS 远端管理，`production` 的 Android `versionCode` 自增。

| Profile | 用途 | 关键点 |
|---------|------|--------|
| `development` | 开发客户端 | `developmentClient`、internal 分发、`APP_VARIANT=development`、Android `assembleDebug` |
| `production` | 正式发布 | `APP_VARIANT=production`、Android `versionCode` 自增 |
| `production-apk` | 内部分发 APK | 继承 production、internal、APK buildType（跳过 lint） |

## EAS 云构建

```bash
cd app

# 正式构建（iOS + Android）
eas build --profile production

# 仅 Android APK（内部分发）
eas build --profile production-apk --platform android

# 构建完成后提交商店
eas submit --profile production
```

`submit.production` 预设：iOS `ascAppId=6758887924`；Android track `production`、`releaseStatus=completed`。

## 本地 Android APK

本地验证使用 production 变体（包名 `sh.solo`）和 Gradle Release 任务。当前本地工程用 debug 密钥签署 Release APK，适合已安装相同签名应用的测试设备。商店分发需使用正式签名。环境要求见 [android-release-build](../../.agents/skills/android-release-build/SKILL.md)。

### 固定本次构建的版本

从仓库根目录开始，在同一终端执行以下步骤。先准备 JDK 17、Android SDK、项目依赖和已授权的设备。需要验证远程推送时，在生成原生工程前配置 `GOOGLE_SERVICES_FILE_PROD` 或 `app/.secrets/google-services.prod.json`，并核对 Expo 项目的 FCM 凭据。

```bash
cd app
export APP_VARIANT=production NODE_ENV=production
export SOLO_BUILD_TIME="$(date +%Y%m%d-%H%M)"
export SOLO_APK_VERSION="$(node -p 'require("./package.json").version')-$SOLO_BUILD_TIME"
adb devices -l
```

[`app.config.js`](../../app/app.config.js) 把 `SOLO_BUILD_TIME` 写到 `extra.buildTime`，供 [About Solo](../../app/src/screens/settings-screen.tsx) 拼接显示。Gradle 使用独立的 `versionName`。若 `android/` 缺失或配置过期，先保留本地原生改动，再运行 `npx expo prebuild --platform android --non-interactive`。检查包名是 `sh.solo`，并确认 `android/app/src/main/res/values/strings.xml` 中的 `expo_runtime_version` 与 `package.json` 的基础版本一致。

以下临时 Gradle 配置只影响本次调用。它将时间戳同步到 Android 清单，并让打包任务感知时间变化，避免复用旧的 Expo 配置。

```bash
build_dir="$(mktemp -d)"
cat > "$build_dir/version.gradle" <<'GRADLE'
gradle.beforeProject { project ->
    if (project.path == ':app') {
        project.pluginManager.withPlugin('com.android.application') {
            project.androidComponents.finalizeDsl { dsl ->
                dsl.defaultConfig.versionName = System.getenv('SOLO_APK_VERSION')
            }
        }
    }
    project.tasks.configureEach { task ->
        if (task.name in ['createExpoConfig', 'createBundleReleaseJsAndAssets', 'createReleaseUpdatesResources']) {
            task.inputs.property("soloBuildTime", System.getenv('SOLO_BUILD_TIME'))
            task.outputs.upToDateWhen { false }
        }
    }
}
GRADLE
(cd android && ./gradlew -I "$build_dir/version.gradle" :app:assembleRelease)
```

### 覆盖安装

在 `app/` 目录执行。用 `adb devices -l` 显示的目标设备序列号替换占位符。先用 Android SDK Build Tools 的 `aapt` 核对包名和版本，确认 `versionName` 与 `$SOLO_APK_VERSION` 一致后再安装。

```bash
apk=android/app/build/outputs/apk/release/app-release.apk
aapt dump badging "$apk" | grep '^package:'
shasum -a 256 "$apk"
```

```bash
serial='<device-serial>'
adb -s "$serial" install -r "$apk"
adb -s "$serial" shell dumpsys package sh.solo | grep 'versionName='
adb -s "$serial" shell am start -W -n sh.solo/.MainActivity
```

若签名不一致，先找回原签名或换用测试设备。卸载应用会清除本地数据。系统接受启动命令时若设备仍在锁屏，等用户解锁后再检查界面。

## 验证

1. EAS 云构建在 Expo 控制台核对产物和 `versionCode`。本地覆盖安装核对系统版本及 **Settings → About Solo**（`/settings/about`），页面应显示 `v<基础版本>-YYYYMMDD-HHmm`。
2. 返回原工作区，核对标签和侧边栏。进入 **Tmux → New**，输入临时会话名，点 **Cancel**，检查键盘收起且没有创建会话。
3. **Settings → General → Notifications → Send test** 只验证本机提醒。验证远程推送及跨设备审批时，更新并重连测试主机，在独立测试会话中检查[通知通道、锁屏预览与审批结果](../architecture/push-notifications.md#diagnosing-delivery)。

本轮实测范围和 APK 校验值见 [2026-12-25 验证记录](../verification/reports/web-android-2026-12-25.md)。
