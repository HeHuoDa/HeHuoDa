import type { AuthStorage } from "./auth-session.ts";
import {
  createKeystoreAuthStorage,
  degradedAuthStorage,
  emptyAuthStorage,
  type AuthStorageStatus,
  type KeystorePort,
} from "./keystore-storage.ts";
// #ifdef APP-PLUS
import { createAndroidKeystorePort } from "./keystore-native.ts";
// #endif

/**
 * 刷新凭据存储的端别入口。
 *
 * - H5：同源 `HttpOnly` Cookie 托管刷新凭据，客户端不读不存，返回空适配器；
 * - Android（`APP-PLUS`）：经 `plus.android` 调用系统 `AndroidKeyStore` 加密后写入
 *   应用私有偏好（ADR 0012），桥接初始化失败时降级为纯内存会话，绝不写明文。
 *
 * `AuthStorage` 的同步契约不变；诊断状态通过 `status()` 只读暴露，
 * 供 `AuthSession`／`useAuthStore` 标记 `storageDegraded` 与错误码。
 * 判定与降级都放在 `keystore-storage.ts` 的纯函数里，Node `test:unit` 直接覆盖。
 */

export type {
  AuthStorageErrorCode,
  AuthStorageStatus,
} from "./keystore-storage.ts";

export interface PlatformAuthStorage extends AuthStorage {
  /** 只读诊断：ready 表示下次冷启动仍能静默恢复。 */
  status(): AuthStorageStatus;
}

const platformFlags = { app: false };
// #ifdef APP-PLUS
platformFlags.app = true;
// #endif

/**
 * 按端别构造适配器。
 *
 * `loadPort` 只在 Android 分支被调用，注入后 Node 单测可覆盖
 * 「桥接可用」「桥接初始化失败」「H5 空适配器」三种结果，无需真实 Native.js。
 */
export function createPlatformAuthStorage(
  app: boolean,
  loadPort: () => KeystorePort | null,
): PlatformAuthStorage {
  if (!app) return emptyAuthStorage();
  const port = loadPort();
  // 桥接不可用时只保留诊断与内存会话，绝不回退任何明文存储。
  return port
    ? createKeystoreAuthStorage(port)
    : degradedAuthStorage("KEYSTORE_UNAVAILABLE");
}

let cached: PlatformAuthStorage | null = null;

/**
 * 刷新凭据存储适配器（进程内单例，诊断状态跨调用累积）。
 *
 * 现行交付端（H5 与 Android）都不把刷新凭据写入平台明文存储：
 * H5 由同源 HttpOnly Cookie 托管，Android 走 Keystore 加密。
 * 访问凭据、学校凭据与登录凭据都不在这里，也不进 URL 或演示 store。
 */
export function platformAuthStorage(): PlatformAuthStorage {
  if (cached) return cached;
  cached = createPlatformAuthStorage(platformFlags.app, () => {
    // #ifdef APP-PLUS
    return createAndroidKeystorePort();
    // #endif
    // #ifndef APP-PLUS
    return null;
    // #endif
  });
  return cached;
}
