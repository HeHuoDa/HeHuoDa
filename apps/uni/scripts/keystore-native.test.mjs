import assert from "node:assert/strict";
import { test } from "node:test";

/**
 * Native.js 变参形状验证（#220 缺陷 1，无需真机）。
 *
 * `plus.android.invoke(obj, method, arg1, arg2, …)` 与
 * `plus.android.newObject(className, arg1, arg2, …)` 按 HTML5+ 规范是
 * **可变参数**。把多个实参打包成一个 JS 数组传入会被当成单个参数，
 * 让 `getInstance("AES", "AndroidKeyStore")`、`getSharedPreferences(file, mode)`、
 * `Base64.encodeToString(bytes, flags)`、`putString(key, value)` 这类多参
 * Java 方法在真机上全部查找失败，`createAndroidKeystorePort()` 会 100%
 * 退回 `KEYSTORE_UNAVAILABLE`。
 *
 * 这里用记录实参的假 `plus.android` 断言每次调用的真实传参形状。
 */

/**
 * 安装一个记录调用的 `plus.android` 假实现，返回调用日志。
 *
 * `null` 返回值模拟“密钥库里还没有该别名”，让 `loadKey()` 走完整的
 * `KeyGenerator` 建钥分支，从而覆盖 `getInstance("AES","AndroidKeyStore")`。
 */
function installFakeAndroid() {
  const calls = [];
  const classes = new Map();
  const fake = {
    calls,
    importClass(name) {
      if (!classes.has(name)) classes.set(name, { className: name });
      return classes.get(name);
    },
    getAttribute(target, name) {
      calls.push({ type: "getAttribute", target, name });
      return 7;
    },
    invoke(...args) {
      calls.push({ type: "invoke", args });
      // `getKey` 返回 null：密钥库尚无该别名，必须走建钥分支。
      if (args[1] === "getKey") return null;
      return "invoked";
    },
    newObject(...args) {
      calls.push({ type: "newObject", args });
      return { instance: args[0] };
    },
    runtimeMainActivity: () => ({ activity: true }),
  };
  globalThis.plus = { android: fake };
  return calls;
}

async function withFakeAndroid(run) {
  const previous = globalThis.plus;
  const calls = installFakeAndroid();
  try {
    return await run(calls);
  } finally {
    if (previous === undefined) delete globalThis.plus;
    else globalThis.plus = previous;
  }
}

/** 首次导入：`keystore-native.ts` 在模块顶层不读 `plus`，可安全先导入。 */
const mod = await import("../src/auth/keystore-native.ts");

test("createNativeInvoker 把多参展开为可变参数，不打包成数组", async () => {
  await withFakeAndroid(() => {
    const invoker = mod.createNativeInvoker(globalThis.plus.android);

    // 两个实参：必须各自展开成独立参数。
    invoker.invoke("target", "getInstance", "AES", "AndroidKeyStore");
    // 零实参：不能多传一个 undefined 占位。
    invoker.invoke("target", "doFinal");
    // 单实参保持原样。
    invoker.invoke("target", "getBytes", "UTF-8");

    // newObject 同样展开构造参数。
    invoker.newObject("java.lang.String", "text");
    invoker.newObject("javax.crypto.spec.GCMParameterSpec", 128, "iv-bytes");

    assert.deepEqual(globalThis.plus.android.calls, [
      {
        type: "invoke",
        args: ["target", "getInstance", "AES", "AndroidKeyStore"],
      },
      { type: "invoke", args: ["target", "doFinal"] },
      { type: "invoke", args: ["target", "getBytes", "UTF-8"] },
      { type: "newObject", args: ["java.lang.String", "text"] },
      {
        type: "newObject",
        args: ["javax.crypto.spec.GCMParameterSpec", 128, "iv-bytes"],
      },
    ]);
  });
});

