import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createKeystoreAuthStorage,
  degradedAuthStorage,
  emptyAuthStorage,
  KeystorePortError,
  parseCipherEnvelope,
} from "../src/auth/keystore-storage.ts";
import { createPlatformAuthStorage } from "../src/auth/platform-storage.ts";

/**
 * Android Keystore 适配器（ADR 0012）的 Node 覆盖。
 *
 * 真实的 `plus.android` 调用无法在 Node 中执行，因此这里用可注入端口
 * 覆盖适配器以上的全部分支：正常读写删、密文损坏静默清理、
 * 密钥库不可用与私有存储读写失败时不崩溃且不落明文、诊断状态与错误码、
 * 以及 H5/APP 分支隔离。真机密钥库行为仍归 #226。
 */

/** 内存替身：只保存密文，并保留调用计数用于断言“没有写明文”。 */
function createPort(overrides = {}) {
  const state = { cipher: null, writes: 0, removes: 0, encrypts: 0 };
  const port = {
    state,
    readCipher() {
      return state.cipher;
    },
    writeCipher(payload) {
      state.cipher = payload;
      state.writes += 1;
    },
    removeCipher() {
      state.cipher = null;
      state.removes += 1;
    },
    encrypt(plain) {
      state.encrypts += 1;
      return `v1:${Buffer.from("iv").toString("base64")}:${Buffer.from(plain).toString("base64")}`;
    },
    decrypt(payload) {
      const parts = /^v1:([^:]+):([^:]+)$/.exec(payload);
      if (!parts) throw new KeystorePortError("DECRYPT_FAILED");
      return Buffer.from(parts[2], "base64").toString();
    },
    ...overrides,
  };
  return port;
}

test("适配器只在平台私有偏好保存版本化密文，读写删经加密端口", () => {
  const port = createPort();
  const storage = createKeystoreAuthStorage(port);
  assert.equal(storage.read(), null);
  // 没有条目属于游客态，不应被误判成降级。
  assert.deepEqual(storage.status(), { state: "ready", errorCode: null });

  storage.write("rt-1");
  assert.equal(port.state.writes, 1);
  assert.match(port.state.cipher, /^v1:/);
  // 明文只经过加密端口，落盘内容是密文信封。
  assert.doesNotMatch(port.state.cipher, /rt-1/);
  assert.equal(storage.read(), "rt-1");
  assert.deepEqual(storage.status(), { state: "ready", errorCode: null });

  storage.clear();
  assert.equal(port.state.removes, 1);
  assert.equal(storage.read(), null);
});

test("密文损坏或密钥失效时静默清理并返回 null，状态标 DECRYPT_FAILED", () => {
  for (const broken of [
    "not-a-envelope",
    "v2:abc:def",
    "v1:onlytwo",
    "v1:!!!:???",
  ]) {
    const port = createPort();
    port.state.cipher = broken;
    const storage = createKeystoreAuthStorage(port);
    assert.equal(storage.read(), null, broken);
    assert.equal(port.state.cipher, null, `${broken} 应被静默清理`);
    assert.deepEqual(storage.status(), {
      state: "degraded",
      errorCode: "DECRYPT_FAILED",
    });
  }

  // 信封合法但解密抛错：同样静默清理，不向调用方抛异常。
  const throwing = createPort({
    decrypt() {
      throw new Error("key invalidated");
    },
  });
  throwing.state.cipher = "v1:aXY=:cnQx";
  const storage = createKeystoreAuthStorage(throwing);
  assert.equal(storage.read(), null);
  assert.equal(throwing.state.cipher, null);
  assert.equal(storage.status().errorCode, "DECRYPT_FAILED");
});

test("清理损坏条目本身失败也不崩溃，仍返回 null", () => {
  const port = createPort({
    removeCipher() {
      throw new KeystorePortError("STORAGE_IO_FAILED");
    },
  });
  port.state.cipher = "broken";
  const storage = createKeystoreAuthStorage(port);
  assert.equal(storage.read(), null);
  assert.equal(storage.status().errorCode, "DECRYPT_FAILED");
});

test("密钥库不可用时不崩溃、不写明文，只保留诊断状态", () => {
  const port = createPort({
    encrypt() {
      throw new KeystorePortError("KEYSTORE_UNAVAILABLE");
    },
  });
  const storage = createKeystoreAuthStorage(port);
  storage.write("rt-1");
  // 禁止明文降级：一次落盘都没有发生。
  assert.equal(port.state.writes, 0);
  assert.equal(port.state.cipher, null);
  assert.deepEqual(storage.status(), {
    state: "degraded",
    errorCode: "KEYSTORE_UNAVAILABLE",
  });

  // 非端口错误按同一码归类为密钥库不可用。
  const unknown = createPort({
    encrypt() {
      throw new Error("NoSuchAlgorithm");
    },
  });
  const fallback = createKeystoreAuthStorage(unknown);
  fallback.write("rt-2");
  assert.equal(unknown.state.writes, 0);
  assert.equal(fallback.status().errorCode, "KEYSTORE_UNAVAILABLE");
});

