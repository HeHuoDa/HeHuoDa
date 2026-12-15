# uni-app 跨端适配提醒与集中待办

新客户端按[迁移计划 v2.1](../android-capacitor-session-plan.md)、[R0 清单](../client-migration-r0.md)与 [R1 执行说明](../../apps/client/README.md)验证。H5 先本机同源。Android R1、R3 联网仅限低频公开只读。R2 本地通过后由维护者本人少量在线验证正常登录、续期与退出，资料编辑和故障注入仅本地。双机分别留证，保留原端生产构建和回退入口，切换另批。

## 当前迁移与平台收敛状态（2026-11-18）

依据 [ADR 0011](../adr/0011-android-h5-and-sicau-only-auth.md)，`apps/uni` 的目标端已从原“H5 + 微信小程序”收敛为 **H5 与 Android（仅自有站点 HTTPS 下载签名 APK，不上架应用商店、不引入热更新）**；**微信小程序（`mp-weixin`）、iOS、微信登录与历史微信用户迁移已放弃**。已关闭的历史小程序任务（#59–#82、#85、#89、#132、#151）不再重新打开，仅作既有架构基线与历史交付记录保留；现行开发以以下基线与开放 Issue（基于 `main e88901c`）为准：

| 范围                  | 跟踪状态与当前边界                                                                                                                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 工程与基础组件        | #59–#78、#80、#82 已关闭；普通 uni-app 工程、导航骨架、`--hhr-*` 主题、FormDialog/AppIcon/学院筛选组件/来源操作与 H5 历史同步均已落地                                                                              |
| M1 公开浏览与暂缓收口 | #214（P0）收口站内组队与模拟登录入口（方案 B，保留原生三栏 tabBar 并展示温和暂缓提示；保留仅本次会话有效的临时收藏）；#84（P0）执行 M1 H5 浏览器验收                                                               |
| M2 川农唯一登录与会话 | #128（总方案）统领：#217/#218 交付学校匿名登录事务、默认昵称「禾伙搭用户」与 H5 HttpOnly Cookie + `X-Refresh-CSRF`；#221/#222 接入双端认证；#223/#224 下线微信登录与清理 `mp-weixin` 分支；#225 验收 H5 登录全流程 |
| Android 工程与真机    | #219 验证 uni-app Android 打包（APK 生成与真机安装）、#220 交付 Android Keystore 安全存储适配与生命周期/返回/安全区、#226 执行 Android 真机全矩阵验收；#83 建立 H5+Android 双端回归门禁                            |
| 准入、部署与旧端退役  | #58/#140（外部条件与安全开关）、#86/#87/#88/#143/#227/#228 完成产物追溯、H5 切流与正式签名 APK HTTPS 分发；#90（deferred）评估退役 `apps/web`                                                                      |

技术栈沿 [README](../../README.md) 与 `apps/uni/package.json`：Vue/runtime-core 3.5.42（DCloud 内嵌运行时为 3.4.21）、Pinia 3.0.4、Tailwind 4.3.3、DCloud 3.0.0-5020620260917001 / Vite 5.2.8；依赖声明和 H5 编译不等于 Android 原生运行时或真机行为兼容。

`source/public-url.ts` 的判定与 H5 `<a>` 打开均保留；小程序内嵌 web-view 承载与 `source/config.ts` 白名单已按 #224 删除。H5 使用同源 `/api/v1`，**Android 正式包必须显式配置受控 HTTPS 完整 API 基址且严禁跳过 TLS 校验**。

部署与运行记录见[部署状态](../deployment.md)。以下前三节为**现行 H5 + Android 跨端协作规则与待办**；后半部分 `## 历史迁移记录` 保留 2026-10 迁移阶段按旧 Issue（含 `mp-weixin`、`#85`/`#89` 与 `#132`/`#151`）留存的技术事实与检验记录，其中涉及微信小程序、微信登录或微信开发者工具的要求**已被 ADR 0011 替代，不再作为现行约束**。

## 时间与目标（现行：H5 + Android）

项目采用普通 uni-app（Vue 3），现行目标为同源 **H5** 与 **Android（签名 APK）**。`apps/uni` 已有页面骨架与公开比赛浏览能力；当前推进 #214（M1 暂缓收口）、#84（M1 H5 验收）、#219/#220（Android 构建与 Keystore 安全存储）、#221/#222（学校唯一登录双端接入）、#224（清理遗留 `mp-weixin` 分支与配置）、#83/#225/#226（自动化门禁与双端全流程验收）、#86–#88/#228（产物与分发）与 #90（旧 Web 退役）。旧 Vue Web 保留视觉对照与回滚参考；**不再以微信小程序为交付目标**。

## 持续协作规则（H5 + Android）

以后开发中，遇到影响跨端的选型或实现，在确定方案或引入实现时：

1. 指出具体 API、组件、样式及源码位置。
2. 分别解释 **H5** 与 **Android APP** 影响，明确区分官方已知限制、推断与待验证事项。
3. 提供替代方案，或说明跨端需做的适配与成本（例如 Android Keystore 存储适配、系统浏览器外链、硬件返回键与软键盘/安全区）。
4. 在方案、Issue 或 PR 记录已采用方案及成本，重要事项同步本表。

不能用 Chrome 样式正常或 H5 构建通过来推断 Android 真机兼容。H5 检查（320/375/390/430px）与 Android 真机矩阵验收分别记录；后续验证时记下 uni-app / 打包基座版本、Android 系统版本、机型与打包方式（云打包或离线原生打包）。

## 当前集中待办（H5 与 Android 关键适配点）

下表列出当前及 M2–M3 阶段的重点跨端适配清单，由对应任务实施者负责并实测核销：

| 位置/能力                                                                             | H5 影响                                                                                       | Android APP 影响与适配路径                                                                                                                                                                                                                                            | 成本 |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| 认证凭证与 Refresh Token 持久化（#218/#220/#221/#222）                                | Access 仅内存；Refresh 走 `HttpOnly` Cookie + `Origin` + `X-Refresh-CSRF`，协调多标签并发刷新 | Access 仅内存；Refresh 经 `auth/keystore-storage.ts`（端口）+ `auth/keystore-native.ts`（`plus.android` 调 AndroidKeyStore + `MODE_PRIVATE` SharedPreferences）加密落盘，禁止 `uni.setStorageSync` 明文；不可用降级内存并提示重启重登（#220 已实现，真机证据见 #226） | 中   |
| API 基址、TLS 与超时（`api/config.ts`、`api/http.ts`）                                | 开发同源代理，正式环境同源 `/api/v1` 或完整 HTTPS                                             | 必须配置完整 HTTPS API 地址，禁用明文 HTTP 与忽略证书校验；验证前后台切换、弱网中断及单飞刷新恢复                                                                                                                                                                     | 低   |
| 官方比赛外链打开（`source/policy.ts`、`source/actions.ts`、`pages/source/index.vue`） | 渲染真实 `<a>` 新标签页打开（仅允许无凭据、无非默认端口的公开 `https://` DNS 链接）           | Android 由 `pages/source/index.vue` 内置 `<web-view>` 打开，`source/webview-guard.ts` 拦截非 `https://` 子跳转，原生导航栏菜单提供系统浏览器（`plus.runtime.openURL`）与复制逃生出口，`@error` 卸载回退复制面板（#220 已实现，真机证据见 #226）                       | 中   |
| 原生导航、硬件返回与系统 UI（`pages.json`、`navigation/`、#220）                      | 保留原生标题与三栏 tabBar（方案 B 暂缓提示）；`h5-router` 维持历史同步                        | `navigation/android-back.ts` 统一四级返回优先级（弹窗→子页→非首页 tab 回首页→首页双击退出），`styles/safe-area.ts` 用 `safeAreaInsets.bottom` 与 `env()` 取最大值注入底部安全区；启动白屏与状态栏适配仍待真机核对（#220 已实现，真机证据见 #226）                     | 中   |
| 表单输入、日期/时间选择器与弹层（`forms/`、`FormDialog`、`FormDateTime`）             | H5 原生控件适配器、Escape、Tab 循环、背景 `inert` 与 `visualViewport`                         | 验证 Android 原生软键盘弹出对弹窗/输入框的遮挡、`adjustPosition` 策略、系统大字号与长文本换行                                                                                                                                                                         | 中   |
| 网络状态与弱网恢复（`network/`、`lifecycle/error-recovery.ts`）                       | 断网时给出可重试错误态；恢复联网后由页面自行重拉                                              | `uni.getNetworkType`/`onNetworkStatusChange` 维护在线状态；仅因网络失败停在错误态的页面在联网或回前台时静默重拉一次，已就绪内容不重刷；冷启动明确离线时跳过刷新并保留 Keystore 凭据（#220 已实现）                                                                    | 中   |
| Android 打包配置、签名与遗留清理（#219/#228）                                         | #224 已删除残留 `#ifdef MP-WEIXIN` 分支，H5 构建与页面已回归                                  | `run-uni.mjs`/`platform-config.mjs`/`manifest.template.json` 的 App 资源构建入口已落地；已完成签名装机、指定权限移除和维护者真机验收，#219 待合并，正式分发见 #228                                                                                                    | 中   |

## Issue #224：`apps/uni` 微信小程序遗留清理（现行，2026-12）

#224 只处理 `apps/uni` 客户端残留、微信专属构建入口与依赖、相关 lint 例外、受影响测试与使用说明。服务端微信登录下线归 #223，`apps/web` 退役归 #90，APK 签名与真机归 #219/#226。

### 已删除的能力

- **认证**：`src/auth/wechat-login.ts`（临时 code 与 `uni.login`）整文件删除；`auth-session` 的 `wechatLogin` 接口、`login()` 动作与三个微信错误码映射删除，学校登录只走 `applySchoolLogin`。`api/auth-client.ts` 不再提供 `POST /auth/wechat/login`。
- **明文存储**：`src/auth/platform-storage.ts` 收敛为恒定空适配器（读恒 null、写与清为空操作），不再读写 `hehuoda.auth.refresh`，也不再探测平台名。
- **条件编译**：生产源码已无 `#ifdef MP-WEIXIN`/`#ifndef MP-WEIXIN`。`FormButton` 只有单一可聚焦 `view`；`FormInput`/`FormPicker` 的非 H5 分支改为 `#ifndef H5`，因此 App-Plus 的输入与选择器模板**从“不生效”变为按 uni 原生控件渲染**；`FormDialog` 删除键盘高度、窗口变化、tabBar 隐藏等小程序专有副作用，App-Plus 仅按 `uni.getWindowInfo().windowHeight` 设高度基准。
- **来源嵌入**：`source/actions.ts` 只暴露 `copy`，`openWeixin` 与 `openWebView` 端口删除；`source/policy.ts` 删除 `resolveWebViewSource` 与 `approvedWebViewHosts`，`source/config.ts` 删除；`pages/source/index.vue` 删除嵌入状态与 web-view 模板，只保留直达页与安全回退（H5 新窗口 `<a>`、复制、可选中地址）。`public-url.ts` 判定未变，管理端能保存的外链在 H5 仍能打开或复制。
- **构建与依赖**：`run-uni.mjs`/`run-config.mjs` 平台白名单只有 `h5`/`app`，`mp-weixin` 传入即非零退出；`platform-config.mjs` 不再解析 `UNI_MP_WEIXIN_APPID`、不再写手 `mp-weixin` 段；`check-toolchain.mjs` 删除 `--include-legacy-weixin` 与 `uni-mp-vue` 校验，旧开关改为明确拒绝；`manifest.template.json` 与 `.env.example` 删除微信段与旧 AppID；`package.json` 删除 `dev:mp-weixin`/`build:mp-weixin` 与 `@dcloudio/uni-mp-weixin` 直接依赖，锁文件由 pnpm 更新（减少 74 个包）。
- **静态规则**：`eslint.config.mjs` 删除 `platform-storage.ts` 与 `wechat-login.ts` 两处受控例外，只保留 `auth/h5-tab-sync.ts` 的 H5 协调元数据例外；`wx`、`uni.login`、`*Weixin*`、旧包与旧适配器导入、明文存储等负向规则全部继续生效，并新增“退役例外路径重新受限”回归。

### 保留的能力

- H5 Cookie 会话（`withCredentials` + `X-Refresh-CSRF` + 内存 accessToken）、非 H5 的 PATCH 限制、Android 完整 HTTPS 运行期校验与编译期预检、包名写入 `manifest.template.json` 的 `app-plus` 段。
- `weapp-tailwindcss` 仍由 `vite.config.ts` 注册并服务 `src/app.css` 的 Tailwind 入口，工具链检查继续校验其版本。
- H5 平台适配器（`forms/*.h5.vue`、`dialog-h5.ts`、`SourceLink.h5.vue`、`source/clipboard-h5.ts`）与 `#ifdef H5` 分支。

### 本阶段验证与记录

- 单测最终 **318 项全部通过**（基线 `origin/main` 313 项）：清理阶段降到 312 项，`f80319f` 补 1 条平台目标校验用例回到 313 项，`7788ad5` 为来源直达入口的迟到导航回调新增 2 条交错时序回归用例到 315 项，本轮又为复制／导航在途状态解耦补 3 条交错时序回归用例到 318 项，净变化 +5（删/改对应行为见 PR 与交付报告）；`lint`、`format:check`、`typecheck`、`check:toolchain` 均通过。
- 来源直达入口把反馈归属与在途状态彻底解耦：`generation` 只决定结果能否写进 `feedback`（迟到的复制／导航结果既不覆盖后来的结果，也不会把旧地址挂到切换后的 Notice 下）；复制与导航各用独立 token（`copyToken`／`openToken`）控制自己的在途状态复位，只有本次动作仍是最新时才复位。因此复制在途时点原文，剪贴板返回后复制按钮必定恢复可点，旧导航的迟到 `fail`／`success` 也不会清掉新导航的 `opening`；导航成功后显式复位按钮 loading。
- H5 与 App-Plus 已分别真实构建：H5 产物 `apps/uni/dist/build/h5`（约 0.9 MB / 87 文件），App-Plus 资源 `apps/uni/dist/build/app`（约 1.47 MB / 65 文件）；生成的 `src/manifest.json` 不再包含 `mp-weixin` 键，残留 `UNI_MP_WEIXIN_APPID` 对两端构建均无影响。
- 负向用例实测：`node scripts/run-uni.mjs build mp-weixin` 与 `node scripts/check-toolchain.mjs --include-legacy-weixin` 均非零退出并提示现行入口。
- 视觉证据层级：来源直达页（`pages/source/index.vue`）**有包装层与可见文案的实际调整**（删除嵌入状态与 `web-view` 后的直达页结构与回退文案），不是纯等价重构；已完成 **320/375/390/430px 的 Chrome 窄屏模拟**：无横向溢出、长标题与长 URL 正常换行、登录页空字段禁用、个人中心弹层底部操作在视口内、失败态文案与手动复制地址可读、重复 URL 参数显示「来源地址无效」。真实软键盘、物理安全区、系统浏览器与 Android 真机（含原生返回）仍归 #220/#226。
- 已知但未修的既有 App-Plus 缺口：`FormInput`/`FormPicker`/来源按钮在 Android 上的软键盘遮挡、安全区、系统浏览器打开与长文本换行均未经真机验证，归 #220/#226；本任务只完成资源编译。
- 正式验收仍依赖 #223（服务端微信登录下线与并发首次学校登录集成证据）与 #83（覆盖本次提交的双端门禁记录），因此 #224 继续保持开放。

