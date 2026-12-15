# 用户端迁移 R0 · 旧端基线与入口清单

2026-12-15 · 已按[迁移计划 v2.1](android-capacitor-session-plan.md) 更新验证范围。R0 冻结的旧端资料与入口保持不变。R1 已建工程，真机联网待验。正式采用、发布和退役另批，工程取舍见 [ADR 0014 提案](adr/0014-capacitor-client-migration.md)。

## 交付顺序与负责人

| 阶段            | 已确认范围                                                                                                                               | 负责人和待定项                                                                                                                           |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| R1 隔离验证     | 原工作区的 `apps/client` 使用本机同源 H5 和独立 Android 预览包。最低 API 26，独立包名和测试签名。获准后仅低频查询现有 HTTPS 首组公开比赛 | 维护者确认目标和设备窗口。开发者按[执行说明](../apps/client/README.md)记录包名、证书指纹、版本与资源来源。不得覆盖旧包，正式最低系统待定 |
| R2、R3 开发验收 | R1 通过后可并行。R2 先在本地验证正常与异常路径，资料编辑和故障注入仅本地。R3 游客可独立验收，Android 联网限低频公开只读查询              | 维护者本人少量在线验证正常登录、续期与退出。分端记录，替身通过时真实认证仍待验                                                           |
| H5 验收         | 本机同源页面与本地 API、测试库联调。取消单独公网测试站和固定 7 天试用。手机浏览器另验，原站保留                                          | 维护者确认密码和短信登录、续期、退出、深链、前进后退与缓存。正式切换另批，保留切换后的观察和回退                                         |
| R4～R6          | 补齐入口后再做发布演练。Android 正式优先同包升级、首次重登，禁止直接复用旧密文                                                           | 维护者核定正式包名、最高版本、证书可用性、最低系统、发布与回退负责人、正式观察期。演练、发布、退役分别授权                               |

