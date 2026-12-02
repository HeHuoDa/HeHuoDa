# Android 资源构建、签名与发布归档

用户端为普通 uni-app，面向同源 H5 与 Android 签名 APK。现行平台约定见
[ADR 0011](adr/0011-android-h5-and-sicau-only-auth.md)。

## 1. 固定发布提交与构建 App-Plus 资源

正式包从专用、干净的 Git 工作树构建。新的发布候选先提交
`apps/uni/manifest.template.json` 中的 `versionName` 与递增的 `versionCode`。
历史签名验收最高版本是 `0.0.3`（`versionCode=4`），开始前仍须以维护者的最新发布记录为准。
在工作树根目录运行：

```powershell
$sha = (git rev-parse HEAD).Trim()
pnpm --filter @hehuoda/uni release:android --sha $sha
# 使用本地已存在的 Tag 时，在同一命令追加 --tag <Tag>。
```

命令校验干净工作树、完整 SHA 和可选 Tag，锁定 `pnpm-lock.yaml` 后用
`pnpm install --frozen-lockfile` 安装，检查工具链，再调用 `build:app`。
正式配置固定为包名 `hehuoda.app`、API `https://hehuoda.xyz/api/v1` 和 5000 毫秒超时。
命令会在专用工作树生成 `apps/uni/.env.production.local`，供 CLI 和 HBuilderX 使用；
如工作树已有不同配置，使用另一干净的发布工作树。HBuilderX 也须使用同一组环境值。

构建前生成唯一来源标记，构建成功后核对 `apps/uni/dist/build/app/static/hehuoda-android-build.json`，
再打印 `apps/uni/.artifacts/android-source-<UUID>.json` 的绝对路径。把该记录与本次
App-Plus 目录配对保管。构建未成功时用命令退出码判断，重新构建后使用新打印的记录。
在 HBuilderX 完成此次签包前，保留工作树中的 `src/static` 标记、生成的 manifest 和资源；
每个候选使用独立工作树或串行构建。H5 使用同源 `/api/v1`，Docker 构建上下文排除 Android
的本地环境、生成配置、来源标记与 APK。

### 普通开发构建

从仓库根目录执行 `pnpm install --frozen-lockfile`，再运行
`pnpm --filter @hehuoda/uni check:toolchain`。
在 `apps/uni/.env.production.local` 配置 Android 构建环境：

```dotenv
UNI_RELEASE=true
UNI_ANDROID_PACKAGE_NAME=hehuoda.app
VITE_API_BASE_URL=https://hehuoda.xyz/api/v1
```

执行 `pnpm --filter @hehuoda/uni build:app` 生成 `apps/uni/dist/build/app`。
开发模式可用 `pnpm --filter @hehuoda/uni dev:app`，产物在 `apps/uni/dist/dev/app`。
两种模式均校验完整 HTTPS API 基址，拒绝相对地址、凭据、查询及片段。
Release 必须显式指定包名。未设置的本地资源构建使用占位包名 `com.example.hehuoda`。
H5 发布使用同源 `/api/v1`。如果同一个工作树配置了 Android 的 `.env.production.local`，
先在当前终端把 `VITE_API_BASE_URL` 显式设为 `/api/v1`，再运行
`pnpm --filter @hehuoda/uni build:h5`。

App 与 H5 命令均会重写 `apps/uni/src/manifest.json`，在同一工作树串行运行。

## 2. 使用 HBuilderX 云打包

1. 用与 DCloud 编译器 5.26（`3.0.0-5020620260917001`）匹配的 HBuilderX/App SDK。
   在 HBuilderX 中导入正式构建所在工作树的 `apps/uni`，其根目录含 `package.json`，源码在 `src`。
2. 仅在生成的 `src/manifest.json` 填入 DCloud 项目的 AppID，核对 Android 包名
   `hehuoda.app`、版本号及步骤 1 的生产环境配置。记录 HBuilderX/App SDK 版本、打包人、
   打包时间和此次来源记录路径。云打包可能从源码重新编译，须使用同一工作树内的资源与标记。
   DCloud AppID、Android 包名和签名证书是三个独立设置。
3. 在「发行 → 原生 App 云打包」中选择 Android APK、正式包和「使用自有证书」。
   已验证路线为「快速安心打包」。使用维护者保管的同一签名库，口令由维护者在 HBuilderX 输入。
   签名库、口令以及本地生成的 manifest 和环境配置均不提交。
4. 在打包完成提示打开产物，通常位于该工程的 `dist/release/apk`。

