# 禾伙搭预览客户端

[R0 迁移清单](../../docs/client-migration-r0.md)和 [ADR 0014 提案](../../docs/adr/0014-capacitor-client-migration.md)规定了隔离范围。R1 只让游客查看第一组公开比赛。入口为 `/` 和 `/home`，接口为 `GET /api/v1/competitions/grouped?page=1&pageSize=4`。列表按比赛届次展示赛段，区分加载、失败重试和暂无公开比赛。旧端与预览端共用响应校验和展示规则。

## 在本机运行

从仓库根目录运行。以下命令使用 PowerShell 7.4+，任一步失败即停。版本基线为 Node 24.15.0、pnpm 10.30.3、Vue 3.5.43、Vite 8.3.1、Tailwind CSS 4.3.3 和 Capacitor 9.2.0。

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
pnpm install --frozen-lockfile
pnpm --dir apps/client run typecheck
pnpm --dir apps/client run lint
pnpm --dir apps/client run test:unit
pnpm --dir apps/client run build:h5
```

H5 产物在 `apps/client/dist/h5`。先启动独立测试库和本机 API，确认有已发布的测试比赛。将以下示例端口换成该 API 的监听端口，地址只写源。Vite 开发和预览服务器把同源的 `/api/v1/` 请求代理到这里，默认目标为本机 3001 端口。静态产物不含该代理。

```powershell
$env:API_PROXY_TARGET = 'http://127.0.0.1:30371'
pnpm --dir apps/client run preview --host 127.0.0.1 --port 44171 --strictPort
```

在本机浏览器打开 `http://127.0.0.1:44171/home`，逐条核对标题、报名状态和截止时间。检查刷新、失败后重试和回到顶部。用受控数据分别检查空列表和超长标题。开发时可改用 `pnpm --dir apps/client run dev`。维护者试用须等两种登录、续期和退出通过，保留原站。

## 构建隔离 Android 包

使用 JDK 21、Android SDK 37、Build Tools 36.0.0、Gradle Wrapper 9.8.2 和 AGP 9.4.1。设置 `JAVA_HOME`、`ANDROID_HOME`，将 `GRADLE_USER_HOME` 和两份临时检出放到空间充足的盘。签名仅使用独立测试密钥库，别名 `hehuoda-preview`。由受控环境注入绝对路径 `R1_TEST_KEYSTORE` 和同一库及密钥口令 `R1_TEST_PASSWORD`，不要在命令行、日志或仓库保存明文。

默认不设置 `R1_TEST_API_BASE`，应用显示“尚未连接测试服务”，不请求比赛。仅在获准后注入手机可达的独立 HTTPS 源加 `/api/v1` 并重新构建。该地址会进入包内，不能含凭据、查询串或片段。构建时只校验格式，维护者负责确认目标环境。原生请求禁止跟随重定向。H5 的本机代理不适用于手机。

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
pnpm --dir apps/client run build:android
pnpm --dir apps/client exec cap sync android
Push-Location apps/client/android
try {
  $tools = Join-Path $env:ANDROID_HOME 'build-tools/36.0.0'
  .\gradlew.bat assembleRelease "-Pandroid.aapt2FromMavenOverride=$tools\aapt2.exe" -PpreviewVersionCode=1
  $apk = 'app/build/outputs/apk/release/app-release.apk'
  & "$tools\aapt2.exe" dump badging $apk | Select-String '^(package:|sdkVersion:|targetSdkVersion:)'
  & "$tools\apksigner.bat" verify --verbose --print-certs $apk
  Get-FileHash $apk -Algorithm SHA256
} finally {
  Pop-Location
}
```

`build:android` 只生成 `dist/android`。每次从干净检出构建都要先同步，生成本地 Gradle 引用和内嵌页面。Windows 命令显式使用 SDK 的 AAPT2，便于在 AGP 自带版本无法编译 PNG 或写入 `stableIds.txt` 时重建。该覆盖参数为实验选项，核对两份构建时保持工具一致。无需 HBuilderX。

## 复建与设备检查

1. 从同一提交分别导出两份干净源码。用相同的锁文件、工具、地址设置、版本号和证书独立运行上述构建。逐项比较 H5 和 Android 各自的文件名、SHA-256、入口引用，核对 APK 的 `assets/public/` 与 `dist/android`，单列同步生成的文件。若 APK 哈希不同，逐项解压定位差异。
2. 在临时源码中改一条样式再构建，确认两端入口都指向新哈希。检查最终 CSS 的层外列表、链接、卡片和底栏规则及 `max-width: 359px` 查询。以 320、375、390 和 430 px 竖屏分别检查长文本、状态切换和触控。浏览器模拟与两台 Android 真机分别记录。
3. 验明包名 `app.hehuoda.preview`、版本 `0.1.0`、最低 API 26、目标 API 37、测试证书和签名。API 26 仅供隔离验证。确认设备和时间窗口后才可安装。保留第一版，递增 `previewVersionCode` 再构建，核对已有包属于同一测试后再保留数据升级，分别检查升级首开与冷启动。不得覆盖 `hehuoda.app`。
4. 核验一加 PKR110 与红米 K30 的可见内容、长文、列表编号、链接、底栏和安全区。未配置测试服务时只能核验断开提示与壳，联网列表须另验。R2 起还需原生单测和获准设备上的仪器测试。临时检出、缓存、签名材料和测试记录留在本地，清理时只处理已核实属于本次构建的临时文件。
