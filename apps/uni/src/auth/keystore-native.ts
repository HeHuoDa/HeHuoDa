import { KeystorePortError, type KeystorePort } from "./keystore-storage.ts";

/**
 * `plus.android`（Native.js）端口实现：系统 `AndroidKeyStore` + `MODE_PRIVATE` 偏好。
 *
 * 只有 `#ifdef APP-PLUS` 分支会导入本模块；H5 构建走 `emptyAuthStorage()`，
 * 因此 H5 既不引入 Native.js 调用，也不读写任何凭据。
 *
 * 适配依据见 ADR 0012：
 * - 密钥在 `AndroidKeyStore` 内生成，用 `KeyGenParameterSpec` 显式声明
 *   `AES/GCM/NoPadding`、256 位与 `setUserAuthenticationRequired(false)`
 *   （未设置锁屏密码的机型与后台冷启动静默恢复都需要它）；
 * - 只把 `v1:<iv>:<cipher>` 版本化密文写进应用私有偏好，明文只在内存中出现；
 * - 任何一步失败都抛 `KeystorePortError`，由上层归类为诊断错误码，绝不落明文。
 *
 * 这里的 Java 反射调用无法在 Node 中执行，也不代表真机行为：
 * `AndroidKeyStore` 在各品牌 ROM 的兼容性、原生回调签名与冷启动时序由 #226 真机验收。
 */

const PREF_FILE = "hehuoda.auth.keystore";
const CIPHER_KEY = "refresh.v1";
const KEY_ALIAS = "hehuoda.auth.refresh.v1";
const TRANSFORMATION = "AES/GCM/NoPadding";
const GCM_TAG_BITS = 128;
const KEY_BITS = 256;

/** 允许 `plus` 在 H5 与 Node 单测中不存在，因此每次都显式判定。 */
function requireAndroid(): typeof plus.android {
  if (typeof plus === "undefined" || !plus?.android)
    throw new KeystorePortError("KEYSTORE_UNAVAILABLE");
  return plus.android;
}

/** 归一化后的 Native.js 调用面。 */
export interface NativeInvoker {
  invoke(target: unknown, name: string, ...args: unknown[]): unknown;
  newObject(className: string, ...args: unknown[]): unknown;
}

/**
 * 把 `plus.android` 的可变参数调用规范集中到一处。
 *
 * Native.js 的 `invoke(obj, method, arg1, arg2, …)` 与
 * `newObject(className, arg1, arg2, …)` 都是**可变参数**：多参 Java 方法
 * （`getInstance("AES", "AndroidKeyStore")`、`getSharedPreferences(file, mode)`、
 * `Base64.encodeToString(bytes, flags)`、`putString(key, value)` 等）必须把
 * 每个实参各自展开传递；打包成一个 JS 数组会被当成单个参数，
 * 导致真机上方法查找失败并整体退回 `KEYSTORE_UNAVAILABLE`。
 *
 * 导出为独立函数是为了让 Node 单测能验证真实传参形状，无需真机。
 */
export function createNativeInvoker(android: unknown): NativeInvoker {
  const native = android as {
    invoke: (...args: unknown[]) => unknown;
    newObject: (...args: unknown[]) => unknown;
  };
  return {
    invoke(target, name, ...args) {
      return native.invoke(target, name, ...args);
    },
    newObject(className, ...args) {
      return native.newObject(className, ...args);
    },
  };
}

function native(): NativeInvoker {
  return createNativeInvoker(requireAndroid());
}

function importClass(name: string): unknown {
  return requireAndroid().importClass(name) as unknown;
}

/** 静态字段读取：导入的类对象上直接取 Android 常量。 */
function constant(target: unknown, name: string): unknown {
  return requireAndroid().getAttribute(target as never, name);
}

function call<T>(target: unknown, method: string, ...args: unknown[]): T {
  return native().invoke(target, method, ...args) as T;
}

function newObject(className: string, ...args: unknown[]): unknown {
  return native().newObject(className, ...args);
}

function strings(value: string[]): unknown {
  return value;
}

function encode(bytes: unknown): string {
  const base64 = importClass("android.util.Base64");
  return String(
    call(
      base64,
      "encodeToString",
      bytes,
      constant(base64, "NO_WRAP") as number,
    ),
  );
}

function decode(text: string): unknown {
  const base64 = importClass("android.util.Base64");
  return call(base64, "decode", text, constant(base64, "NO_WRAP") as number);
}

function toBytes(text: string): unknown {
  return call(newObject("java.lang.String", text), "getBytes", "UTF-8");
}

function fromBytes(bytes: unknown): string {
  return String(
    call(newObject("java.lang.String", bytes, "UTF-8"), "toString"),
  );
}

function openKeyStore(): unknown {
  const keyStoreClass = importClass("java.security.KeyStore");
  const keyStore = call<unknown>(
    keyStoreClass,
    "getInstance",
    "AndroidKeyStore",
  );
  call(keyStore, "load", null);
  return keyStore;
}