## Issue #214：M1 暂缓收口（现行边界）

`apps/uni` 按 ADR 0011 方案 B 收口站内组队与模拟登录入口，M1 只开放正式比赛信息浏览：

- **找队友三处入口统一暂缓**：`pages/teams/index.vue`、`teams/new.vue`、`teams/detail.vue` 只渲染 `components/TeamsUnavailable.vue`，文案区分「暂缓开放的能力」与「当前可用的浏览能力」；旧直达地址 `#/pages/teams/new`、`#/pages/teams/detail?id=…` 与带参数地址仍落地到暂缓说明（参数被忽略，不报错），`tabBar` 三栏切换不受影响。`pages.json` 与 `navigation/routes.ts` 的 `pages/teams/new`、`pages/teams/detail` 标题同步改为「找队友」，与暂缓语义一致。
- **详情与个人中心收口**：`pages/home/competition.vue` 移除「查看关联演示招募」，摘要把「收藏与组队」改为「收藏」，并改为说明收藏只在本次会话内保留；`components/ProfileOverview.vue` 只保留资料卡与「我的收藏／站内通知／关于我们」三行入口列表，收藏数量由「我的收藏」行承接（移除独立统计区），账号级操作（登录、修改昵称、退出）都在资料卡内完成并删除头像下拉 `components/ProfileMenu.vue`，昵称在统一身份认证开放前只读，移除联系方式授权开关、重置示例与只读队伍区；`pages/profile/index.vue` 对旧 `section=teams|applications`、`/my/teams`、`/my/applications` 与旧通知交接只显示暂缓说明。
- **站内通知一并暂缓**：`pages/notifications/index.vue` 改为暂缓说明（回首页浏览比赛／返回个人中心），不再渲染 `stores/notification-session.ts` 的会话种子通知与标记已读交互；已删除 `components/NotificationList.vue` 与 `navigation/notification-target.ts`（通知已无目标可跳转）。通知状态、事件映射与 `stores/session.ts` 的接线保留，供 M2 组队恢复后重新接线。
- **M1 认证入口**：`pages/auth/login.vue`、`register.vue` 用 `components/AuthPendingNotice.vue` 说明「学校统一身份认证即将开放、当前免登录浏览」，不再提供任何可提交的凭据表单；`pages/campus/index.vue` 两端统一为「统一身份认证尚未开放」说明，无表单、无认证请求，保留 `#221` 接线结构。
- **H5 公开外链**：`source/public-url.ts` 的 `resolvePublicSourceUrl()`（由 `source/policy.ts` 转出）与管理端手工通道 `apps/api/src/competitions/source-url.ts` 使用同一套判定：`URL` 解析归一化端口与国际化域名，拒绝 `http://`、userinfo、IP 字面量、单标签内网名、保留后缀（含 `.onion`／`.corp`／`.localdomain`）、非默认端口、空白与反斜杠。`CompetitionSourceAction` 在 H5 用它门控 `<a target="_blank" rel="noopener noreferrer">` 与复制，所以管理端能保存的外链在 H5 一定能打开或复制；`parseSourceUrl` 仍保留，#224 已删除当时提及的 `resolveWebViewSource` 与 `source/config.ts` 白名单。
- 删除随之失效的演示实现与测试：四位团队控制器（`team-list/team-publish/team-detail/profile-team`）、`ProfileTeams/ProfileApplications/ProfileTeamEditor/ProfileTeamConfirmDialog/ProfileTeamsReadOnly`、`AuthForm` ＋ `forms/auth-form.ts`、`navigation/team-query.ts`，以及对应的控制器级与页面级测试；`navigation/navigate.ts` 删除 `returnToTeams`，`openTabWithQuery` 与 `stores/navigation.ts` 的 `pendingTabQueries` 只保留 `home`。新增 `scripts/teams-deferred.test.mjs`（三处暂缓页面）与 `scripts/notifications-deferred.test.mjs`（站内通知暂缓页），分别在 H5 与 App-Plus 双平台断言暂缓文案、无表单无演示数据、返回入口与导航失败提示（#224 已把当时的 mp-weixin 平台迁到 APP-PLUS）。
- 跨端影响：H5 与 Android 共用同一套暂缓页面和外链策略；Android 侧仍需实测系统浏览器打开外链与硬件返回键（#220/#226）。`mp-weixin` 分支已由 #224 清理，两端只剩 H5 与 App-Plus 条件分支。
- 验证边界：单测、`typecheck`、`lint`、`build:h5`、`build` 与 H5 浏览器模拟（320/375/390/430/1440px）在本任务完成；Android 真机与真实官方站点内容分别归 #226 与 #84。#224 清理后 mp-weixin 已不在验证范围内。

## Issue #219：Android 资源构建与首轮签名装机（现行，2026-11-28）

已验证 App-Plus 资源构建、HBuilderX 云打包和首台 Android 真机的公开比赛首页。测试 APK 使用 `hehuoda.app` 和正式 HTTPS API。`0.0.3` 已通过签名与权限清单核验，维护者确认真机验收通过。#219 待关联 PR 合并后收尾。

### 入口与产物

```bash
# App-Plus 资源构建（DEV/Release 均要求完整 HTTPS API 基址）
VITE_API_BASE_URL=https://api.example.test/api/v1 pnpm --filter @hehuoda/uni build:app
# 开发模式：产物 dist/dev/app，watch 编译
pnpm --filter @hehuoda/uni dev:app
```

- 平台标识为 DCloud 普通 uni-app 的 `app`（`-p app`），由 `@dcloudio/uni-app-plus`（与其余 DCloud 包同版 `3.0.0-5020620260917001`）驱动。
- 实际产物目录由 DCloud CLI 依据平台与 `NODE_ENV` 推导：`apps/uni/dist/build/app`（build/production）与 `apps/uni/dist/dev/app`（dev/development）。脚本把 `-p app`、`-m production|development` 与 `UNI_INPUT_DIR`/`UNI_OUTPUT_DIR` 固定为自己的值，拒绝额外 CLI 参数与同名环境变量覆盖，所以报告的输出目录就是真实产物目录；成功与否只看退出码，预检失败的启动会保留上次成功构建的产物。
- 一次只运行一个会写 `src/manifest.json` 的构建（`build:app`/`dev:app`/`build:h5` 共用该文件）。
- 产物内容为 `app-service.js`、`app-config-service.js`、`app.css`、`manifest.json`、`static/`、`pages/` 等 HBuilderX/离线打包所需的资源，**不是 APK**。
- `manifest.json` 中 `plus.distribute.google`（DCloud 对 Android 的既有键名）承载 `packagename`、`minSdkVersion`、`targetSdkVersion` 与权限清单；`app-service.js` 内含编译期 `VITE_API_BASE_URL` 与 `platform:"app"`。

### 配置边界

- `scripts/platform-config.mjs` 按目标隔离：`app` 与 `h5` 目标都不读取任何平台 AppID（#224 删除 `mp-weixin` 目标与 `UNI_MP_WEIXIN_APPID` 解析）。
- Android 的 `VITE_API_BASE_URL` 先按**原始输入**做词法限制，再用 Node `new URL()` 取协议、凭据、主机、端口、路径与查询等结构化字段，并回验解析结果未被改写（大小写以外的任何归一化都拒绝）；最后交由 `src/api/config.ts` 的同一纯函数复核，两次结果必须完全一致。拒绝：缺失/空白、非 `https://`、相对与协议相对、`https:///host` 与反斜杠等解析器会自动纠正的输入、凭据、查询串、片段、非法/前导零端口、IP 字面量、单标签与空主机、路径中的重复斜杠与 `..`。错误信息只说明变量与约束，不回显原值。
- `VITE_API_TIMEOUT_MS` 与地址来自同一份合并 env（`.env` + 进程环境，进程优先）并在预检中校验：非法值直接拒绝启动；子进程拿到校验后的同一份超时，未配置时沿用运行期默认 5000。该纯函数不读 `process.env`。
- 运行时 `src/api/client.ts` 通过 `#ifdef APP-PLUS` 将 platform 标为 `app`，并保留最小 App-only HTTPS 防护；不关闭证书校验，不做其它平台的运行期校验变更。
- `UNI_ANDROID_PACKAGE_NAME` 控制包名。留空时资源编译使用占位 `com.example.hehuoda`（仅本地资源构建），`UNI_RELEASE=true` 必须显式注入受控包名，并拒绝示例段、DCloud/Android 保留前缀。首轮签名 APK 已使用 `hehuoda.app`。

### 构建文档

首轮选择 HBuilderX 5.26 云打包（快速安心打包、自有证书），已生成并验证签名 APK。离线 SDK/AppKey 为 #87 的后续出包选项。操作步骤和验证记录见 [Android 资源构建与签名打包说明](../android-app-build.md)。

### 本阶段验证与剩余项

- 已验证：`test:unit`（含 `platform-config.test.mjs`、`run-config.test.mjs`、`app-entry.test.mjs`、`app-platform.test.mjs`）、`typecheck`、`lint`、`check:toolchain`、`build:h5`、`build:app`，并回读 `dist/build/app/manifest.json` 与 `app-service.js` 确认包名、SDK、权限、API 基址与超时真正编入产物；缺配置或非法 `.env` 超时时 `build:app` 拒绝执行、命令非零且保留上一次构建的产物。`build:mp-weixin` 已在 #224 移除。
- 首轮真机：OPPO PKR110（Android 16）与 Redmi K30 5G（Android 12）运行签名 APK 0.0.2。0.0.3 已打包并由维护者安装验证，包内核对了静态开屏、来源兼容修复及八项权限移除。完整设备矩阵仍归 #226。
- #83 新增 `APP-PLUS` 组件宿主断言时发现 `FormButton` 只有 `#ifdef H5` 与 `#ifdef MP-WEIXIN` 两个分支，App-Plus 下按钮整体不渲染（暂缓页主要操作在 Android 上不可见）。已把 H5 分支改为 `#ifndef MP-WEIXIN`，因为 H5 与 App-Plus 都是 webview 渲染、共用同一套键盘可达写法；微信分支不动。
- 上述 `FormButton` 改动是 #83 门禁建设过程中发现的既有阻断缺陷，不是主动的视觉改版：**H5 端渲染结果与改动前完全相同，无 UI 视觉变更，H5 视口与交互验收仍归 #84**；Android（App-Plus）端从“按钮完全不渲染”变为渲染 `.hhr-button` 视图按钮，但该效果**未经真机验证**（本机无 Android 设备），当前仅有组件宿主替身中的节点与 `onClick` 断言。Android 真机上的 320/375/390/430px 布局、至少 44px 触控区域、各状态与长文本换行，以及硬件返回键与安全区，统一归 #226 真机矩阵验收，本任务不以编译通过或组件宿主测试替代真机证据。
- 同类缺陷（#224 已部分减轻）：`FormInput`、`FormPicker` 的 H5 分支在 App-Plus 下不生效；#224 已把非 H5 模板改由 `#ifndef H5` 覆盖，因此这两类控件在 App-Plus 现在会渲染 uni 原生控件，但软键盘、安全区与真机布局仍未验证，归 #220/#226。`FormDialog` 在 App-Plus 只按当前窗口高度设尺寸基准，键盘高度监听已随小程序分支删除。
- Android 启动器使用多密度产品 Logo。0.0.3 用与首页同色的静态 NinePatch 替换 DCloud 通用开屏的进度环，首页 WebView 就绪后关闭过渡。Android 12 及以上的系统开屏可短暂显示。

## 历史迁移记录（2026-10 已闭环 / ADR 0011 前之交付日志）

> **阅读提示**：下方按历史 Issue 编号（#12–#151）保存 2026-10 期间的技术事实、当时验证记录与取舍理由，仅供追溯源码来历。其中涉及“微信小程序验收（#85）、微信发布（#89）、微信登录为主入口（#132/#151）”的要求**已被 [ADR 0011](../adr/0011-android-h5-and-sicau-only-auth.md) 替代，不再作为现行约束**。

#### Issue #81：窗口、键盘与弹层安全区