test("私有存储读写失败归为 STORAGE_IO_FAILED，不崩溃也不落明文", () => {
  const writeFail = createPort({
    writeCipher() {
      throw new KeystorePortError("STORAGE_IO_FAILED");
    },
  });
  const storage = createKeystoreAuthStorage(writeFail);
  storage.write("rt-1");
  assert.equal(storage.status().errorCode, "STORAGE_IO_FAILED");

  const readFail = createPort({
    readCipher() {
      throw new KeystorePortError("STORAGE_IO_FAILED");
    },
  });
  const readFailing = createKeystoreAuthStorage(readFail);
  assert.equal(readFailing.read(), null);
  assert.equal(readFailing.status().errorCode, "STORAGE_IO_FAILED");

  const clearFail = createPort({
    removeCipher() {
      throw new KeystorePortError("STORAGE_IO_FAILED");
    },
  });
  const failing = createKeystoreAuthStorage(clearFail);
  failing.clear();
  assert.equal(failing.status().errorCode, "STORAGE_IO_FAILED");

  // 成功写入后诊断回到 ready，界面提示随之消失。
  const port = createPort();
  const healthy = createKeystoreAuthStorage(port);
  healthy.clear();
  port.removeCipher = () => {};
  healthy.write("rt-3");
  assert.deepEqual(healthy.status(), { state: "ready", errorCode: null });
});

test("H5 与 APP 分支隔离：H5 恒为空适配器且不触达平台端口", () => {
  let calls = 0;
  const h5 = createPlatformAuthStorage(false, () => {
    calls += 1;
    return createPort();
  });
  assert.equal(calls, 0, "H5 不应加载 Android 桥接端口");
  h5.write("rt-1");
  assert.equal(h5.read(), null);
  assert.deepEqual(h5.status(), { state: "ready", errorCode: null });

  const app = createPlatformAuthStorage(true, () => createPort());
  assert.equal(app.status().state, "ready");
  app.write("rt-1");
  assert.equal(app.read(), "rt-1");
});

test("APP 桥接初始化失败时降级为不落盘的诊断适配器", () => {
  const app = createPlatformAuthStorage(true, () => null);
  app.write("rt-1");
  assert.equal(app.read(), null);
  assert.deepEqual(app.status(), {
    state: "degraded",
    errorCode: "KEYSTORE_UNAVAILABLE",
  });
  const direct = degradedAuthStorage("STORAGE_IO_FAILED");
  direct.write("rt-1");
  assert.equal(direct.read(), null);
  assert.equal(direct.status().errorCode, "STORAGE_IO_FAILED");
  // 空适配器用于 H5 与测试替身，状态恒为 ready。
  assert.equal(emptyAuthStorage().status().state, "ready");
});

test("密文信封只接受 v1:<iv>:<cipher>，其它形态判定为损坏", () => {
  assert.deepEqual(parseCipherEnvelope("v1:aXY=:Y2lwaGVy"), {
    iv: "aXY=",
    cipher: "Y2lwaGVy",
  });
  for (const invalid of [null, undefined, "", "v0:a:b", "v1:a", "v1:a:b:c", 42])
    assert.equal(parseCipherEnvelope(invalid), null, String(invalid));
});

test("轮换写入失败时清退旧密文并保留降级错误码，防止冷启动重放", () => {
  let failEncrypt = false;
  let failWrite = false;
  const port = createPort({
    encrypt(plain) {
      if (failEncrypt) throw new KeystorePortError("KEYSTORE_UNAVAILABLE");
      port.state.encrypts += 1;
      return `v1:${Buffer.from("iv").toString("base64")}:${Buffer.from(plain).toString("base64")}`;
    },
    writeCipher(payload) {
      if (failWrite) throw new KeystorePortError("STORAGE_IO_FAILED");
      port.state.cipher = payload;
      port.state.writes += 1;
    },
  });
  const storage = createKeystoreAuthStorage(port);

  storage.write("rt-1");
  assert.equal(storage.read(), "rt-1");

  failEncrypt = true;
  storage.write("rt-2");
  assert.equal(port.state.cipher, null, "加密失败必须清退旧密文");
  assert.equal(storage.read(), null);
  assert.deepEqual(storage.status(), {
    state: "degraded",
    errorCode: "KEYSTORE_UNAVAILABLE",
  });

  failEncrypt = false;
  storage.write("rt-3");
  assert.equal(storage.read(), "rt-3");

  failWrite = true;
  storage.write("rt-4");
  assert.equal(port.state.cipher, null, "落盘失败必须清退旧密文");
  assert.equal(storage.read(), null);
  assert.deepEqual(storage.status(), {
    state: "degraded",
    errorCode: "STORAGE_IO_FAILED",
  });
});