环境与接口范围按[迁移计划第 2.1 节](android-capacitor-session-plan.md#21-按操作选择验证环境)执行。独立包名无法隔离正式数据库。真实登录可能创建账号、同步校园资料，认证流程会写会话和审计记录。游客无需登录即可看比赛。

## 冻结依据

| 对象                                                           | 2026-12-15 可追溯的基线                                                                                                                                                                     | 使用限制                                                                                                                         |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 本地 main                                                      | `56ca009fde49397210ec830c51ac4fdb83f1fe50`，`apps/uni/src` 有 16 个注册入口、44 个 Vue 文件、66 个 TS 文件。清单模板为 0.0.3 / code 4                                                       | 新任务从届时核验的 main 建分支，重新比较候选行为                                                                                 |
| [计划 v2.1](android-capacitor-session-plan.md)                 | 在 R1 基线 `965b0ee` 上仅带入 `e10d901` 的 v2.0 计划并更新验收环境                                                                                                                          | 原计划可用 `git show e10d901:docs/android-capacitor-session-plan.md` 核对。未合并旧分支或 #266 候选                              |
| [#266](https://github.com/HeHuoDa/HeHuoDa/issues/266) 旧端候选 | `df53bf266c879fcbf002013867a066335e2488cb`，增加退出待清理标记模块。页面注册、导航、共享规则、API 类型、认证和比赛后端与上述 main 相同                                                      | 该提交不在 main 祖先中，关键行为也有差异。源码及测试按候选提交查阅，旧端 0.0.8 发版不作为 R1 前提                                |
| 本地 Android                                                   | `apps/uni/dist/release/apk/` 保留 6 个同证书签名包，code 为 1、4、4、7、8、9。两个 code 4 的文件摘要不同                                                                                    | 按包摘要辨认工件。目录最高值不能代替受控发布记录。禁止覆盖、重签旧包或提交签名材料                                               |
| 本地 H5 与部署                                                 | `apps/uni/dist/build/h5/` 有 89 个文件，缺少 `h5-build.json`。构建与路由按基线 [Dockerfile](../Dockerfile)、[Nginx 分流](../deploy/nginx/app-locations.inc)、[部署说明](deployment.md) 定位 | 本地目录来源未证实。正式切换前由维护者另行保全已验发布 SHA、镜像和配置指纹、内容指纹资源、入口与恢复步骤，核实回退后旧资源仍可取 |

**旧包定位**　`__UNI__20D7D60__20261211171656.apk` 为 `hehuoda.app` 0.0.8 / code 9，最低 API 23，目标 API 34，arm64-v8a。v2、v3 验签通过。包内唯一 `static/hehuoda-android-build.json` 与本地来源记录一致，指向 `df53bf2`。下列公开摘要用于复核历史样本，不证明当前持有可用签名私钥。

- APK SHA-256 为 `41ac92e6d28ba54b3b1e9216914e0bb779dd109dacf9a98d8374608eb2aa6f62`。
- 签名证书 SHA-256 为 `884a9d5c9c4a80ac12e00c606bc301b3a8298447e694866bd0822fd08fffa3eb`。

旧端仍按 [Android 构建说明](android-app-build.md) 保留。R5 同包演练前须备好同签、更高版本号的已验回退包，并验证新旧逻辑都不会恢复已退出身份。生产环境、正式 H5 工件及回退可用性本轮未核验。

## 16 个入口的迁移目标

以[页面注册](../apps/uni/src/pages.json)、[地址表](../apps/uni/src/navigation/routes.ts)和 [H5 地址解析](../apps/uni/src/navigation/h5-address.ts)为准。首列是旧页面路径，旧 H5 哈希入口在前面加 `/#/`。第二列是另需兼容的历史路径。表中去向和操作为新端验收要求，所有新端直达、刷新与返回结果均待实测。

| 旧页面                      | 历史路径                                    | 去向、参数与访问条件                                         | 直达与返回预期                                                                     |
| --------------------------- | ------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `pages/index/index`         | `/`、`/home`                                | R3 公开首页，`hosts/q/status/page`                           | 还原筛选和页码，改条件回第一页。详情返回时回原卡片                                 |
| `pages/home/competition`    | `/home/competitions/:id`                    | R3 公开比赛届次，`id` 与可选 `stage`，兼容旧赛段锚点         | 定位赛段，失效链接给反馈。无列表历史可回首页，前进恢复赛段与阅读位置               |
| `pages/source/index`        | 无                                          | R3 官方原文，`url/title`，只允许校验通过的公开 HTTPS         | H5 安全新标签，Android 逐层返回原赛段，错误页可重试或退出。无来源栈时安全返回      |
| `pages/my/favorites`        | `/my/favorites`                             | R3 游客可用，按届次临时收藏                                  | 可进入详情再返回，提示刷新或冷启动将清空，空态可去首页                             |
| `pages/campus/index`        | 无                                          | R2 统一身份认证，R4 补齐 `returnTo`                          | 仅允许站内目标，无有效目标回个人中心                                               |
| `pages/auth/login`          | `/login`                                    | R2 密码与绑定手机号短信登录，R4 补齐 `returnTo`              | 校验回跳，非法目标返回上页或首页，不重放操作                                       |
| `pages/auth/register`       | `/register`                                 | R4 复用学校登录和 `returnTo`，首次成功自动建号               | 保留旧入口和安全回跳，不开放独立注册                                               |
| `pages/profile/index`       | `/profile`、`/my/teams`、`/my/applications` | R2 我的与退出，R4 资料维护。游客可进入，仅本人可读写私人资料 | `section` 支持队伍和申请暂缓说明，两个旧别名固定分区。其余回资料区，换号清私人状态 |
| `pages/teams/index`         | `/teams`                                    | R4 找队友主栏，公开暂缓说明                                  | 可回首页或去收藏，不显示演示队伍                                                   |
| `pages/teams/detail`        | `/teams/:id`                                | R4 暂缓说明，旧 `id` 不授予访问权                            | 不读取队伍，返回上页或首页                                                         |
| `pages/teams/new`           | `/teams/new`                                | R4 暂缓说明，静态路径优先于动态 ID                           | 无发布表单，返回上页或首页                                                         |
| `pages/notifications/index` | `/notifications`                            | R4 公开暂缓说明                                              | 无模拟消息、已读写入或投递，可回我的或首页                                         |
| `pages/about/index`         | `/about`                                    | R4 关于页，旧路径是预留别名                                  | 可返回个人中心，发布可见性待核定                                                   |
| `pages/not-found/index`     | `*`                                         | R4 未知页面兜底，公开                                        | 显示 404 并可回首页，不能接管 API、管理端或缺失静态文件                            |
| `pages/style/index`         | 无                                          | R4 样式基线，发布可见性与访问限制待定                        | 内部核对控件、长文及资源，受限时安全退出                                           |
| `pages/health/index`        | `/health`                                   | R4 服务状态，发布可见性与访问限制待定                        | 仅说明进程可达性，失败可重试或返回，禁止展示敏感数据                               |

保留首页、找队友、我的三栏。H5 分别测站内返回、浏览器后退与前进、刷新、分享直达。Android 分别测确认框、抽屉、页面的返回顺序。参数只用于定位，非法或冲突 ID 明确反馈，避免重复解码。登录回跳对照[旧端目标校验](../apps/uni/src/navigation/return-target.ts)。

## 可复用的规则与必须重测的行为

**比赛发现**。直接复用 [API 类型](../packages/api-types) 与[共享规则](../packages/client-domain)。以下接口均以 `/api/v1` 为前缀。用 `GET /colleges` 核对学院标识，向 `GET /competitions/grouped` 提交关键词 `q`、承办学院 `hosts`、报名状态 `status`、`page` 和 `pageSize`。学院缺省或 `all` 表示不限，显式空值表示零结果。沿用每页 4 个届次，服务端先筛选再按届次分页。核对总数、空态、清空和快速切换时只显示最后一次结果。用 `GET /competitions/:id` 核对赛段与参赛范围。农学院承办且全校可参加的比赛可按农学院找到，不能由此推断仅农学院可参加。维持[现有查询契约](../apps/api/src/competitions/competition.controller.ts)，不增加资格筛选或“仅看本学院比赛”。

**认证与资料**。对照[学校登录](../apps/api/src/campus/school-login.controller.ts)、[认证接口](../apps/api/src/auth/auth.controller.ts)及[通道校验](../apps/api/src/auth/h5-security.ts)。覆盖 `GET /campus-verification/policy`、`POST /auth/school/challenges` 和挑战下的验证码、密码提交、短信发送与提交、状态、取消。H5 使用专用 `submit/h5` 和 `sms/submit/h5`，验证同源 Cookie、CSRF、多标签续期和退出。Android 原生通道拒绝浏览器来源信号、H5 刷新 Cookie 与 CSRF 头。核对 `POST /auth/refresh`、`POST /auth/logout`，以及 `/auth/me` 和 `/auth/student-profile` 的 GET 读取、H5 PATCH 与 Android POST 修改。学校认证资料只读，个人补充资料可修改和清空。

**#266 行为对照**。旧端代码只作参照。迁移会话代次、并发合并、原请求标识和退出优先规则，重写平台存储、网络监听、阅读器、页面栈与生命周期。差异可在两份检出的 `apps/uni/scripts` 目录分别将同一候选测试送入 Node，使用 Node 24 和 UTF-8 输入。

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
git show df53bf2:apps/uni/scripts/keystore-storage.test.mjs | node --input-type=module --test-name-pattern='decrypt .*KEYSTORE_UNAVAILABLE' -
git show df53bf2:apps/uni/scripts/auth-offline-restore.test.mjs | node --input-type=module --test-name-pattern='冷启动明确无网|补恢复时请求已发出却超时|原生 401 刷新前变为明确离线' -
```

| 场景                           | 旧基线与候选差异                                                                                     | 迁移要求                                                                                                                                                       |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 冷启动明确离线、已发送后超时   | 两份检出均通过这两个候选用例                                                                         | 发送前保留凭据，回网后合并一次恢复。发送后结果未知须阻止跨进程重放                                                                                             |
| 昵称提交收到 401，刷新前已断网 | main 返回 `cancelled`，候选返回 `network`                                                            | 不发刷新、不清凭据，联网只轮换一次，不自动重放原写操作                                                                                                         |
| 解密时密钥库暂时不可用         | main 误报 `DECRYPT_FAILED` 并走清理分支，候选保留 `KEYSTORE_UNAVAILABLE` 和密文                      | 临时存储 IO 故障同样保留。明确损坏才清理。退出待清理标记必须先于旧凭据恢复                                                                                     |
| 轮换前限流或通道关闭           | 候选原生刷新失败仍会清理。后端[刷新服务](../apps/api/src/auth/auth.service.ts)在轮换前检查通道和限流 | R2 先补失败测试。仅明确的 429 + `TOO_MANY_REQUESTS`、轮换前 503 + `WECHAT_LOGIN_UNAVAILABLE` 可按约定等待，遵守限流时间。未知 5xx、通用 403 或断流不能照此重试 |

R2 先用页面测试复现恢复中同时显示游客。恢复中、等待、已登录、游客四态互斥。资料超时可重试，不清会话。仅在本地按 v2.1 第 3 节覆盖资料读取与昵称修改分别遭遇上述两类刷新错误、两类临时存储失败的 8 组组合，并测并发 401、迟到响应、退出、换号、重放撤销、写回中断与重启。所有缺陷先有失败断言，再做最小修复并复测。

**历史实验的使用限制**。T4 的 B 方案净源构建、红米实验包 code 7 升 8、模拟凭据替换与强停回读只用于选择用例。两方案合计前进恢复正文位置 0/8，B 原文跳转策略 22/23。R3 先写仅查询串重定向保留当前文件名的失败测试，再验证真实通知、原错误页联网重试、拦截非法跳转、外开与复制。另从非第一页进入第二赛段，读到中段后退再前进，分别核对卡片与正文位置。禁止整包导入原型或恢复双栈跑分。

## 下一步准入

R0 适用 v2.1 第 5.1 节与旧行为对照。分别在 main 与候选检出根目录执行下列测试。按检出中实际断言判断，不以两边通过数相同作为等价条件。测试组依次覆盖共享规则、会话与存储、页面和网络、H5 与业务契约。

```powershell
node --test packages/client-domain/test/rules.test.mjs packages/client-domain/test/college-selection.test.mjs
Push-Location apps/uni/scripts
try {
  node --test auth-offline-restore.test.mjs auth-session.test.mjs keystore-storage.test.mjs keystore-native.test.mjs http-auth.test.mjs
  node --test source-webview.test.mjs webview-android.test.mjs profile-page.test.mjs auth-login.test.mjs navigation-contract.test.mjs network-recovery.test.mjs webview-guard.test.mjs source-component.test.mjs
  node --test h5-address.test.mjs h5-router.test.mjs h5-tab-sync.test.mjs profile-navigation.test.mjs auth-client.test.mjs school-login.test.mjs competition-api.test.mjs competition-detail.test.mjs discovery.test.mjs favorites-controller.test.mjs source-actions.test.mjs
} finally {
  Pop-Location
}
```

后续开发者每次复核基线，再按授权执行以下检查。

- **R1** 复核 H5 和独立测试 APK，补齐双机联网与手机浏览器证据。真实只读接口、两份干净检出构建、资源引用、验签、旧 WebView 与现代机均须有证据。不得把旧包或历史实验当作通过。
- **R2～R4** 按功能分别执行 V1～V6。H5 模拟 320、375、390、430 px 与真实手机浏览器分列。一加 PKR110、红米 K30 分列，覆盖中文输入、返回、安全区、强停、划卡、长后台、断网与恢复。真机前由维护者确认设备和使用窗口。无授权环境、设备或账号时记录待验，继续独立项。
- **R5～R6** 同一候选核验 V1～V7，含最低系统、签名升级、缓存与回退。依 [ADR 0014](adr/0014-capacitor-client-migration.md) 的停止条件处理。未获独立批准不得切换或退役。