- 沿用已迁移页面与原生导航。`FormDialog` 的微信分支通过 `uni.onWindowResize` 更新当前窗口高度，结合当前键盘高度重算弹层，避免横竖屏或窗口变化后继续使用打开时的快照。键盘覆盖与窗口尺寸分别处理；真实微信键盘事件与窗口事件的先后顺序、原生控件自动上推仍需 #85 验证。
- 微信弹层操作区从 `uni.getWindowInfo().safeAreaInsets.bottom` 获取底部安全距离；窗口或键盘变化时更新，键盘打开时不重复保留屏幕底部留白。H5 继续使用 visualViewport 和 CSS env 回退，不把浏览器单位、DOM 或 env 支持当作微信能力。依据：[窗口变化与监听取消](https://uniapp.dcloud.net.cn/api/ui/window.html)、[窗口与安全区信息](https://uniapp.dcloud.net.cn/api/system/getWindowInfo.html)、[键盘高度监听](https://uniapp.dcloud.net.cn/api/key.html)。
- 弹层关闭、页面隐藏、卸载统一移除窗口及键盘监听并恢复原生 tabBar；代次校验阻止旧弹层的迟到事件影响新弹层。保留原有配色、字号、间距和内部滚动结构，不扩展认证或业务写入能力。
- 本地浏览器窗口模拟、组件平台替身和 H5/mp-weixin 编译分别记录。真实 iOS/Android 的键盘、地址栏、横竖屏、安全区、系统大字号、滚动及 tabBar 时序交 #85；微信开发者工具可按 PR 指引人工验收，编译不等于模拟器或真机通过。

### Issue #80：官网原文与复制回退

- `source/policy.ts`、`source/actions.ts` 是两端共用的来源操作边界，仅使用真实 Notice 的 URL／标题，不构造报名地址。统一接受明确的 HTTP(S) ASCII DNS 地址，拒绝空白／控制字符、userinfo、编码主机、反斜杠、非法端口与破损转义；当前保守子集不支持 IP／原始国际化主机，需要时独立评估后扩展，不依赖微信环境未保证提供的浏览器 `URL` 对象。
- H5 的 `SourceLink.h5.vue` 渲染真正的 `a`，保留新窗口、键盘与上下文菜单，并设置 `target="_blank"`、`rel="noopener noreferrer"`。仅 `source/clipboard-h5.ts` 使用 `navigator.clipboard.writeText`；拒绝／不支持／失败时显示可选择的原地址与手动处理说明，不用模拟成功或读取剪贴板作为回退。微信通过 `uni.setClipboardData` 的成功／失败回调反馈，隐私拒绝或 API 不可用均保留手动路径。依据 [DCloud 剪贴板文档](https://uniapp.dcloud.net.cn/api/system/clipboard.html)，微信剪贴板可能受后台隐私指引配置影响，真实授权与系统提示需由 #58／#85 验证。
- `source/config.ts` 的核准业务主机列表默认为冻结空数组；#58 确认主体、业务域名、隐私配置和目标站跳转链后，经审阅填入精确小写主机。它不读取或继承请求域名，不使用通配符／后缀匹配或代理。只有允许主机的 HTTPS、默认端口或 443、无 query/hash 地址可进入 web-view；带参数／hash 的原文仍保留 H5 打开和微信复制，不猜测各站跳转参数名称。服务器重定向、嵌入资源及网页内部导航由平台业务域名规则继续约束，不能将客户端首地址校验写成完整跳转链审计。
- 承载页 `pages/source/index.vue` 同步登记 `pages.json`／`routeRegistry`，对原始路由 URL 再次执行同一校验，不额外解码或接受调用方提供的允许标识。H5 不嵌入 iframe；微信未允许地址直接提供复制，允许地址加载失败时卸载 web-view 并进入仅复制的回退，避免反复打开失效页面。依据 [DCloud web-view 文档](https://uniapp.dcloud.net.cn/component/web-view)，微信业务域名与 `request` 合法域名分别配置，控件全屏／高层级，不能假定普通页面按钮可覆盖其上方。
- `CompetitionSourceAction` 复用于详情赛段 compact 与完整来源展示；Notice 切换／卸载清理反馈，迟到导航失败不能再复制旧条目。首页列表原契约只有比赛／赛段，没有 Notice；新增 `CompetitionSources` 按用户展开动作读取已有详情接口，依据当前赛段 `sourceIds` 关联 Notice，并提供加载、空来源、失败重试与请求编号。复用现有详情控制器的取消／代次校验，隐藏或条目切换清理，不增加后端字段、全局缓存或持久化。
- 保留旧 Web 来源链接的品牌色、12px 字号、下划线与次要复制按钮，完整来源链接的上间距对应旧端 `mt-2`；原生导航差异沿 ADR 0005。必要差异：H5 来源链接触控下限提升至 44px；compact 新增复制操作与失败说明；微信以平台按钮／可选择 text 替换浏览器链接。列表按需展开及原文承载回退沿现有主题和通用 rem 间距，不改既有比赛卡片与详情信息结构。复制按钮宽度随内容，不铺满面板。
- 维护型测试执行真实 SFC 和请求／导航／剪贴板包装器，覆盖允许／拒绝／失效、恶意协议、路由绕过、复制拒绝、当前 Notice、迟到回调与按需查询；核准主机配置和平台传输可使用明确替身。H5 浏览器模拟检查列表与详情的 320／375／390／430px 和 1440px、长 URL／标题／发布单位、加载／空／失败／重试与手动选取；真实打开和复制写入的证据不等于真实官方服务器内容验收。截图与运行记录仅留本地。
- 本次没有新增依赖或后端／数据库变更，预计维护成本低至中。尚未执行微信开发者工具人工验收；可按 [历史人工验收流程（已停用）](pull-requests.md#微信开发者工具人工验收历史归档已停用)调用本次 mp-weixin 构建，验证实际 web-view、隐私同意／拒绝、剪贴板和前后台行为。真实主体／业务域名／隐私配置交 #58，模拟器／iOS／Android 真机／系统字号与安全区交 #85；双端编译与平台替身不代表这些运行验证。

### Issue #77：关于页面与平台使用说明

- `pages/about/index.vue` 新增公开静态说明，个人中心 `ProfileOverview` 的静态行改为现有 `FormButton`，保留设置行的布局和主题。旧 Web 没有关于页成品，本页沿现有禾苗绿、暖白、衬线标题与共享面板实现；不新增旧 Web 页面或跨应用导入。
- 同时登记 `pages.json`、`PageRouteName`、`routeRegistry` 与 `/about` 的 `sourceRoutes` 映射。H5 原生 hash 地址可独立打开与刷新，小程序依赖静态页面注册；旧 pathname 部署兼容继续归 #82。返回按钮通过 `openProfileSection("profile")` 交接到个人资料区，不改变其他页面 `backOrHome()` 空栈回首页的约定。入口导航失败在对应设置行旁提示，个人中心切换与 reLaunch 回退均失败时清理意图并允许重试。
- 品牌复用本地 `ProjectLogo`／`ResourceImage`，`image` 使用 `aspectFit` 与文字回退；相邻品牌文字承担名称，Logo 作为装饰，避免重复朗读。正文采用 `view/text` 与固定 px 字号，间距沿 rem／rpx 生成链，容器沿现有底部安全区。H5 操作用 FormButton 的键盘分支，微信用原生 button，不依赖 DOM、浏览器 History 或网络图片。
- 内容区分真实公开查询、会话组队／资料／收藏／站内通知及未开放认证；官方来源通知与站内演示提醒分别说明，联系方式保留双方有效成员及所有者授权条件。能力判断以已合并实现为依据，不单凭 README 或路由 status；本票无 API／数据库前置，没有请求加载态，也没有未核实的版本号或反馈外链。
- 维护型测试覆盖页面内容、图片失败回退、H5／微信分支的入口、返回、失败重试和意图清理；H5 浏览器模拟检查关于页及个人中心入口的 320／375／390／430px 与 1440px 布局。实际命令与结果在交付说明记录。微信真实页面栈、原生按钮、图片回退、辅助技术、系统大字号、安全区和 iOS／Android／移动 H5 真机仍交 #85；本轮编译及平台替身不代表这些验收。迁移维护成本低，复用既有导航、资源和控件，无新增平台业务状态。

### Issue #75：会话收藏与跨页面同步

`pages/my/favorites.vue` 新增收藏列表、空态、取消、重新查询与重试；`pages/home/competition.vue` 接通收藏按钮；`ProfileOverview.vue` 的收藏数量读取同一 `useSessionStore`。旧 Web 仅有占位，不存在可像素对照的收藏成品，本票按现有主题和控件直接新增普通 uni-app 功能，不跨应用导入旧端代码，也不补建旧 Web 收藏页。

- 收藏集合只含稳定比赛 ID 与单调递增的收藏顺序，按最近收藏在前去重；取消再收藏置顶。404、网络失败及尚未加载项都保留在总数中。
- 详情沿用真实 `GET /api/v1/competitions/:id` 与现有响应校验。`stores/favorites-controller.ts` 最多同时查询三个比赛，重复同步复用同 ID 在途请求；单项失败单独重试，不回退静态比赛。
- 页面隐藏或卸载时取消在途查询，返回时重新获取当前资料；移除、重置与重新收藏使用记录顺序及请求身份隔离，迟到响应不能覆盖新条目或复活收藏。队伍与资料会话的统一 `reset()` 同时清空收藏。
- 收藏不要求尚未提供的真实登录；不写存储、不新增收藏数据库或业务写接口。H5 刷新、小程序冷启动及统一重置清空，普通页面跳转和返回保留；详情与列表均展示此边界。
- H5 与 mp-weixin 使用相同 `view/text`、`FormButton`、`AppIcon`、Pinia 状态和 `uni.request`。标题、正文、辅助文案使用现有固定 px 的 `text-display`、`text-body`、`text-caption` 主题字号，避免窄屏根字号缩放导致小字；按钮允许换行并维持现有 44px 触控规则。沿用 ADR 0005 原生导航，不新增 DOM、浏览器 History 或动态 SVG 依赖。

验收需区分：真实本地 API 的成功与 404，平台替身的超时、迟到响应、长文案及加载状态；H5 浏览器模拟不代表微信运行。微信开发者工具、iOS/Android 真机、微信网络域名与安全区仍交 #85；可按 PR 约定按需调用微信开发者工具人工验收流程。完整实际命令、视口与结果记录在交付说明，不把编译通过称作双端发布。

### Issue #74：个人中心队伍管理与申请邀请处理

`pages/profile/index.vue` 的 `teams` 分区由 `ProfileTeams` 替换 #73 的只读队伍区，`applications` 分区由 `ProfileApplications` 替换占位页；两处仍读同一个 `useSessionStore`，找队友列表、公开详情、发布流程与个人中心共享同一份队伍、申请、邀请与授权，没有第二套业务集合。分区仍由 `openProfileSection` + `onShow` 消费一次性意图，`switchTab` 不拼 query，`/my/teams`、`/my/applications` 的旧地址继续交给现有 registry／#82，本票没有新增 recordId 深链协议。

`stores/profile-team-controller.ts` 只持有界面状态（分区、选中队伍、编辑草稿、字段错误、首错目标、确认上下文、反馈与演示时钟），队伍动作全部调用 `@hehuoda/client-domain/team-session` 的既有实现（`processApplication`／`respond`／`editTeam`／`manage`／`canViewContact`／`invitationProblem`），未修改领域规则、未新增业务 HTTP 契约或持久化。确认在打开时绑定 teamId／recordId／memberId 及当时的对象身份，提交前与实时会话比对，因此会话 `reset()` 后同 ID 的新对象不会被旧确认或旧草稿操作；权限、记录状态、名额、截止与角色需求由动作层再次校验，隐藏按钮不是唯一约束。自己的申请与邀请在 `applications` 分区，队长收到的申请与发出的邀请在选中队伍的管理详情，与旧 Web 的组织方式一致。

编辑复用 `draftFromTeam` 与 `validateDraft`，字段与发布页一致但没有比赛／赛道选择器：`editTeam` 不覆盖 `competition`／`trackId`，草稿保留既有比赛数据，切项目类型不会静默清空关联；把普通项目改成比赛项目会得到「请选择有效的比赛届次」，需要回到发布流程新建招募。失败保留草稿并定位首错，取消丢弃本次改动，重新打开读取最新队伍。

H5 与微信共用源码，差异按已确认边界保留：

- 旧 Web 的队伍列表、成员详情、申请列表与编辑表单是同一页面内的内联面板，这里改为「列表 + 选中队伍详情」，编辑与确认走 #65 的受控弹层；确认文案写明具体目标与后果，遮罩不取消，取消不产生业务变更。
- 旧端 checkbox 改为原生 `switch`（同 #73 的授权开关），沿用主题品牌变量并补 `role`／`aria-checked`／`tabindex` 与 Space/Enter；移交使用 `FormPicker`（H5 原生 select、微信 picker），不是旧端的 select。
- 关闭招募后隐藏「关闭招募」入口，与「不能暂停或恢复」一致；旧端保留可重复点击的关闭按钮。
- 旧端「边界预览」下拉（满员／到期／暂停／无队伍等，选中即重置会话）不迁移：它会在产品页面提供清空会话的隐藏开关，且 A06 的竞争条件已由固定时钟 + 独立 Pinia fixture 的行为测试覆盖，空态在真实操作路径（退出、解散、撤回）下同样可达。
- 内容最大宽度沿用现有页面壳（640px），旧 Web 的管理面板更宽；面板留白、成员行与按钮间距写固定 px，见学生端样式约定的 #74 例外。
- 隐藏／卸载、切换分区、切换选中队伍与会话统一重置都会关闭确认、丢弃草稿与选择；页面隐藏时停止演示时钟，回到前台重新读取实时会话。

验证：`scripts/profile-team-management.test.mjs` 覆盖队长／成员边界、取消与重复确认、邀请／拒绝／撤销、撤回／接受／拒绝、打开确认后满员／到期／暂停／关闭／解散／角色移除／邀请失效的现场校验、移交后失权与旧确认越权、退出／移除／解散的授权清理、编辑校验与首错、容量与截止边界、取消重开与比赛关联保留、reset 同 ID、会话新队伍、空态与分区清理。`scripts/profile-team-page.test.mjs` 编译真实页面跑生命周期（时钟启停、隐藏清理、卸载后不再响应重置），并挂载真实组件验证按钮可见性与确认、编辑、授权、移交、接受邀请的交互契约。

本地 H5 用真实 Chrome 在 320／375／390／430px 与 1440px 走通「选中队伍 → 编辑 → 关闭招募」与申请分区：无横向滚动（`scrollWidth == clientWidth`），无小于 44px 的按钮，长队名在 320px 正常换行；编辑弹层清空地点后首错提示出现、`aria-invalid=true`、目标字段滚动到弹层可视区顶部，Escape 关闭后焦点回到「编辑招募」。截图与脚本仅保留本地。H5 与 mp-weixin 构建均通过，但微信开发者工具运行、真实 picker／switch 外观与命中范围、系统大字号、安全区、软键盘与 iOS/Android 真机仍交 #85；双端编译通过不代表微信运行或发布完成。本票未触及比赛公开查询，不涉及 API 与数据库。

### Issue #73：个人资料编辑与联系方式授权

`pages/profile/index.vue` 的资料分区通过 `ProfileOverview` 展示旧 Web 的资料卡、七项编辑表单、快捷入口和授权说明，继续复用 `useSessionStore`、`@hehuoda/client-domain/profile` 与 #65 的控件/草稿/受控弹层。不新增资料写 API、浏览器存储或真实联系方式。保存先校验再 trim，技能去重并用顿号连接；失败保留草稿并定位首错，取消、切换分区、页面隐藏和统一重置丢弃草稿。`resetProfile()` 只恢复资料和未授权状态，保留队伍/申请；整组 `reset()` 仍由既有会话入口负责。当前演示用户的队伍成员昵称通过会话 `memberNickname()` 读取最新资料，其他成员保持原名。

联系方式开关使用 uni 原生 `switch` 的 `checked/change`，只更新会话授权；补充 `role/aria-checked/tabindex` 和 Space/Enter 操作，使 H5 自定义宿主也可键盘聚焦、切换。可展示判断仍由共享 `canViewContact()` 执行：所有者授权、队伍未解散、查看者和所有者均为有效成员缺一不可；申请和未确认邀请不建立成员关系，退出/移除/解散后立即失效。页面明确说明这是演示，不收集或显示真实联系方式。

资料卡与快捷入口沿用旧端结构、品牌变量和局部尺寸，H5/微信共用源码；以下差异按已确认的迁移边界保留：

- 导航与内容最大宽度沿用 ADR 0005 和现有页面壳，不恢复旧 Web 侧栏/顶栏。主题的响应式单位会造成各视口少量间距差异。
- 编辑使用 #65 的固定高度、独立滚动弹层，底部固定保存/取消；遮罩不取消，H5 Escape、微信页面隐藏按控件契约取消。旧 Web 的标题栏关闭按钮由底部取消替代。输入/选择在 H5 使用原生 DOM 适配器，在微信使用 uni 输入与 picker；不把 DOM focus、dialog 或滚动锁带入微信公共源码。
- 旧端 checkbox 改为原生 switch，沿主题品牌变量且宿主高度至少 44px（H5 实测 44px）；`color` 与 `change.detail.value` 遵循[官方 switch 契约](https://uniapp.dcloud.io/component/switch)。图标使用 #62 本地字体并显式给定 16/20px 尺寸。微信开关的 CSS 变量颜色、外侧空白的触控命中范围、渲染、辅助技术、键盘与安全区需继续实测。资料区固定 px 的局部复刻例外已登记在学生端样式约定。
- 保留 #72 已交付的只读队伍组件及详情入口，不复制旧 Web 的队伍管理面板；管理和申请分区归 #74。收藏/通知连接现有预留页面；“关于禾伙搭”继续为静态说明，独立功能归 #77。

本地 H5 已在 320/375/390/430px 与旧 Web 相同默认资料对照，另检查 1440px；覆盖长昵称/专业/简介、八项技能、空技能/简介、校验错误弹层与首错焦点、保存取消、跨页昵称、授权切换及刷新恢复。当前资料和授权没有请求加载态，网络错误态不适用；同步保存异常由草稿组件保留输入并提示重试。运行型源码测试覆盖七字段非法输入、重开/规范化保存、资料单独重置、授权双条件及成员失效。本票未执行微信开发者工具人工验收；H5 和双端编译不代表微信运行，iOS/Android 真机、软键盘/浏览器地址栏和安全区等继续交 #85。迁移成本主要是消费现有控件，未增加平台专用业务状态。

### Issue #70：找队友列表与招募筛选

`pages/teams/index.vue` 只消费 #64 的共享会话队伍，不建招募后端接口、不持久化。筛选字段沿用源 `TeamFilters`（`q/type/role/mode/status/competition/page`），`TEAM_PAGE_SIZE=4`；源规则没有学院字段，因此**不使用**学院筛选组件（原 #66 `CollegePicker`，#254 起为 `CompetitionFilterCard` / `CollegeSelectSheet`），也不凭旧 Web 组件依赖新增学院筛选。状态判定复用 `recruitmentStatus`（解散 → 关闭 → 暂停 → 截止 → 满员 → 招募中），比赛报名状态与招募状态分别计算。

`stores/team-list-controller.ts` 持有筛选、页码、演示时钟与关联比赛查询，页面只做渲染与生命周期。分页越界时 `reconcilePage()` 把纠正值**回写** `filters.page`（对应旧 Web `router.replace` 语义），保证进详情携带的页码一定有效；`navigation/team-query.ts` 把 `TeamFilters` 归一为单值 query（`teamRouteQuery` / `parseTeamRouteQuery`），解决 `writeTeamFilters` 返回 `string | string[] | undefined` 与 `openPage` 单值参数不兼容。

关联比赛按五态呈现：`idle`（无条件或隐藏时中断）、`loading`、`ready`、`missing`（404，文案「不存在或已隐藏」，只给清除条件，不提供无意义的重试）、`error`（网络/超时/5xx，展示请求编号并允许重试）。两类失败都不伪造比赛、不阻断列表。请求用代次校验丢弃迟到响应；`cancel()` 只中断在途请求，仅 `loading` 回落 `idle`，已落定状态不被抹掉；页面重新显示时只对 `idle` 补发请求。

导航沿用 #68/#69：H5 与微信都不新增浏览器 History 层，筛选与页码存在页面实例内；进详情/发布用规范 query，`returnToTeams()` 在上一页是列表时 `navigateBack`，空栈时通过 `openTabWithQuery("teams")` 一次性交接，由列表 `onShow` 消费。**H5 地址栏不同步筛选**：实测在已存在的 tab 页上只改 hash query 不会重跑 `onLoad`（uni H5 tab 页实例复用），应用内一律走 Pinia 交接；地址栏可分享/刷新恢复属 #82。

跨端与旧 Web 的可感知差异：`FormPicker` 始终渲染可见标签，旧 Web 手机端为 `sr-only`，按触控可读性取舍；H5 为原生 `select`，微信为 `picker`（弹层），交互形态不同。布局移动优先：搜索行 + 4 个下拉 2 列（≥640px 4 列）、卡片 <900px 单列 ≥900px 双列，页面自身留白写固定 px。重置演示在分页下方，按钮旁**可见**说明「重置会恢复队伍、申请、邀请，以及资料与联系方式授权」，因为 `session.reset()` 同时重置资料与授权，不再只靠 `title` 提示。

已知基线问题（非本票引入）：`base.css` 的 `.hhr-button` / `.hhr-input` 内边距用 rem，而 uni H5 在 768–960px 区间把根字号放大到约 33–38px，共享控件在该区间会变高（按钮 62–70px）。320/375/390/430px 与 1024/1440px 不受影响，旧 Web 无此现象。属 #61 单位策略的跨页影响，需单独决定是否改为 px，本票未改共享样式。

验证：`scripts/team-list.test.mjs` 覆盖固定时钟六态、多条件筛选与排序分页、页码回写与越界往返、比赛五态与取消/迟到响应、时钟幂等、发布后立即可见、重置恢复，并编译真实 SFC 跑生命周期（参数恢复、跳转携带有效页、隐藏中断）。H5 本地用隔离 PostgreSQL + `pnpm --filter @hehuoda/api dev` 验证关联比赛真实查询：存在 → 资料文案、不存在 ID → `missing`、请求中止 → `error` 并可重试恢复；`?competition=` 直接进入时 H5 因 tab 页实例复用需硬刷新才重跑 `onLoad`，属上述地址栏限制。320/375/390/430px 无横向溢出，长标题换行不撑破卡片，第 2 页进详情返回仍第 2 页。截图与脚本仅保留本地。

本票完成 H5 与 mp-weixin 构建、控制器/页面/导航测试；微信开发者工具运行、真实控件与 picker 弹层、请求合法域名、系统大字号、安全区与 iOS/Android 真机仍由 #85 验证，双端编译通过不代表微信运行或发布完成。

### Issue #69：比赛详情、赛段定位与关联招募入口

`apps/uni/src/pages/home/competition.vue` 通过现有 `uni.request` 客户端独立查询 `CompetitionDetail`，不复制列表对象或回退到演示数据。详情控制器在换比赛、隐藏及卸载时取消请求并隔离迟到响应；404、网络/超时/5xx 和加载状态分别呈现，重试前清空旧内容。届次、赛道、赛段、来源、北京时间及日期精度沿共享规则展示，报名与材料截止分别说明。

赛段参数只匹配当前详情中的稳定 ID；渲染节点使用索引生成选择器，在 `onReady` 与 Vue `nextTick` 后调用两端共同的 `uni.pageScrollTo({ selector })`，无效 ID 或平台滚动失败显示反馈并保留完整详情，不调用 DOM `scrollIntoView`。依据：[pageScrollTo 官方参数](https://github.com/dcloudio/unidocs-zh/blob/master/docs/api/ui/scroll.md)，H5 支持 selector，微信要求基础库 2.7.3+；编译及平台替身不能证明微信实际滚动成功，仍交 #85 验证。

列表入口携带清洗后的筛选及页码，显式空 `hosts` 不丢失；正常返回复用首页页面栈，空栈或来源页不是首页时，通过会话内一次性主导航参数交接返回首页。关联招募沿旧端只交接 `competition`，不增加赛段过滤；找队友页当前仅消费比赛条件并显示待开发说明，后续 #70 接入列表时复用 `consumeTabQuery("teams")`。H5/微信共用 `switchTab` 与 Pinia 交接，不新增浏览器 History 层；手工改同页面 hash query、旧地址与刷新兼容仍由 #82 验证。

来源动作集中在 `CompetitionSourceAction.vue`，两处来源展示均复用该组件。目前仅展示真实 URL 和明确禁用的待接入动作；打开/复制留给 #80，收藏留给 #75，不能据此认为外链或收藏已实现。不新增业务术语、后端接口或持久化。

布局对照旧 Web 详情采用固定 px 的字号、卡片留白及网格间距，避免 uni H5 根字号缩放改变视觉；沿现行主题变量，20px 手机水平留白、22px 卡片内边距和至少 44px 主要操作。保留 ADR 0005 已批准的原生导航结构差异，来源动作待接入、无效赛段反馈及空数据文案是本票明确的内容差异。局部单位例外不改变其他页面策略。H5 已以本地公开 API 检查真实详情、404、断网重试、赛段定位及第二页往返；复杂长文本、未知/冲突时间和空数组以契约替身单独验证，四档 320/375/390/430px 与旧 Web 对照，无横向溢出。截图保留本地，不提交 Git。

本票完成 H5 与 mp-weixin 构建、请求/生命周期/导航测试，不代表线上或真机验收。微信开发者工具人工流程本次未执行；真实控件、基础库滚动、请求合法域名、系统大字号、iOS/Android、浏览器地址栏及安全区仍由 #85 验证。可按[历史微信开发者工具人工验收流程（已停用）](pull-requests.md#微信开发者工具人工验收历史归档已停用)按需继续。

### Issue #68：首页比赛发现与真实公开查询

首页 `pages/index/index.vue` 消费 #66 的学院组件、共享领域筛选/北京时间规则和 #63 的 `uni.request` 适配器。`api/competition-client.ts` 负责公开目录与列表契约，`stores/discovery-controller.ts` 负责页面实例内目录复用、筛选重置页码、服务端分页纠正、重试与请求代次隔离。目录 ID/名称/顺序核对通过后才请求比赛；显式空学院传 `hosts=`，失败不降级为静态数据或空结果。目录与筛选不持久化。

`onHide/onUnload` 中取消请求并使旧响应失效，`onShow` 恢复被中断的查询；已完成结果、筛选和页码在首页实例内保留。卡片通过统一导航传递真实比赛 ID 与赛段 ID，详情内容由 #69 交付；浏览器刷新、地址恢复仍由 #82 集成。

按用户确认沿用 ADR 0005 的双端原生导航，保留首页内容中的学院筛选栏和比赛卡片，不恢复旧 Web 全站侧栏。内容使用相同主题、字号和固定 px 留白，宽屏保留 340px 学院栏；卡片标题操作区至少 44px，较旧 Web 单行标题增加触控空间。搜索复用 FormInput，H5 标签与确认键落在真实输入控件上；状态筛选使用现有 FormPicker：H5 为可键盘操作的原生 select，微信为 picker；空字符串是合法的“全部状态”，不插入同值占位选项。请求参数使用 encodeURIComponent 编码，不依赖浏览器 URLSearchParams、Router、DOM 或 AbortController。

H5 浏览器模拟与双端编译分别验收。微信 picker、真实网络/合法域名、键盘、安全区、系统字号与真机行为仍需 #85 独立检查；可按 PR 约定调用微信开发者工具人工验收流程，构建通过不代表已完成运行验收。请求/分页状态适配成本低至中，原生导航的已接受差异见 ADR 0005。

### Issue #67：登录注册表单与未开放服务反馈

本票交付 `pages/auth/login.vue`、`pages/auth/register.vue` 与共用 `components/AuthForm.vue`，规则集中在 `forms/auth-form.ts`（纯函数，`scripts/auth-form.test.mjs` 覆盖校验矩阵与首错顺序）。认证与验证码服务仍未开放：合法提交只提示“认证服务暂未开放”，发送验证码只校验邮箱后提示“验证码服务暂未开放”，不请求接口、不建立会话、不写存储、不生成倒计时。

与旧 Web `AuthView.vue` 的结构差异：**不使用 HTML form 元素**。H5 下 `FormButton` 渲染为 `view[role=button]`，没有原生 submit 语义，提交只绑定在提交按钮 `@click` 与输入框 `confirm`（密码框仅登录、验证码框），显隐与发送验证码在结构上无法触发提交；代价是旧 Web 中“表单内任意 Enter 提交”在只填部分字段时不再触发。`role=status`/`aria-live` 只在 H5 有效，微信读屏另行验证，交 #85。

跨端清空：密码、确认密码与验证码在页面 `onShow` 时清空，邮箱与昵称保留续填；登录/注册互跳沿用 `replacePage`（`redirectTo`），返回不会回到带密码的表单。`redirectTo` 后页面实例会重建，`onShow` 清空主要覆盖切后台回前台与页面栈返回场景，两条路径均已实测。

样式对齐前的注意点：认证页间距必须写固定 px。uni-app H5 按视口缩放根字号（375px 宽时 1rem = 15.36px），rem 会让 20px 留白缩到 19.2px、430px 涨到约 22px，与旧 Web 出现可见差异；此为对照迁移例外，与 #65 表单、#63 健康页一致。320px 下旧 Web 自身横向溢出（`scrollWidth` 320 > 可视 305），新客户端无溢出，属已知有意差异。

适配成本低。H5 五档视口与旧 Web 逐项数值一致（375/390/430/1440），PASS；微信真实键盘类型、验证码输入法行为、读屏反馈与安全区仍交 #85。

### Issue #65：复用表单与受控弹层

本票交付基础组件与完整组件 fixture，业务整页继续归 #67/#71/#72/#73/#74。输入/密码显隐、选择/日期时间、草稿与保存取消接口见[组件契约](../uni-forms.md)。不新增认证、持久化或业务写 API。

H5 采用条件编译的真实输入/选择控件和独立浏览器弹层适配器，补齐标签/错误关联、Tab/Escape、焦点恢复、背景 inert 与 visualViewport；DOM 查询只存在于 H5 适配器。微信使用原生 input/textarea/picker/button、scroll-view、键盘高度监听与页面隐藏取消；不使用浏览器 dialog、body 锁或 HTML form 属性。微信 picker 不支持程序化 focus，首错通过滚动和错误文本定位；微信原生返回会离页并丢弃草稿，不宣称可拦截返回。tab 页面弹层期间暂时隐藏原生 tabBar，关闭时恢复。

日期和时间分别选择，组合无时区的北京时间字符串，再由共享 `deadlineInstant` 严格转为 UTC+8 时间戳；输入原值和密码不做隐式 trim。窄屏下日期时间换行，标题/操作固定、中部滚动，底部保留安全区。弹层内控件须 `adjustPosition=false`，由弹层统一响应键盘高度，避免重复顶起。

适配成本中。H5/微信编译和平台替身测试不能证明微信实际键盘、原生 textarea 层级、控件聚焦、日期面板和 tabBar 运行效果；iOS/Android、移动 Safari 动态地址栏/软键盘、微信真实基础库和安全区仍交 #85。官方依据和本地 fixture 用法见组件契约，后续消费页面须完成自己的整页对照与业务验收。

### Issue #64：共享规则与内存会话入口

纯规则迁入 `packages/client-domain`，公开入口、源规则/测试映射及状态拥有者见[共享包说明](../../packages/client-domain/README.md)。Web 保留 Pinia 4 适配，新客户端通过 `apps/uni/src/stores/session.ts` 的 `useSessionStore()` 使用本应用唯一 Pinia 3；共享包只依赖公开 DTO 类型，uni 不导入旧 Web 源码。资料、队伍/申请/邀请/授权及派生索引在应用内共用，整组 `reset()` 恢复示例并关闭授权，后续收藏/通知可注册重置动作。此处是会话演示，不接真实认证、业务写 API 或存储。

比赛/队伍筛选使用平台无关 query 类型，学院 all、空数组和自选数组仍分别表达；具体路由、业务 ID 冲突校验、原生输入控件留在各应用。北京时间显示改为固定 UTC+8 的 UTC 日期运算，避免 Intl 时区数据依赖，保留既有显示文案与日期/时刻精度；招募截止严格解析 `YYYY-MM-DDTHH:mm`，非法日历日期和恰好到期仍按源规则拒绝。H5 与微信采用同一规则，需在 #85 继续验证目标运行时的 ISO 日期与平台输入值。

`apps/web/src/data/team-clock.ts` 的定时器未进入共享包；业务页迁移时须用 uni 页面的显示/隐藏/卸载生命周期管理时钟，回到前台后重新计算截止状态。当前没有迁移完整业务页面；本票双页同步用本地临时验收页验证，临时页面、截图和脚本不提交。后续页面接入状态与时钟的成本低至中，微信运行、真机控件/键盘/安全区继续交 #85；本地测试或双端编译均不代表发布验收。

2026-10-19 已用微信开发者工具 2.02.2608060、SDK 3.17.4、390×844 模拟屏幕（窗口 390×671）验证两页实际消费同一会话：申请不入队、邀请不占名额、确认只增加一次成员，资料/授权和申请/邀请跨页同步，另一页 reset 后恢复示例并关闭授权；同时核对学院三态、非法日期拒绝及北京时间跨 UTC 日期边界。使用既有本地 AppID，未关闭域名校验，未接业务写 API；检查期间存储键为空，控制台未检出 error。该记录仅证明开发者工具模拟器运行，未验证微信实际客户端、iOS/Android 真机及发布；临时验收页已恢复，截图与结果留本地，完整证据写入 PR。

### Issue #62：统一图标、Logo 与院徽

新客户端已提供 `AppIcon`、`ProjectLogo`、`CollegeEmblem`、`ResourceImage`、`LoadingIndicator`，接口、资源来源、维护边界与预算见[资源契约](../uni-assets.md)。11 个业务名称以本地内嵌字体显示，保留旧端 1.5px Lucide 描边、尺寸和颜色继承；底栏普通/选中状态使用同源 PNG，不依赖图标服务。未知图标显示问号，图片坏路径与缺徽显示可读文字，换源后重试。两端继续共用原生导航，保留 #60 已接受的导航结构差异。

Logo 为完整 160px PNG（40px 组件下 4 倍密度），原始生产图保留在旧端。25 张院徽转为 PNG，保留原始比例、27 个稳定学院 ID、两所缺徽学院和白色图案底色；不依赖本地 WebP 的平台解码差异。新客户端未引入跨应用运行时导入、动态 SVG 或额外生成链，第三方通知同时随静态资源打包。

H5 需检查资源回归页、认证 Logo 和三项底栏的正常/选中状态、错误回退、减少动态效果及缓存后的断网切换；H5 冷启动离线缓存应用壳不在本票范围。微信需在实际基础库与 iOS/Android 上检查 base64 字体、PNG 清晰度、颜色继承、图片错误事件、辅助技术与减少动态效果，转 #85。上传工具主包/分包量测及官方最新限额核验交 #87，目录大小仅作内部预算。两端本地编译与 Vue 宿主替身测试不代表微信运行、真机或发布完成。

### Issue #59：正式工程基础

当前开始逐页迁移，`apps/uni`（`@hehuoda/uni`）与旧 Web 并存；管理端、NestJS/PostgreSQL、采集继续在服务端。本任务建立双端编译、类型检查与最小交互入口，不新增真实认证、业务持久化、消息投递或线上切换。开发/构建、平台配置及锁定版本见[README](../../README.md#uni-app-用户端h5-与-android)。下文旧任务中“尚未建立工程”等描述保留其历史验收边界，不代表当前工程状态。

直接依赖仍为 Vue / runtime-core 3.5.42、Pinia 3.0.4、Tailwind 4.3.3、weapp-tailwindcss 5.6.3；使用已验证的 DCloud 5.24 套件 / Vite 5.2.8。DCloud 内嵌 Vue 3.4.21 是另一层事实，不能将安装版本写成实际运行时版本，也不能将最小交互通过外推为 Vue 3.5 新 API 全部可用。内部 server-renderer 保留 3.4.21，并通过限定到精确 DCloud 包版本的 packageExtensions 使用匹配宿主；不强制替换内部编译器、不隐藏 peer 警告、不修改整仓 node-linker。两端继续分别编译和验证，后续页面按实际 API 需求评估适配。

#### 阶段一 18 项能力与迁移任务映射

以下是已核对源码的迁移边界，表中后续任务并非本工程入口已经交付的业务功能。新客户端不得从 `apps/web/src` 跨应用导入；纯规则、文案、业务类型和适用测试在对应任务内提取复用，页面模板和平台能力单独适配。

| 能力                     | 旧 Web 路由 / 实施入口                                         | 新客户端任务                                       |
| ------------------------ | -------------------------------------------------------------- | -------------------------------------------------- |
| 首页与主导航             | `/home`、`StudentLayout.vue`                                   | #60 导航；#68 首页                                 |
| 比赛筛选与分页           | `/home`、`CompetitionListView.vue`、`competition-discovery.ts` | #68                                                |
| 比赛详情与赛段           | `/home/competitions/:id`、`CompetitionDetailView.vue`          | #69                                                |
| 招募列表                 | `/teams`、`TeamListView.vue`                                   | #70                                                |
| 发布招募与关联比赛       | `/teams/new`、`TeamNewView.vue`、`TeamCompetitionPicker.vue`   | #72                                                |
| 队伍详情、申请与邀请确认 | `/teams/:id`、`TeamDetailView.vue`                             | #71                                                |
| 资料编辑与联系方式授权   | `/profile`、`ProfileView.vue`、`profile-demo.ts`               | #73                                                |
| 队伍管理                 | `/profile?section=teams`、`ProfileTeams.vue`                   | #74                                                |
| 申请邀请处理             | `/profile?section=applications`、`ProfileTeams.vue`            | #74                                                |
| 旧地址重定向             | `/my/teams`、`/my/applications`、`router/index.ts`             | #60 注册映射；#82 H5 深链接与返回                  |
| 收藏                     | `/my/favorites` 当前为占位                                     | #75 直接实现 #33 明确需求，不复制占位页            |
| 站内通知                 | `/notifications` 当前为占位                                    | #76 直接实现 #34 明确需求，不复制占位页            |
| 关于                     | `ProfileView.vue` 中“关于禾伙搭”入口，无独立有效页面           | #77 直接实现 #35 明确需求                          |
| 登录注册及未开放反馈     | `/login`、`/register`、`AuthView.vue`                          | #67 已迁移表单与未开放提示                         |
| 健康查询                 | `/health`、`HealthView.vue`、`api/http.ts`                     | #63 统一请求；#78 公开契约集成                     |
| 失效入口                 | `NotFoundView.vue`、兜底路由                                   | #60；#82                                           |
| 共享控件与资源           | `components/`、`style.css`、`assets/`                          | #61 主题、#62 图像图标、#65 表单弹层、#66 学院选择 |
| 会话重置与计时           | `stores/`、`TeamDemoReset.vue`、`team-clock.ts`                | #64 规则与状态入口；#79 生命周期与统一重置         |

收藏、通知、关于不等待旧 Web #33/#34/#35 的产物。每个页面任务交付自身行为、状态、平台分支及本地 H5 验证；#78/#79 负责集成，不能代替页面任务的功能验收。

本地构建不依赖 #58 的外部账号资源。当前仅验证工程与编译；微信开发者工具实际运行、iOS/Android 真机、合法域名、键盘和安全区域由 #85 集中验证，#86/#88/#89 发布准入仍需独立完成，#90 满足回滚保留条件后退役旧 Web。Vite 5 的上游维护及已公开开发服务器风险见 README，编译通过不等于发布准入通过。

### Issue #61：主题与基础样式

`apps/uni` 已建立独立样式入口：`src/app.css` 只做导入与内容源声明，`src/styles/theme.css` 保存 `--hhr-*` 主题与 Tailwind 4 语义映射，`src/styles/base.css` 保存 `page` 根节点、`.hhr-page` 容器与 `.hhr-*` 组件类。色值、字体与圆角与旧 Web 同源，页面不再维护第二套品牌色；`scripts/style-contract.test.mjs` 校验入口唯一、映射完整、单位策略与 `pages.json` 静态窗口色一致。样式基线页 `pages/style/index`（H5 `/#/pages/style/index`）用于逐项回归。约定详见[学生端全局样式](../../docs/student-ui-style.md#uni-app-用户端样式)。

两端实测确认的单位策略：

- 字号、触控下限、边框、圆角与断点写 px。uni-app H5 运行时按视口宽度设置根字号（1rem ≈ 视口 / 23.4375），字号若写 rem，320px 宽会缩到约 12px，输入框低于 16px 还会触发 iOS 聚焦放大；固定 px 让 H5 与小程序字号同值。
- 间距与宽高继续写 rem，由 weapp-tailwindcss 换算为 rpx；H5 根字号同样随视口缩放，375px 宽时两端都是 1rem = 16px / 32rpx。
- 断点写 px（640 / 768 / 1024），避免 rem 断点经 rpx 换算后失效。

跨端事实与待验证项：

- 禁用态使用 `[disabled]` 与 `.is-disabled`：H5 把 button 渲染成 `uni-button` 自定义元素，`:disabled` 伪类不匹配；两端框架给 `[disabled]` 的灰色底由组件类按变体覆盖。
- 悬停规则只在 `@media (hover: hover)` 内，小程序构建会移除该规则。
- `sm:` 在 H5 输出 `@media (width >= 640px)`，小程序构建改写为 `min-width`；小程序端媒体查询实际生效情况未在开发者工具或真机确认。
- `uni-button` 不带 `tabindex`，H5 键盘无法聚焦按钮；焦点环样式已就绪，页面任务需要时补 `tabindex` / `role`，无障碍完整验收另行安排。
- `env(safe-area-inset-bottom)` 已在容器预留，iOS 真机、微信基础库与系统大字号（含 H5 浏览器字号设置）未验证，转 #85。

本轮证据：H5 生产构建在 320 / 375 / 390 / 430px 逐项读取计算样式（品牌色、字号刻度、按钮正常/禁用/加载/危险、徽标、输入框 16px、44px 触控区、条件类切换、长标题与长按钮换行、无横向溢出）；mp-weixin 构建产物确认 `page` 基础样式、`--text-*` 的 px 值、rem→rpx 换算、`[disabled]` 规则与 `min-width` 媒体查询。浏览器模拟与编译通过不代表微信运行或真机正常。

### Issue #60：导航骨架与旧地址映射

用户端已建立可挂接业务页面的导航骨架，决策与取舍见 [ADR 0005](../adr/0005-uni-navigation-shell.md)。

- 页面注册与标题：`apps/uni/src/pages.json` 注册 12 个页面；`src/navigation/routes.ts` 是路径、标题、主导航类型、旧 Web 来源与开发状态的唯一注册表。`scripts/navigation-contract.test.mjs` 校验两处双向一致、标题同源、`tabBar` 三项与注册表一致、旧路由清单完整。
- 主导航：原生 `tabBar` 三项（首页 / 找队友 / 我的）用 `switchTab`；普通页面用 `navigateTo` / `redirectTo`；`backOrHome()` 在页面栈只有一页时回首页。跳转只经 `src/navigation/navigate.ts`，页面与组件不直接调用 `uni.navigate*`，也不读写 `document.title` 或浏览器 History。
- 旧地址映射：`sourceRoutes` 登记旧 Web 全部路由，`resolveSourceAddress()` 解析静态路径、`:id` 动态段与个人中心分区；未迁移项（`/health`）写明原因。`/my/teams`、`/my/applications` 固定映射到「我的」的队伍/申请分区。
- 个人中心分区：`switchTab` 不支持 query，`openProfileSection(section, query)` 通过一次性 Pinia 状态交接分区与附加参数，旧地址解析结果分别保留 `section` 与 `query`。目标页先在 `onLoad` 解析深链，再消费交接；`onShow` 与后续监听处理已挂载页面，附加参数存入页面 `routeQuery`。字符串数组会复制，消费后清空交接，避免被调用方修改或残留到下一次进入。非法分区回落到资料区并显示提示，`section` 只接受 `teams` / `applications`。
- 参数规则：缺失、空白、重复冲突与非法业务 ID 都有明确提示；业务 ID 允许字母、数字与连字符，最长 64。uni-app H5 会把 `?id=a&id=b` 合并为 `"a,b"` 再交给 `onLoad`（已在本轮 H5 产物实测），因此单值参数按逗号拆分后判定：取值一致接受，不一致判为冲突。参数只用于定位内容，不代表身份或权限。
- 预留页：三个主页、比赛/队伍详情、发布招募、收藏、通知与登录注册先交付“待开发”占位、标题、说明和入口链，页面任务替换内容；认证页只搭品牌布局（`src/layouts/AuthBrandLayout.vue`），表单与未开放反馈留给 #67。
- H5 兜底：启动时检查一次 hash 是否命中注册表，未命中转到 404（`src/navigation/h5-entry.ts`，`#ifdef H5`，小程序产物不含该分支）。
- 两端共用：按用户在本轮审查后的决定，H5 与微信小程序保持相同页面、组件与原生导航实现，接受与旧 Web 顶栏、侧栏、详情页底部导航的差异；本轮修复不新增 H5 专用布局。`scripts/profile-navigation.test.mjs` 执行真实个人中心 setup 并按平台顺序触发替身生命周期，覆盖首次/再次分区交接、附加参数消费和平台导航兜底；它不替代微信开发者工具或真机验证。

#### 源路由映射清单

| 旧 Web 路由              | 新客户端页面                                    | 说明                                      |
| ------------------------ | ----------------------------------------------- | ----------------------------------------- |
| `/`                      | `pages/index/index`                             | 旧入口重定向到首页                        |
| `/home`                  | `pages/index/index`                             | 筛选参数由 #68 在目标页解析               |
| `/home/competitions/:id` | `pages/home/competition`                        | `id` 为稳定业务 ID                        |
| `/teams`                 | `pages/teams/index`                             | 筛选参数由 #70 在目标页解析               |
| `/teams/new`             | `pages/teams/new`                               | #72                                       |
| `/teams/:id`             | `pages/teams/detail`                            | `id` 为稳定业务 ID，详情由 #71            |
| `/my/teams`              | `pages/profile/index`（`section=teams`）        | 旧地址固定映射到队伍分区                  |
| `/my/applications`       | `pages/profile/index`（`section=applications`） | 旧地址固定映射到申请分区                  |
| `/my/favorites`          | `pages/my/favorites`                            | #75                                       |
| `/notifications`         | `pages/notifications/index`                     | #76                                       |
| `/profile`               | `pages/profile/index`                           | `section` 只接受 `teams` / `applications` |
| `/login`、`/register`    | `pages/auth/login`、`pages/auth/register`       | #67                                       |
| `/health`                | 不建页面                                        | 服务端公开接口，由 #63 / #78 接入         |
| 未匹配地址               | `pages/not-found/index`                         | 应用内解析与 H5 未知 hash 入口均转到该页  |

#### 平台差异与待验证项

- 旧 Web 在移动端有顶栏与底部三栏导航，详情页也保留底部导航；新客户端用原生导航栏与 `tabBar` 替代，非 tab 页面不显示底部导航。这是平台导航的标准形态，不能通过自定义布局完全复刻。
- `tabBar` 目前只有文字，没有旧 Web 的图标与浅绿选中块；图标资源、尺寸与选中态属 #62，平台边框与高度不可定制。
- H5 浏览器标签标题为 `navigationBarTitleText`，不再拼接“· 禾伙搭”；统一标题后缀与 pathname 旧地址、刷新、浏览器返回由 #82 验证。
- 个人中心分区在当前会话内保留，再次点击“我的”不会强制回到资料区，与旧 Web 每次进入 `/profile` 重置略有差异。
- 本轮 H5 证据：320 / 375 / 390 / 430px 对照旧 Web 的收藏、通知、登录、注册与 404 页，标题字号 30px / 行高 36px、正文 14px / 行高 28px、面板留白 24px（404 为 22px）、无横向溢出；交互检查覆盖主导航切换、详情入口、空页面栈返回首页、缺失/非法/重复冲突参数、分区深链与非法分区回落、登录注册互跳、H5 未知 hash 兜底。截图与脚本仅保留本地。
- mp-weixin 仅完成编译检查：`app.json` 的 `pages` 与 `tabBar`、页面 WXML、`--window-bottom: 0px` 与 rem→rpx 产物；微信开发者工具运行、真机、键盘、安全区域与系统大字号转 #85。编译通过不能证明平台运行正常。

### Issue #63：统一请求与健康页

- `apps/uni/src/api/http.ts` 使用回调式 `uni.request`，返回 Promise 与 `cancel()`，不复制 Axios、浏览器 AbortController 或 Web 源码。`RequestTask.abort` 与健康控制器的请求代次保护共同处理迟到结果；页面隐藏/卸载时取消，取消不显示业务失败。
- `api/config.ts` 校验 API 基址和 1–60000ms 超时；H5 development 才有默认相对地址及 Vite 开发代理。正式缺地址明确失败，小程序始终需要完整地址。公开配置及端口调整见 README 的「统一请求与健康页」。不增加认证、会话或自动重试写操作。
- `pages/health/index.vue` 与导航注册表接入独立健康页，取代 #60 将 `/health` 标记为不建页面的预留说明；同源码面向 H5 与 mp-weixin。H5 原生导航栏按 ADR 0005 保留，因此可用视口与旧 Web 有差异；页内延续旧版的 576px 容器、20/48px 留白、24px 面板、18px 圆角、字体与控件。页脚改为进程存活说明，避免将健康结果解释为数据库或业务就绪。
- 请求 ID 使用可换行 `text`，加载使用已有 CSS `LoadingIndicator`，Logo 使用已有 `ProjectLogo`；未引入 DOM 控件、动态 SVG、浏览器 History 或新的运行器。`overflow-wrap:anywhere` 在 H5 和微信开发者工具中已验证，真机长文本及系统字号仍需 #85 确认。
- 已完成本地 H5 健康成功、停止 API 后失败、重启后手动重试恢复；健康不访问数据库，因此本票验证未启动或修改 PostgreSQL。平台替身覆盖非 2xx、缺失/畸形响应、超时、断网、取消与 A/B 竞态；两端编译独立于真实微信网络验收。
- 2026-10-19 微信开发者工具 2.02.2608060、基础库 3.17.4、iPhone 12/13 (Pro) 模拟器（屏幕 390×844，可用窗口 390×671）：使用既有本地 AppID，`urlCheck=true`，开发地址显式配置为本机 API，真实 `GET /api/v1/health` 返回 200 与请求 ID；刷新更新 ID，停止本任务 API 后显示离线/重试，重启后实际点击恢复在线。未改生产配置或数据库，本地 HTTP 成功不代表生产 HTTPS/合法域名验证完成。
- 同一微信模拟器的平台替身验证：`success` 返回 500 时展示失败与 `wechat-http-500`；延迟请求下连续点击仅发 1 次并禁用按钮；导航离开再返回触发第二次查询，第一条响应延迟 45 秒返回后仍显示 `lifecycle-2`；220 字符长 ID 分行、按钮高 44px 且仍可触达。已恢复真实 `wx.request` 并复查成功；截图及验收产物仅保留本地，PR 记录证据。
- 真实微信生产合法域名、HTTPS、设备网络、原生可访问性、键盘/地址栏、安全区及 iOS/Android 真机仍交 #58/#85；模拟器生命周期通过不等于真机后台网络中断已验证。

### 官方通知增量恢复修复

预算分配、日期窗口、定时续跑链与列表条目诊断均在后端执行，本次不新增用户端 API 或浏览器能力。用户端继续读取已发布比赛；官网外链适配边界已按 ADR 0011 与上方现行待办收口。

#### 历史参考：官方依据与早先 Web 对比（2026-10）

Issue #23 的官网采集、HTML 适配、Node HTTPS、数据库锁、CLI 与定时任务均在服务端执行，迁移成本低，公开 DTO 不变。H5 继续核对 API 地址、代理/CORS、官网外链与复制回退；微信小程序需以 `uni.request` 配置 API 合法请求域名，以 `uni.setClipboardData` 提供复制，官方原文使用 `web-view` 前核实对应学院业务域名。不能在小程序客户端搬用 Node HTTPS 或浏览器 DOM 解析器，也不能把后端可访问官网当作 web-view 可打开的证据。采用服务端保留采集、客户端复用公开查询的方案；本任务未进行 uni-app 编译、微信基础库或真机验证，外链限制仍按已有官方依据及目标端实测处理。

依据截至 2026-10-03 查阅的官方文档：[Vue3 平台差异](https://uniapp.dcloud.net.cn/tutorial/vue3-basics.html)、[image 图片与平台差异](https://uniapp.dcloud.io/component/image.html)、[SelectorQuery](https://uniapp.dcloud.net.cn/api/ui/nodes-info.html)。Vue 支持差异不等同于 Web DOM 可用；SelectorQuery 提供节点信息而非浏览器 focus 的等价替代。image 文档说明小程序 SVG 仅支持网络地址，因此本地 PNG 是迁移候选，不把本地 SVG 当作已验证的方案。

[Lucide Vue 文档](https://lucide.dev/guide/vue)说明 Vue 组件渲染 SVG 与静态按需导入；这是 Web 渲染依据，不是微信小程序支持声明。CSS 和安全区域表中内容是适配调查项，须在项目最终选择的编译器、基础库与设备上验证后更新状态。

### Issue #12 新增适配点

| 位置 / 能力                                                                        | H5 影响                                                          | 微信小程序影响与适配路径                                                                                                   | 成本 |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---- |
| competition-discovery.ts 与 router/index.ts 的 query、replace、History 和赛段 hash | 回归 URL 规范化、刷新、前进后退、详情返回和锚点；保留无关参数    | 转换为平台路由参数、页面状态与返回恢复；以赛段 ID 定位平台节点                                                             | 中   |
| CompetitionListView 的 search、select、form 和 live region                         | 当前浏览器原生控件；迁移后重新检查键盘、标签、焦点及选项         | 改用 input、picker、button 等平台组件；独立验证筛选交互与可访问反馈                                                        | 中   |
| CompetitionDetailView 的外链和 navigator.clipboard                                 | 官网页面可新窗口打开；剪贴板受浏览器权限影响，已提供手动复制回退 | 使用 uni.setClipboardData，并按官方要求核对小程序隐私保护指引配置；web-view 需配置业务域名，不能假设各学院官网均可直接打开 | 中   |
| competition-discovery.ts 的 Intl.DateTimeFormat / Asia/Shanghai                    | 当前浏览器按北京时间格式化，跨 UTC 边界测试覆盖                  | 核对目标运行时 Intl 与时区支持，必要时改成统一北京时间格式函数                                                             | 低   |

后续比赛数据请求以 [uni.request](https://zh.uniapp.dcloud.io/api/request/request) 适配，微信小程序需配置 request 合法服务器域名；Issue #22 已通过 JSON GET 接入比赛 API；迁移时需要适配请求入口。官网原文适配依据 [web-view](https://uniapp.dcloud.io/component/web-view.html)，复制候选依据 [uni.setClipboardData](https://uniapp.dcloud.io/api/system/clipboard)。上述均为迁移登记，尚未建立 uni-app 工程，Web 验收不证明小程序兼容。

### Issue #22 新增适配点

当前采用 Axios + AbortController 取消请求，并用 watch 清理回调忽略迟到响应。H5 核对同源代理/CORS与绝对API地址；微信小程序改用 uni.request 的 RequestTask.abort 并保留请求有效性检查，配置 request 合法服务器域名，成本中。新契约的时间精度与 evaluatedAt 可复用；日期格式化继续独立验证目标运行时。页码响应纠正采用 Vue Router replace，详情数据到达后用 DOM 节点定位赛段；小程序需改为平台导航与 SelectorQuery/pageScrollTo，成本中。官方外链和复制遵循已有适配项，不能假设学校各子域均可通过 web-view 打开。依据已有 uni.request/web-view 官方链接，尚未进行 H5 或微信小程序编译/运行验证。

### Issue #13 新增适配点

- 筛选 query、History、replace 与详情返回：H5 回归刷新、前进后退与 URL 规范化；微信小程序改用平台页面参数与返回恢复，成本中。
- 原生 form/input/select/textarea、datetime-local、字段焦点及 scrollIntoView：H5 回归键盘、表单标签与北京时间输入；微信小程序换为 input、textarea、picker、button，焦点与错误定位通过目标端能力处理，日期和时间分别选择并明确 UTC+8，成本中。依据：[picker 官方文档](https://uniapp.dcloud.net.cn/component/picker.html)。
- 原生 dialog、showModal、Tab 循环、Escape 与焦点恢复：当前仅验证 Web；H5 迁移后重新验证，微信小程序使用平台弹层并独立验证关闭、滚动、焦点与可访问反馈，成本中。
- 比赛关联 Axios/AbortController 与请求序号：H5 验证 CORS、请求取消和迟到响应；微信小程序改为 uni.request/RequestTask.abort、配置合法请求域名并保留有效性检查，成本中。依据：[uni.request 官方文档](https://uniapp.dcloud.net.cn/api/request/request.html)。
- Pinia 会话内演示状态、setInterval 与 Intl/Asia/Shanghai：目标端保留“刷新或重置恢复”语义，页生命周期清理计时器，统一北京时间解析/格式化并验证运行时支持，成本低至中。普通项目不依赖比赛目录请求成功。
- Tailwind 的响应式 grid、wrap-anywhere、dialog backdrop、100dvh 与底部安全区域：H5 和微信小程序分别编译、真机验证布局和滚动，按目标端替换不支持的选择器、变量或视口单位，成本中。

本次 375px、390px、1440px 的浏览器验证只证明 Web 表现；尚未建立 uni-app 工程或完成微信小程序验收。

### Issue #29 状态反馈与目录复用

列表仅在当前页面实例内复用已成功校验的学院目录，不写入持久化缓存；页面卸载后重新校验。加载与失败时不展示未知计数，未选择学院和来源日期为空分别提供明确文案。上述状态逻辑与 JSON 契约可复用，迁移成本低。

H5 迁移后回归页面生命周期、筛选状态恢复和反馈布局；微信小程序保留目录失败重试、不一致报错及迟到响应防护，将 AbortController 替换为 uni.request 的 RequestTask.abort，并使用平台页面参数恢复筛选。原生控件、aria-live 与 Intl/Asia/Shanghai 沿用已有适配项，目标端分别验证，成本低至中。本次 Web 测试与浏览器检查不证明微信小程序兼容。

### Issue #14：个人中心

当前使用 Vue/Pinia 会话示例、现有学院稳定 ID 本地目录、原生 input/select/textarea/checkbox 与 Vue Router query。不调用学院接口或写 API。H5 迁移需回归标签、错误提示、DOM 聚焦/返回焦点、query/History、Tailwind 响应式布局和 env 安全区域；微信小程序使用平台表单组件、页面参数与支持的图标资源，DOM 焦点 API 需替换为平台 focus 状态，独立验证导航遮挡和错误可见性。资料校验与状态模型可复用，预计成本中；Web 验证不能证明小程序兼容。授权 UI 仅演示，不替代服务端有效成员关系与所有者授权校验。

个人中心样式调整沿用静态列表和网格，未引入新浏览器 API。队伍图标统一使用 Lucide Handshake，新增 Leaf、BookOpen、ShieldCheck、Pencil 均静态导入；H5 需验证图标渲染，微信小程序应替换为支持的 SVG 图片或平台图标资源，不能直接依赖 Vue 动态 SVG 组件。

2026-10-09 资料与招募表单已移除学习时长输入与校验，个人中心保留七项资料；此变更减少跨端表单适配字段，不新增平台 API。静态队伍/申请样式未实现成员管理与邀请确认，后续 #15 仍需独立验证跨页面状态与授权展示清理。

### Issue #15：队伍管理与申请邀请

采用共享 Pinia 会话演示，申请、邀请和成员分别维护；名额、截止、角色和授权校验可复用。仅 Web 前端示例，不新增业务写 API、认证或服务器事务及并发保障。个人中心使用内嵌管理面板和原生 dialog；旧 URL 以 Vue Router redirect 保留 query/hash，成员变化通过派生状态即时隐藏联系方式示例。

H5 迁移后回归分区参数、History/刷新、dialog 的 showModal/cancel、Tab 循环与 DOM 焦点恢复、datetime-local 的北京时间输入、Tailwind 样式与底部安全区域。微信小程序使用平台页面参数与导航、平台弹层/input/textarea/picker 和支持的图标资源，DOM focus、HTMLDialogElement 与浏览器 History 均须替换，逐端独立验收；截止仍按北京时间解析，邀请确认规则与授权条件保留。预计成本中，依据沿用前文官方 picker、Vue3 平台差异与请求适配文档；本次未建立 uni-app 工程或进行微信小程序编译/真机验证。

### 用户端手机样式优化

手机端样式优化统一可编辑字段为 16px，放大独立操作点击区，并调整 320px 的学院网格和个人入口布局。`ProfileTeamDialog` 沿用资料编辑的固定标题/操作区与内部滚动，保存按钮通过 HTML `form` 属性关联中间表单。H5 需回归 Safari 字段聚焦、真实键盘与地址栏变化、安全区和表单提交；微信小程序采用平台弹层、scroll-view、picker 与组件事件，将外置提交按钮改为显式提交事件，不依赖 HTML form 关联。颜色及字号调整迁移成本低，弹窗和表单交互适配成本中；浏览器窄屏模拟不能替代目标端编译和真机验收。

### Issue #32：资料编辑弹窗

`ProfileView.vue` 使用原生 `dialog/showModal/cancel`、DOM focus 与 Tab 循环、`document.body.style.overflow` 背景滚动锁；固定标题和操作区，表单内部滚动，使用 `100dvh` 与底部安全区域。草稿、七项资料校验和 Pinia 会话状态可复用，未新增写 API 或持久化。

H5 迁移后需回归模态隔离、遮罩不关闭、Escape 丢弃草稿、焦点回返、软键盘与长表单滚动。微信小程序改用平台弹层、表单 focus 状态和 scroll-view，替换 DOM 焦点与 body 滚动锁，并验证平台背景滚动隔离与安全区域。官方 [Vue3 平台差异](https://uniapp.dcloud.net.cn/tutorial/vue3-api.html)说明非 H5 的 ref 不能取得内置组件实例，不能直接沿用 HTMLDialogElement 或 HTMLElement 操作。预计适配成本中；当前浏览器验收仅证明 Web 行为，H5 迁移和微信小程序编译/真机验收仍待执行。

### Issue #72：发布招募与比赛赛道选择

- `pages/teams/new.vue`、`stores/team-publish-controller.ts` 复用跨端表单、请求和 `useSessionStore.publish`；不跨应用导入 Web。真实比赛只从公开搜索与详情接口读取，选择时校验返回 ID，切换立即清除旧赛道，请求代次阻止迟到结果回填。比赛类型必须关联有效详情，赛道可选且须属于当前比赛；普通项目不等待搜索成功。共享 `validateDraft` 补齐比赛必选规则，旧 Web 同步显示其字段错误。
- `FormInput`、`FormPicker`、`FormDateTime` 分别消费 #65 的 H5 原生控件适配器／微信原生 input、textarea、picker；H5 日期时间从单一 datetime-local 改为两次选择，同样组合为无时区字符串并按 UTC+8 严格解析，不按设备时区解释。赛道官方报名时间独立展示，不自动填为招募截止。角色采用勾选外观的 `FormButton`，同源码支持 H5 Enter/Space 和微信触控，保持至少 44px 操作区。
- 字段错误由 `uni.pageScrollTo({selector})` 滚到页面字段容器；H5 同时通过现有组件 focus 聚焦，微信 picker 没有程序化 focus，采用滚动和明确文本。官方支持范围见 [pageScrollTo](https://uniapp.dcloud.net.cn/api/ui/scroll)；真实键盘与滚动位置仍需目标端验收。失败保留草稿，重复提交使用动作锁和已发布 ID 双重保护。成功用 redirectTo 替换发布页并保留列表筛选，若导航异常仍有查看已发布队伍入口，不再建队。
- onHide 取消请求／待执行发布，onShow 恢复未完成查询；onUnload 和组件卸载清理请求及会话重置监听。临时隐藏保留本页草稿，卸载后不持久化；统一重置清空草稿，迟到响应不恢复数据。浏览器 History／DOM focus／AbortController 不进入页面业务逻辑，原生导航和旧 Web 侧栏差异沿 ADR 0005。
- 用户确认本票补齐 `ProfileTeamsReadOnly`：个人中心仅展示自己的队伍、带领／加入数量、成员人数和详情入口，从同一 session 派生；完整管理和申请处理仍归 #74。发布、列表、详情与个人中心不保存第二份队伍数据。无真实登录、业务写接口、存储或官方报名。
- 样式沿旧 Web 的面板、三段表单、字号、留白与主题，固定 px 的局部依据见样式约定。320px 修正旧端最小宽度引起的溢出；日期控件分列／窄屏换行和勾选按钮属于必要平台适配。H5 浏览器模拟覆盖 320／375／390／430px 和 1440px；检查初始／空搜索／失败／字段错误、长比赛名、触控下限和跨页发布计数。比赛选择成功使用遵守现有 HTTP 契约的请求替身，API 不可用时另外验证普通项目仍可发布；没有把替身当作真实服务或生产证据。维护型测试覆盖边界、竞态、取消、草稿、导航和会话同步；截图及临时结果仅留本地。
- 本次未执行微信开发者工具人工验收；H5／mp-weixin 构建与替身测试不证明微信真实运行。微信 picker／textarea、软键盘、安全区、返回／后台恢复、合法请求域名、系统字号及 iOS／Android 真机仍交 #85。采用已有 #63／#65 平台入口，迁移维护成本低至中，无新增框架或平台依赖。

### Issue #71：队伍详情与申请邀请交互

- `apps/uni/src/pages/teams/detail.vue` 复用 `useSessionStore` 与共享领域动作，不导入旧 Web。申请、撤回、接受／拒绝邀请在详情内提供入口；完整个人中心管理仍归 #74。申请和待确认邀请不增员，确认提交时再次校验有效邀请、成员、名额、截止、招募状态及角色需求。确认记录在弹层打开时固定，重置或替换记录后不能操作新对象。
- 使用现有 `FormDialog`、`FormPicker`、`FormInput` 和 `FormButton` 替换旧 Web 的 HTML dialog/select/textarea；沿用 H5 焦点约束及 Escape 关闭、微信 picker/textarea 与键盘高度适配。详情弹层限宽 512px，表单／确认弹层分别限高 560／260px，受可用视口继续缩小，操作区固定、正文内部滚动。这是复用跨端表单基础设施的必要布局调整，未复制浏览器 DOM 到页面。
- 页面业务内容沿旧 Web 的 20px 手机侧边距、22px 面板留白、18px 圆角、30/36px 标题字号／行高和 20px 卡片间距；操作按钮随内容宽度并保持至少 44px 高。原生导航栏、桌面不带旧侧栏等差异沿 ADR 0005。联系方式继续不在公开详情展示；举报只反馈演示结果。详情没有网络加载态，空／错误状态为非法参数、未知／解散／刷新后丢失的会话队伍及动作失败，不制造请求假状态。
- 页面显示时刷新演示时钟并启动单一定时器，隐藏／卸载时停止时钟并清除弹层草稿；返回列表携带既有筛选与页码。普通页面跳转保留同一 Pinia 会话，刷新／冷启动恢复示例，不写存储或业务接口。后续个人中心应消费同一个 session，不能另建成员或申请副本。
- 本地 H5 浏览器模拟覆盖 320／375／390／430px、长文本、举报首错与 500 字说明、申请／撤回不增员、邀请确认增员一次，以及打开确认后条件变化的失败反馈；320×360 缩小视口操作仍可触达。边界数据是本地会话替身，不是真实服务。构建与既有领域单测另行记录，不能据此认定微信运行通过。
- 本次未执行微信开发者工具人工验收。微信真实控件、滚动隔离、键盘、原生返回／后台切换、安全区、系统字号及 iOS／Android 真机交 #85；H5 缩小视口不代替真实软键盘。跨端适配成本低至中，沿 #65 的平台分支维护，无新增账号、持久化、消息投递或服务端业务。

### Issue #78：公开查询与契约联调

- 健康、学院、比赛列表／详情，以及招募比赛选择、收藏引用查询共同使用 `api/client.ts` 的请求实例。H5 与 mp-weixin 沿同一 `uni.request` 回调入口，按 `statusCode` 处理非 2xx，保留错误 `code/message/requestId/details`；页面统一映射 400、404、429、5xx 的安全反馈。429 是客户端防御分支，不表示后端已经启用限流。
- 参数编码继续使用 `encodeURIComponent`；页面规则保留 `hosts=` 与 `hosts=all` 的区别、自选学院去重优先、关键词清洗及每页四条。直接 HTTP 请求的重复单值参数、超长关键词和非法数值由真实服务返回 400，不以客户端清洗测试替代服务端契约验证。OpenAPI 与生成类型未修改。
- 按 [uni.request 官方文档](https://uniapp.dcloud.net.cn/api/request/request.html) 的 `success.statusCode`、`timeout` 和 `RequestTask.abort()` 处理传输；取消先结算，再调用 abort，并保留控制器代次检查。H5 使用同源代理；小程序须配置完整 HTTPS API 地址及合法请求域名。平台替身可验证取消不回调、迟到响应、断网和超时，无法证明微信实际网络或后台切换行为，剩余实网与真机验收交 #85，适配成本低至中。
- 招募比赛选择补充错误请求编号并允许长编号换行；H5 手机四档检查覆盖真实空结果／隐藏资源 404 和受控 429／503／断网及重试。新旧页面正常态以同一隔离真实 API 数据对照，原生导航差异沿 ADR 0005；桌面首页标题行高恢复为旧 Web 的 36px。收藏为会话演示，详情引用查询走真实接口。
- 当前成功的学院／比赛列表／详情响应没有公开 `requestId` 字段或响应头；健康与错误体携带请求编号。联调在本地服务包装器记录服务端请求编号，不新增后端字段、响应头或追踪接口。证据及临时包装器只保留本地。
- H5 直接改写已挂载页面的 hash 查询参数可能复用旧页面实例，不能把这种操作当作平台 `navigateTo` 验收；浏览器地址变化、刷新与返回兼容由 #82 继续核验。本票不增加 H5 专用路由层，也不以 H5 成功推断小程序兼容。

### Issue #253：比赛详情重构

- H5 顶栏触发系统分享。取消、拒绝或接口不可用时尝试复制当前详情链接，再提供手动复制。官方通知使用真实外链，在新窗口打开。Android 顶栏走 `uni.setClipboardData`，复制可在浏览器访问的公开详情链接，官方通知沿用 `source-webview` 承载页。
- [ ] 使用签名 APK 在 Android 真机核对原生右侧分享按钮、`onNavigationBarButtonTap` 回调、剪贴板结果及失败反馈。复制链接应能从外部浏览器打开同一比赛和指定赛段。
- [ ] 真机从比赛概要、赛段原文和固定报名栏进入 `source-webview`，验证内嵌 `<web-view>` 打开官方通知、原生顶栏返回与硬件返回顺序。核对手势导航安全区与底栏末尾留白、长文本断行、系统减少动态效果设置。
- 详情与发现页间距依据 [ADR 0013](../adr/0013-competition-detail-typography-and-spacing.md)；Android 页面继续复用 `useAndroidBack` 和 `useSafeAreaStyle`，无新增原生模块。

### Issue #254：首页紧凑学院筛选与届次聚合列表

- 首页改为单栏限宽 480px 的统一筛选大卡（`CompetitionFilterCard`：横滑院徽轨 + 柔化内联搜索 + 状态胶囊）、底部四列学院多选面板（`CollegeSelectSheet`）和按比赛届次聚合的卡片列表（`CompetitionEditionCard`），移除旧 `CollegePicker`。列表接入 #251 的 `GET /competitions/grouped`，客户端以 `isGroupedCompetitionList` 校验分组结构、代表状态、计数与分页；每页按届次固定 4 条，筛选变更回第 1 页。
- 横滑轨使用 `<scroll-view scroll-x>` 并声明 `touch-action: pan-y`，右缘 24px 渐隐遮罩在 `scrolltolower` 时淡出、回滚后恢复；搜索输入以 280ms 防抖提交，监听 `compositionstart/end` 并忽略 `isComposing` / `keyCode 229` 的回车。底部面板通过 `dialogStack` 注册并复用 H5 `attachH5Dialog`（`inert` 隔离与焦点托管），面板内 `overscroll-behavior: contain`，不修改 `html` / `body`；关闭、遮罩与硬件返回只关闭不提交草稿。
- H5 浏览器实测（本地真实后端，320×568 / 375×667 / 390×844 / 430×932）：四档 `scrollWidth === innerWidth` 且无可见元素越界；375×667 首张卡片底边 607px 位于 tabBar（617px）之上；「全部」与学院项等高同基线（64px），简称无折行；学院单选 / 多选 / 取消与「全部」正确同步地址栏（含 `%2C`）并刷新列表；面板草稿独立、全选 / 重置 / 确定、本地搜索与无匹配提示正确；防抖、IME 选词期不提交、回车立即提交、状态胶囊、翻页与筛选回第 1 页、空态（未选学院 / 无匹配）、请求失败与重试、卡片主体与赛段胶囊跳转、返回与刷新恢复均通过。截图与测量结果保留在本地 `apps/uni/dist/verify/issue254`，不提交。
- 触控区实测（H5，375×667，`elementFromPoint` 逐行扫描）：分页、重试与面板内按钮 44px；筛选卡入口与搜索按钮经 `::after` 扩展后 42 / 45px；状态胶囊 35–38px（受横滑 `scroll-view` 下方裁切）；赛段胶囊伪元素上下各扩 3px，与 6px 行距恰好衔接，实测两行之间无交叉覆盖，点下一行胶囊命中自身 `stageId`。取舍见[样式例外](../student-ui-style.md)。输入框字号 16px 避免 iOS 聚焦放大，焦点轮廓统一 3px `--hhr-color-focus`。
- 搜索防抖加外部同步：`createSearchScheduler` 新增 `sync(value)`，页面级重置、地址回填与返回恢复时只记录新值并丢弃待执行的防抖；组件自身输入的回写不进入该路径。实测输入新词后 280ms 内点「重置」不再出现 带旧关键词的请求。
- `CollegeSelectSheet` 沿用 `FormDialog` 的弹层约定并补齐 App-Plus 分支：`uni.getWindowInfo()` 取 `windowHeight` 作为可视高度、`uni.onWindowResize` 重算（软键盘弹出时保持操作区可见），关闭或卸载时 `uni.offWindowResize` 释放；不再单独抬高层级，沿用基类 `z-index: 999`，H5 实测仍绘制在 tabBar 之上且可命中。
- 弹层滚动区踩到 uni H5 `scroll-view` 的实现细节：内层 `.uni-scroll-view` 的高度跟随内容并继承外层 `max-height`，只用 `max-height: 52vh` 会让学院网格溢出到「重置 / 确定」之下（320×568 实测 `elementFromPoint` 在操作条位置命中 `sheet__grid`）。现改为外层固定可视高度（`52vh`，且不超过 `calc(82vh - 206px)`）、`overflow: hidden`，内层绝对定位贴满并自行滚动；四档宽度实测网格未越界且最后一行可滚到可见。
- `pnpm --filter @hehuoda/uni build:app`（`VITE_API_BASE_URL` 显式为完整 HTTPS）资源编译通过；未生成签名 APK。
- [ ] Android 真机核对横滑轨与页面纵向滚动不冲突、右缘渐隐在 `scrolltolower` 的显隐时机，以及软键盘顶起时底部面板的操作区可见。
- [ ] Android 真机核对硬件返回键优先关闭学院面板（`dialogStack`），且不提交未确认草稿。

### Issue #76：会话内站内通知

- `apps/uni/src/stores/notification-session.ts` 负责纯 TypeScript 通知事件映射、邀请有效性观察、去重、筛选与已读；`session.ts` 在共享动作前后记录转换元数据，不新增业务集合或后端投递。应用启动初始化会话，首次进入通知页前的成功动作也会保留通知。统一 reset 清通知与定位意图，资料单独重置不清消息。
- 通知页、个人中心与队伍详情在 onShow 同步邀请有效性、前台每秒复核截止，onHide/onUnload 清理本地计时；不执行后台保活或网络轮询。截止/暂停等只生成观察提醒，不改申请/邀请状态；恢复后再次不可用也不为同一邀请重复提醒。微信后台计时不保证，返回前台才补做校验。
- 个人中心使用 ADR 0005 的 `openProfileSection` 一次性交接，携带稳定 teamId/recordId、可选 invitationId 和会话代次；跳转前与目标消费时分别校验角色/归属/邀请条件。平台锚点仅作展示定位，业务身份仍使用稳定 ID；通过 `uni.pageScrollTo({ selector })` 展开后滚动并短暂高亮，不使用 DOM focus、浏览器 History 或 HTML。滚动失败保留已展开内容并显示反馈；主导航及回退导航均失败时清定位意图并在通知页反馈。
- 通知正文使用 text 插值，阅读全文与资源跳转不隐式标记已读；全部已读覆盖筛选外消息。H5 与 mp-weixin 共用列表及 FormButton 平台分支，沿共享语义字号/间距和主题色；布局支持长文本和按钮换行。无通知请求加载态，失败态覆盖资源失效和导航失败。
- 本地可验证事件/时钟注入、双端组件与生命周期替身、H5 手机布局及双端编译；微信实际 selector 滚动、原生按钮、页面栈/返回、后台恢复、安全区和系统大字号仍需 #85 的模拟器/真机验收。适配成本低至中，H5 或编译成功不能替代这些验证。

### Issue #79：应用生命周期与统一会话重置

- `App.vue` 用应用级 `onShow/onHide` 更新前后台状态，回前台先同步邀请有效性观察。页面经 `lifecycle/use-page-lifecycle.ts` 同时检查应用前台与页面显示；隐藏、后台、卸页和 Vue scope 销毁时释放所属请求、计时器与定位操作，再显示仅恢复一次。首次显示前卸页也取消 `onLoad` 已发出的请求。不使用后台保活或浏览器专用生命周期替代小程序实现。依据 [应用生命周期](https://uniapp.dcloud.net.cn/collocation/App) 与 [页面生命周期](https://uniapp.dcloud.net.cn/tutorial/page)。
- 统一 `session.reset` 先递增唯一的 `sessionRevision`，清除个人中心及首页／队伍的一次性导航，再调用页面清理器使旧请求、确认、草稿与异步定位失效，最后恢复原有会话拥有者的示例并清空收藏／会话事件。导航失败回调和发布后跳转同样检查该代次；`resetProfile` 仍只影响资料与授权。普通导航、页面保留与短后台保留内存，整页刷新／进程冷启动重建 Pinia，不引入持久化或真实认证。
- 两端共用同一生命周期入口与现有请求取消适配器，工程适配成本低。H5 `visibilitychange` 事件注入、平台生命周期替身及双端编译分别记录；浏览器合成前后台事件不等于真实系统后台。微信页面栈保留、实际应用前后台顺序、键盘监听释放、安全区及 iOS／Android 真机仍交 #85，按需执行微信开发者工具人工验收。

### Issue #82：H5 旧地址与浏览器历史

- `navigation/h5-address.ts` 复用 `sourceRoutes` 和共享筛选规则；启动前 `h5-entry.ts` 用 replaceState 把旧 pathname、query、详情稳定 ID 和赛段 fragment 转成 uni hash 页面。关于页 `/about` 是需求预留别名。Nginx 只回退静态 HTML，API 和缺失资源独立处理；移除临时 njs 业务路由表，客户端不依赖旧 Web 服务。
- `h5-router.ts` 仅装饰 uni 的既有 router；`use-h5-query.ts` 同步列表与个人中心当前参数，筛选／页码／分区替换当前历史项，详情导航仍新增历史项并沿 uni 恢复滚动。DCloud 当前 H5 会在显式导航中再次编码、在 onLoad 再次解码；适配器只修正本次显式导航，页面从原地址解析一次，避免百分号和编码 ID 被重复处理。合法附加参数和通知稳定 ID 保留，定位仍由原有控制器校验。
- 依据 [manifest H5 路由配置](https://uniapp.dcloud.net.cn/collocation/manifest.html)、[页面导航 API](https://uniapp.dcloud.net.cn/api/router.html) 和 [Vue Router 导航守卫](https://router.vuejs.org/guide/advanced/navigation-guards.html)；启动时序与再编码行为还结合锁定 DCloud 运行时代码和本地浏览器验证。浏览器 API 均在 H5 编译分支内；微信继续使用 switchTab、页面栈、原生标题和一次性 Pinia 交接，H5 成功不推断微信运行兼容。维护成本中等，后续升级 DCloud 时须重跑地址、显式导航、前进后退与通知定位回归。
- 本地静态预览提供 `preview:h5`，只托管 uni 产物、不代理 API；真实公开 API／PostgreSQL、微信页面栈、应用前后台、设备滚动与安全区验证须分别记录。微信开发者工具可按 PR 指引人工验收，模拟器及真机剩余范围交 #85，生产部署与回滚交 #88。

### Issue #132：微信一键登录与真实账号状态

- 平台分支：小程序登录页挂 `components/WechatLoginPanel.vue`（微信一键登录），H5 继续挂 `AuthForm` 并保留“账号服务暂未开放”反馈；注册页在小程序 `onLoad` 自动 `redirectTo` 统一登录页，H5 保留原注册表单。H5 不调用 `uni.login`、不建立登录态、不保存凭据，公开浏览与演示不受影响。
- 凭据边界：访问凭据只在内存（`src/auth/auth-session.ts`）；刷新凭据只写小程序存储（键 `hehuoda.auth.refresh`，`src/auth/platform-storage.ts` 按 `uniPlatform` 选择实现，H5 为空实现）；冷启动只凭刷新凭据恢复，`App.vue` 在 `onLaunch` 触发、`onShow` 检查会话绝对到期。不持久化微信 code、学校凭据或访问凭据。
- 请求层：`api/http.ts` 只对“已带凭据且被明确拒绝”的 401 刷新并重发一次，并发 401 共享同一次刷新；无凭据的 401（登录码无效）、网络超时与结果不明的写请求都不重放；等待刷新期间取消仍按 `cancelled` 结算。刷新失败或旧刷新凭据被判重放时清本地并要求重新微信登录，不循环提交旧凭据。
- 跨端契约差异：`wx.request` 的 method 不接受 PATCH（H5 与小程序共用 `uni.request` 类型），后端因此在 #131 的 `PATCH /auth/me` 之外补 `POST /auth/me` 别名，客户端只用 GET/POST；OpenAPI 与生成类型同步，未手写第二套类型。
- 认证代次：登录成功、退出、账号受限（401/403）、会话到期与冷启动恢复都提升代次并取消在途资料请求，旧账号的迟到回调不写回；昵称入口（#132 为 `components/ProfileAccountPanel.vue`，#151 起改为个人中心账号下拉）只显示 `/auth/me` 返回的真实账号与校园状态，演示学籍与联系方式不写入账号。
- 验证记录：`node --test` 283 项通过（新增 23 项覆盖并发单飞刷新、迟到响应、退出远端失败、昵称校验、协议确认与连点）；`lint`、`typecheck`、`format:check` 通过；`build` 双端通过（H5 + mp-weixin，未配置 AppID，touristappid 仅用于编译检查）。H5 静态预览用无头 Chrome（CDP，DPR 2、移动模拟）在 320/375/390/430/1440 像素宽度实测 5 个状态——登录页初始态、空提交校验态、合法提交后的「认证服务暂未开放」反馈态、注册页、个人中心未登录态：文档与页面内容区 `scrollWidth` 均等于视口宽，可见元素无横向越界（`uni-app` 自身用于测量的隐藏节点已排除）。交互态必须用真实鼠标事件触发，合成 `click()` 不触发 `uni-view` 上的处理。截图与脚本留在本地 `apps/uni/dist/verify`，不提交。
- 未验证：微信开发者工具与 iOS/Android 真机未运行（本机未安装微信开发者工具）；小程序端的微信授权弹窗、长昵称、键盘、安全区、系统大字号与读屏仍沿 #85，不能用 H5 结果推断。真实微信 AppID/AppSecret、HTTPS 合法域名与协议页面未接入，故不声称生产可用。真实接口联调需隔离后端环境（`WECHAT_LOGIN_ENABLED` 与替身 provider）。

### Issue #151：个人中心账号下拉

- 入口收敛：标题行右侧「编辑资料」按钮换成账号图标，点开的下拉承载微信登录/账号、编辑资料、关于我们、联系方式授权与重置示例；移除「资料与设置」板块、底部「重置示例 / 登录 / 注册」按钮与 #132 的「真实账号」面板（`components/ProfileAccountPanel.vue` 及其测试已删除，#132 记录里的昵称入口改由下拉承接）。原生导航栏与 `pages.json` 未改，因此不涉及胶囊、状态栏与自定义导航适配。
- 下拉形态：页面内绝对定位卡片 + 透明遮罩。小程序没有 `window` 点击事件，关闭只靠遮罩与再次点击图标；H5 额外支持 Esc（用 `globalThis` 而非 `window`，以满足“页面跳转与浏览器 API 只走统一入口”的契约测试）。联系方式授权开关不关闭下拉；重置示例改用 `FormDialog` 二次确认，确认后统一重置演示会话。遮罩层级高于标题行，打开时点图标位置由遮罩承接关闭，效果与“再点图标关闭”一致。
- 昵称归属：登录后资料卡、下拉首项与演示队伍中的本人统一显示 `/auth/me` 的真实昵称，未登录回退示例昵称「禾小苗」；昵称写入 `/auth/me`，校区、学院、专业、年级、技能、简介与联系方式授权仍为会话演示。其余字段待后端提供后再整体迁移，届时另开 Issue。
- 验证记录：`node --test` 288 项通过（新增与改写覆盖下拉开合、遮罩关闭、登录跳转、退出、退出时远端失败、账号受限、昵称写 `/auth/me`、超长昵称、重置二次确认、演示昵称同步）；`lint`、`typecheck`、`format:check` 通过；`build` 双端通过（H5 + mp-weixin，输出到 `dist/verify/*`，因为 `dist/build/*` 的清理触发环境批量删除保护，与代码无关）。H5 静态预览用无头 Chrome（CDP，DPR 2、移动模拟）在 320/375/390/430/1440px 实测账号下拉：`scrollWidth` 等于视口宽、可见元素无越界；卡片宽 240px、右边缘与图标对齐（320px 下 63–303，375px 下 115–355，390px 下 129–369，430px 下 167–407，1440px 下 800–1040），无内部横向溢出；把条目标题替换为 20 字长串后卡片 `scrollWidth` 仍等于 `clientWidth`；标题与图标同处一行、图标触控区 44×44；点遮罩关闭、再点图标位置关闭、Esc 关闭、切换授权开关不关闭下拉（切换后显示「演示已授权」）均通过。截图与脚本留在本地 `apps/uni/dist/verify/shots`，不提交。
- 未验证：登录态下的下拉（昵称首字、账号状态、退出、改名）只有平台替身与组件测试结果，**未在浏览器与微信开发者工具中实测**——H5 不提供微信登录入口，登录态截图需真机或开发者工具补测；小程序端的下拉定位、遮罩点击、开关触控、软键盘与安全区仍沿 #85，不能用 H5 结果推断。