/** 取（必要时创建）当前版本别名的 AES 密钥；失败一律视为密钥库不可用。 */
function loadKey(): unknown {
  const keyStore = openKeyStore();
  const existing = call<unknown>(keyStore, "getKey", KEY_ALIAS, null);
  if (existing) return existing;

  const properties = importClass("android.security.keystore.KeyProperties");
  const purposes =
    (constant(properties, "PURPOSE_ENCRYPT") as number) |
    (constant(properties, "PURPOSE_DECRYPT") as number);
  const builder = newObject(
    "android.security.keystore.KeyGenParameterSpec$Builder",
    KEY_ALIAS,
    purposes,
  );
  // Java 签名本身要求 `String[]`，因此这里传单个数组实参而非展开。
  call(builder, "setBlockModes", strings(["GCM"]));
  call(builder, "setEncryptionPaddings", strings(["NoPadding"]));
  call(builder, "setKeySize", KEY_BITS);
  // 不要求用户认证：未设锁屏与后台冷启动静默恢复都必须能解出密文。
  call(builder, "setUserAuthenticationRequired", false);

  const generator = call<unknown>(
    importClass("javax.crypto.KeyGenerator"),
    "getInstance",
    "AES",
    "AndroidKeyStore",
  );
  call(generator, "init", builder);
  const key = call<unknown>(generator, "generateKey");
  if (!key) throw new KeystorePortError("KEYSTORE_UNAVAILABLE");
  return key;
}

/** 应用私有偏好（`MODE_PRIVATE`）；每次读写重新取，避免持有过期的 Activity 引用。 */
function preferences(): unknown {
  const android = requireAndroid();
  const context = importClass("android.content.Context");
  const mode = constant(context, "MODE_PRIVATE") as number;
  return call<unknown>(
    android.runtimeMainActivity(),
    "getSharedPreferences",
    PREF_FILE,
    mode,
  );
}

function cipher(mode: "ENCRYPT_MODE" | "DECRYPT_MODE"): unknown {
  const cipherClass = importClass("javax.crypto.Cipher");
  const instance = call<unknown>(cipherClass, "getInstance", TRANSFORMATION);
  if (mode === "ENCRYPT_MODE")
    call(instance, "init", constant(cipherClass, mode) as number, loadKey());
  return instance;
}

/** 建立端口；初始化探测失败返回 null，由调用方降级为只保留内存会话。 */
export function createAndroidKeystorePort(): KeystorePort | null {
  if (typeof plus === "undefined" || !plus?.android) return null;
  try {
    importClass("java.security.KeyStore");
    loadKey();
    preferences();
  } catch {
    return null;
  }
  return {
    readCipher() {
      try {
        const value = call<unknown>(
          preferences(),
          "getString",
          CIPHER_KEY,
          null,
        );
        return typeof value === "string" ? value : null;
      } catch (error) {
        throw error instanceof KeystorePortError
          ? error
          : new KeystorePortError("STORAGE_IO_FAILED");
      }
    },
    writeCipher(payload) {
      try {
        const editor = call<unknown>(preferences(), "edit");
        call(editor, "putString", CIPHER_KEY, payload);
        if (call<unknown>(editor, "commit") === false)
          throw new KeystorePortError("STORAGE_IO_FAILED");
      } catch (error) {
        throw error instanceof KeystorePortError
          ? error
          : new KeystorePortError("STORAGE_IO_FAILED");
      }
    },
    removeCipher() {
      try {
        const editor = call<unknown>(preferences(), "edit");
        call(editor, "remove", CIPHER_KEY);
        if (call<unknown>(editor, "commit") !== false) return;
      } catch {
        // 偏好存储不可用时仍尝试撤销密钥。
      }
      try {
        // 只撤销本会话专用别名，防止旧密文在冷启动时恢复。
        call(openKeyStore(), "deleteEntry", KEY_ALIAS);
      } catch {
        throw new KeystorePortError("STORAGE_IO_FAILED");
      }
    },
    encrypt(plain) {
      try {
        const instance = cipher("ENCRYPT_MODE");
        const iv = call<unknown>(instance, "getIV");
        const bytes = call<unknown>(instance, "doFinal", toBytes(plain));
        return `v1:${encode(iv)}:${encode(bytes)}`;
      } catch (error) {
        throw error instanceof KeystorePortError
          ? error
          : new KeystorePortError("KEYSTORE_UNAVAILABLE");
      }
    },
    decrypt(payload) {
      const parts = /^v1:([A-Za-z0-9+/=]+):([A-Za-z0-9+/=]+)$/.exec(payload);
      if (!parts) throw new KeystorePortError("DECRYPT_FAILED");
      try {
        const instance = cipher("DECRYPT_MODE");
        const parameters = newObject(
          "javax.crypto.spec.GCMParameterSpec",
          GCM_TAG_BITS,
          decode(parts[1]!),
        );
        call(
          instance,
          "init",
          constant(
            importClass("javax.crypto.Cipher"),
            "DECRYPT_MODE",
          ) as number,
          loadKey(),
          parameters,
        );
        return fromBytes(call(instance, "doFinal", decode(parts[2]!)));
      } catch {
        // 密文损坏或密钥失效（换机恢复、系统清除密钥）：统一交给上层静默清理。
        throw new KeystorePortError("DECRYPT_FAILED");
      }
    },
  };
}