启动器图标位于 `apps/uni/src/app-icons`。启动图位于 `apps/uni/src/app-splash`，
由 `app-plus.distribute.splashscreen` 以工程根目录相对路径引用。
这组静态 NinePatch 使用首页背景色，启动等待控件关闭，首页 WebView 就绪后自动结束过渡。
Android 12 及以上系统仍可能短暂显示系统级启动图标。启动图生效需要重新云打包。
参见 [DCloud 启动界面配置](https://uniapp.dcloud.net.cn/tutorial/app-splashscreen.html)。

## 3. 校验签名 APK 并原子归档

使用 Android SDK Build-Tools（提供 `aapt2` 与 `apksigner`）及 PATH 上的 JDK
（提供 `java`、`jar`）。从受控的上次发布记录获取已核准的签名**证书** SHA-256
和已发布最高 `versionCode`。在 PowerShell 中设置实际路径、指纹和上版版本号后运行：

```powershell
$apk = 'E:\path\to\the-signed.apk'
$source = 'E:\path\to\android-source-UUID.json'
$buildTools = 'C:\path\to\Android\Sdk\build-tools\36.0.0'
$approvedCertificate = '<已核准的证书 SHA-256>'
$previousCode = 4 # 示例。取受控发布记录的最新已发布 versionCode。
$out = 'apps/uni/.artifacts/releases'
node apps/uni/scripts/archive-android-release.mjs --apk $apk --source $source `
  --certificate-sha256 $approvedCertificate --previous-version-code $previousCode `
  --build-tools $buildTools --out $out
```

命令校验 APK 的 Manifest 包名和版本、唯一签名者及 v2/v3 签名，读取签名覆盖的
`assets/apps/<AppID>/www/static/hehuoda-android-build.json` 并和构建前记录逐字段比对。
APK 内标记证明该记录随 APK 一起被签名。云端实际用到的完整源码及原生配置仍由维护者
核对工作树、HBuilderX 打包记录和签名后的 APK。没有标记的历史 APK 不得补写来源记录。

`--out` 在多次发布中使用同一个受控目录。成功后得到 `android-<versionCode>/`，
内含命名为 `hehuoda-<versionName>-<versionCode>-<UTC构建时间>-<短SHA>.apk` 的签名包、
`.sha256`、`release.json` 和 `changes.md`。未通过校验时保留输入供重试。用同一输入
重跑会重验已有归档，遇到同版不同内容时停止。若进程被强制终止，确认无人运行相应命令后，
可清理该专用构建工作树的空 `android-build.lock` 或归档目录内的空 `.archive-lock`，
以及该次遗留的 `.pending-*` 临时目录。签名库与口令只在 HBuilderX 受控环境中使用。

由另一名维护者用独立工具复核归档里的 APK 字节，再在 `changes.md` 填写复核人、日期、
工具和版本及结果。PowerShell 示例：

```powershell
$archive = Join-Path $out 'android-5' # 改为命令打印的实际目录。
$release = Get-Content -Raw (Join-Path $archive 'release.json') | ConvertFrom-Json
$independent = Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $archive $release.apk.file)
if ($independent.Hash -ine $release.apk.sha256) { throw 'APK SHA-256 mismatch' }
$PSVersionTable.PSVersion
```

按[客户端发布产物对照](deployment.md#客户端发布产物对照)核对该提交的 H5 镜像，
记录 Web 镜像 ID 和两端来源。用两个提交分别演练递增版本，复核相同包名和证书、
各自的真实版本、独立摘要及同提交 H5 来源，再记录覆盖安装结果。下列历史样本可用于
复核 SDK 读包工具，均缺少打包前来源标记。

## 4. 真机核验与历史样本

| 核验项           | 方法与判定                                                                 |
| ---------------- | -------------------------------------------------------------------------- |
| 包名、版本和架构 | `aapt2 dump badging <apk>`，核对包名、递增版本和设备架构                   |
| 签名             | `apksigner verify --print-certs <apk>`，与上一版使用的正式签名证书指纹一致 |
| 权限             | `aapt2 dump permissions <apk>`，核对最终 APK 合并后的权限                  |
| 产物追溯         | `Get-FileHash <apk> -Algorithm SHA256`，记录 APK 文件摘要                  |
| 真机             | 覆盖安装、冷启动观察开屏和首页、检查比赛列表、详情、官方外链               |
| H5               | 单独执行 `pnpm --filter @hehuoda/uni build:h5`                             |

2026-11-28 已通过 HBuilderX 生成 `0.0.2`（`versionCode=3`）ARM64 签名测试 APK。
签名 v1/v2/v3 校验通过，文件 SHA-256 为
`deae270a271d48ad3ebbb2a17dbac8870f374cda5d4805dab077a034f223df6b`。
OPPO PKR110（Android 16）安装包与该摘要一致，冷启动后首页、筛选和正式 HTTPS API
返回的公开比赛列表正常显示。项目前端兼容修复覆盖 Android 旧版 V8 缺少
`Object.hasOwn` 和数组 `.at()` 的路径。

模板主动声明 `INTERNET`。`0.0.2` 的 APK 清单包含电话状态、存储、媒体读取及请求安装包等权限。
`0.0.3` 通过 `app-plus.distribute.android.excludePermissions` 要求云打包移除这八项声明，
并关闭启动时的电话状态和存储权限申请。已对签名 APK 执行 `aapt2 dump permissions`，
确认八项均已移除，联网权限仍在。该版本还修复了 Android 逻辑层缺少 `URL` 时误拒公开 HTTPS 来源的问题。

`0.0.3` ARM64 APK（`versionCode=4`）已通过 v2/v3 签名校验，与 `0.0.2` 使用同一证书，
文件 SHA-256 为 `6ef41f39f93428538ba6681cda5b5d0019004f2f9dd8ba9954600d8301fc101f`。
包内已核对三张静态启动图和原文链接兼容代码。维护者已确认 `0.0.3` 真机验收通过，
#219 待关联 PR 合并后收尾。
维护者在第二台真机 Redmi K30 5G（Android 12）上验收了 `0.0.2`，反馈与首台表现一致。
第二台结果来自维护者回执，设备矩阵记录对应 `0.0.2`。
完整设备矩阵见 #58/#226，Android 登录与安全会话见 #220/#222，生产下载见 #228。
