/**
 * Android Keystore 加密存储适配器（ADR 0012）。
 *
 * 本文件只放与平台无关的编排逻辑：版本化密文信封、诊断状态与失败分支。
 * 真正的 `plus.android` 调用集中在 `keystore-native.ts` 的端口实现里，
 * 因此 Node `test:unit` 可以用替身覆盖正常读写删、密文损坏、密钥不可用与私有存储读写失败。
 *
 * 硬约束：任何失败都不回退 `uni.setStorageSync` 明文保存 refreshToken 的路径，
 * 失败只记录诊断状态，由会话层保留本次内存会话并提示重启后需重新登录。
 */

/** 三类可观测错误，与 ADR 0012 第 2 条的诊断契约一致。 */
export type AuthStorageErrorCode =
  "KEYSTORE_UNAVAILABLE" | "DECRYPT_FAILED" | "STORAGE_IO_FAILED";

export interface AuthStorageStatus {
  /** degraded 表示下次冷启动无法静默恢复，需要重新登录。 */
  state: "ready" | "degraded";
  errorCode: AuthStorageErrorCode | null;
}

const READY: AuthStorageStatus = { state: "ready", errorCode: null };

/** 端口失败统一用它携带错误码；其它异常按调用点的兜底码归类。 */
export class KeystorePortError extends Error {
  readonly code: AuthStorageErrorCode;

  constructor(code: AuthStorageErrorCode, message = "") {
    super(message || code);
    this.name = "KeystorePortError";
    this.code = code;
  }
}

/**
 * 系统密钥库与私有存储的注入端口。
 * `encrypt`/`decrypt` 负责 AES/GCM 运算，其余三个方法只读写 `MODE_PRIVATE` 偏好。
 */
export interface KeystorePort {
  /** 读取密文；没有条目返回 null。 */
  readCipher(): string | null;
  writeCipher(payload: string): void;
  removeCipher(): void;
  /** 返回 `v1:<iv>:<cipher>`，其中 IV 与密文均为 Base64。 */
  encrypt(plain: string): string;
  decrypt(payload: string): string;
}

export interface KeystoreAuthStorage {
  read(): string | null;
  write(value: string): void;
  clear(): void;
  status(): AuthStorageStatus;
}

/** 只接受版本化密文信封；其它形态视为损坏，交由读路径静默清理。 */
export function parseCipherEnvelope(
  payload: unknown,
): { iv: string; cipher: string } | null {
  if (typeof payload !== "string") return null;
  const match = /^v1:([A-Za-z0-9+/=]+):([A-Za-z0-9+/=]+)$/.exec(payload);
  if (!match) return null;
  return { iv: match[1]!, cipher: match[2]! };
}

function errorCodeOf(
  error: unknown,
  fallback: AuthStorageErrorCode,
): AuthStorageErrorCode {
  return error instanceof KeystorePortError ? error.code : fallback;
}

export function createKeystoreAuthStorage(
  port: KeystorePort,
): KeystoreAuthStorage {
  let status: AuthStorageStatus = READY;

  function degrade(code: AuthStorageErrorCode) {
    status = { state: "degraded", errorCode: code };
  }

  function ready() {
    status = READY;
  }

  return {
    read() {
      let payload: string | null;
      try {
        payload = port.readCipher();
      } catch (error) {
        degrade(errorCodeOf(error, "STORAGE_IO_FAILED"));
        return null;
      }
      // 没有条目属于正常游客态，不改变诊断状态。
      if (payload === null) return null;
      if (!parseCipherEnvelope(payload)) {
        degrade("DECRYPT_FAILED");
        try {
          port.removeCipher();
        } catch {
          /* 清理失败不改变“损坏即视为未登录”的结论 */
        }
        return null;
      }
      try {
        const plain = port.decrypt(payload);
        ready();
        return plain;
      } catch {
        // 密文损坏或密钥失效（换机恢复、系统清除密钥）：静默清理并当作未登录。
        degrade("DECRYPT_FAILED");
        try {
          port.removeCipher();
        } catch {
          /* 同上：清不掉也不抛给调用方 */
        }
        return null;
      }
    },
    write(value) {
      let payload: string;
      try {
        payload = port.encrypt(value);
      } catch (error) {
        degrade(errorCodeOf(error, "KEYSTORE_UNAVAILABLE"));
        try {
          port.removeCipher();
        } catch {
          /* 写失败时尽力清退旧密文，避免后续冷启动重放已轮换凭据 */
        }
        return;
      }
      try {
        port.writeCipher(payload);
        ready();
      } catch (error) {
        degrade(errorCodeOf(error, "STORAGE_IO_FAILED"));
        try {
          port.removeCipher();
        } catch {
          /* 写失败时尽力清退旧密文，避免后续冷启动重放已轮换凭据 */
        }
      }
    },
    clear() {
      try {
        port.removeCipher();
      } catch (error) {
        degrade(errorCodeOf(error, "STORAGE_IO_FAILED"));
      }
    },
    status: () => status,
  };
}

/** H5 与测试替身的空适配器：不读写任何凭据，状态恒为 ready。 */
export function emptyAuthStorage(): KeystoreAuthStorage {
  return {
    read: () => null,
    write: () => {},
    clear: () => {},
    status: () => READY,
  };
}

/** 桥接初始化失败时的降级适配器：保留诊断，但一次都不落盘。 */
export function degradedAuthStorage(
  code: AuthStorageErrorCode,
): KeystoreAuthStorage {
  return {
    read: () => null,
    write() {
      /* 禁止明文降级：写入失败只体现在 status() 上 */
    },
    clear() {
      /* 无密文可清理 */
    },
    status: () => ({ state: "degraded", errorCode: code }),
  };
}