test("真实端口对多参 Java 方法使用展开调用", async () => {
  await withFakeAndroid((calls) => {
    const port = mod.createAndroidKeystorePort();
    assert.ok(port, "假 android 能力齐备时应建立端口");

    const invoked = calls.filter((entry) => entry.type === "invoke");
    const constructed = calls.filter((entry) => entry.type === "newObject");

    // 关键多参调用：任一被误打包成数组都会在此暴露。
    const multi = invoked.filter((entry) => entry.args.length > 3);
    assert.ok(multi.length > 0, "应存在多参 Java 调用");
    for (const entry of multi) {
      for (const arg of entry.args.slice(2)) {
        assert.ok(
          !(Array.isArray(arg) && arg.length > 1),
          `${entry.args[1]} 的实参不应被打包成数组：${JSON.stringify(arg)}`,
        );
      }
    }

    // 零参调用不能塞 undefined 占位。
    for (const entry of invoked) {
      assert.ok(
        !(entry.args.length === 3 && entry.args[2] === undefined),
        `${entry.args[1]} 不应传 undefined 占位实参`,
      );
    }

    // `getInstance("AES", "AndroidKeyStore")` 必须两个独立实参。
    const keyGen = invoked.find(
      (entry) => entry.args[1] === "getInstance" && entry.args[2] === "AES",
    );
    assert.ok(keyGen, "应调用 KeyGenerator.getInstance(AES, AndroidKeyStore)");
    assert.equal(keyGen.args[3], "AndroidKeyStore");

    // `KeyGenParameterSpec$Builder(alias, purposes)` 两个独立实参。
    const builder = constructed.find(
      (entry) =>
        entry.args[0] ===
        "android.security.keystore.KeyGenParameterSpec$Builder",
    );
    assert.ok(builder, "应构造 KeyGenParameterSpec$Builder");
    assert.equal(builder.args.length, 3, "构造参数应展开为两个实参");
    assert.equal(typeof builder.args[1], "string");
    assert.equal(typeof builder.args[2], "number");

    // Java 签名要求 String[]：`setBlockModes` 保留单数组实参。
    const blockModes = invoked.find(
      (entry) => entry.args[1] === "setBlockModes",
    );
    assert.ok(blockModes, "应调用 setBlockModes");
    assert.deepEqual(blockModes.args[2], ["GCM"]);

    // `Base64.decode(text, NO_WRAP)` 两个独立实参。
    const decodeCall = invoked.find((entry) => entry.args[1] === "decode");
    if (decodeCall) assert.equal(decodeCall.args.length, 4);
  });
});

test("加密写入的 Java 调用全部为展开形式", async () => {
  await withFakeAndroid((calls) => {
    const port = mod.createAndroidKeystorePort();
    assert.ok(port);
    calls.length = 0;

    port.writeCipher("v1:iv:cipher");
    const invoked = calls.filter((entry) => entry.type === "invoke");
    const put = invoked.find((entry) => entry.args[1] === "putString");
    assert.ok(put, "应调用 putString");
    assert.deepEqual(put.args.slice(2), ["refresh.v1", "v1:iv:cipher"]);
  });
});

test("缺少 plus.android 时端口返回 null，不抛错", () => {
  const previous = globalThis.plus;
  delete globalThis.plus;
  try {
    assert.equal(mod.createAndroidKeystorePort(), null);
    // 无平台能力时连 invoker 都不应能取到 android。
    assert.throws(
      () => mod.createNativeInvoker(undefined).invoke("t", "m", 1, 2),
      /invoke is not a function|Cannot read/,
    );
  } finally {
    if (previous !== undefined) globalThis.plus = previous;
  }
});

test("Android 偏好删除失败时撤销旧刷新令牌的加密密钥", async () => {
  await withFakeAndroid((calls) => {
    const android = globalThis.plus.android;
    const invoke = android.invoke;
    android.invoke = (...args) => {
      const result = invoke(...args);
      return args[1] === "commit" ? false : result;
    };
    const port = mod.createAndroidKeystorePort();
    assert.ok(port);
    calls.length = 0;

    port.removeCipher();

    const methods = calls.map(({ args }) => args?.[1]);
    assert.ok(methods.indexOf("commit") >= 0);
    assert.ok(methods.indexOf("deleteEntry") > methods.indexOf("commit"));
  });
});
