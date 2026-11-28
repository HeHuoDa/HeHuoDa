# ADR 0012：Android 端通过 `plus.android` 桥接系统 Keystore 存储刷新凭据

- 状态：Accepted（采纳）· 2026-11-28 · 关联 [Issue #220](https://github.com/HeHuoDa/HeHuoDa/issues/220)（衔接 [ADR 0011](0011-android-h5-and-sicau-only-auth.md)）

## 背景

依据 ADR 0011，Android APP 端的 Refresh Token 须在本地加密持久化，禁止明文写入 `uni.setStorageSync`。项目目前固定使用 DCloud 5.26 的 HBuilderX 云打包（`minSdkVersion: 23` / Android 6.0+），尚未引入离线 Gradle 工程、AppKey 或第三方原生插件（离线出包评估后置至 `#87`）。

## 决策

在 `#ifdef APP-PLUS` 下通过 `plus.android`（Native.js）直接调用 Android 系统内置的 `AndroidKeyStore` 与应用私有 `SharedPreferences`（`MODE_PRIVATE`）完成刷新凭据的加密存储与读取，不引入 UTS 原生插件、第三方加密插件或 Jetpack Security `EncryptedSharedPreferences` AAR 依赖：

1. **密钥与加密算法**：使用 `KeyGenParameterSpec` 在 `AndroidKeyStore` 生成不可导出的 `AES/GCM/NoPadding` 密钥（alias 版本化，显式设置 `setUserAuthenticationRequired(false)` 以兼容未设置锁屏密码的机型与后台冷启动静默恢复），写入时生成随机 IV 并以版本化字符串（`v1:<iv>:<cipher>`）持久化到 `MODE_PRIVATE` `SharedPreferences`。
2. **接口与诊断契约**：`platformAuthStorage()` 保持同步 `AuthStorage` 签名，额外暴露只读诊断状态（`ready | degraded`）及三类可观测错误码：`KEYSTORE_UNAVAILABLE`（硬件/系统密钥库初始化或加密不可用）、`DECRYPT_FAILED`（密文损坏或换机恢复导致密钥失效）、`STORAGE_IO_FAILED`（`SharedPreferences` 读写失败）。
3. **禁止明文降级**：`DECRYPT_FAILED` 时静默清除损坏密文并返回 `null`；初始化或写入失败时保持当次内存会话并置 `storageDegraded`，供界面提示“重启后需重新登录”，绝不回退到 `uni.setStorageSync` 明文落盘。

## 备选方案与权衡

1. **自建 `uni_modules` UTS 原生插件封装 Kotlin `EncryptedSharedPreferences`**：
   - 放弃原因：需要在 HBuilderX 中维护原生 UTS/Kotlin 插件编译与自定义基座，并引入 Jetpack Security（及 AndroidX Crypto）依赖；在 `minSdkVersion: 23` 下系统原生 `AndroidKeyStore` 已可直接提供硬件/系统级 `AES/GCM/NoPadding`，无需为单一凭据读写承担额外原生插件与打包基座复杂度。
2. **接入 DCloud 插件市场第三方安全存储插件**：
   - 放弃原因：闭源或第三方插件难以审计密钥生成与降级逻辑，且存在云打包权限/依赖漂移风险。

## 后果与实施边界

- 加密桥接代码必须将 `plus.android` 访问封装在可注入端口后面，Node `test:unit` 覆盖全部正常读写删与异常降级分支；真实设备密钥库行为必须在真机 APK 上验证（记录机型与 Android 版本）。
- 如未来 `#87` 切换到离线 Gradle 原生工程，可在不改变 `AuthStorage` 调用方契约的前提下平滑替换为原生 Kotlin 实现。
