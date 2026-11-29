import assert from "node:assert/strict";
import { test } from "node:test";
import { createNetworkMonitor } from "../src/network/monitor.ts";
import {
  failureHint,
  OFFLINE_HINT,
  OFFLINE_TITLE,
} from "../src/lifecycle/failure-hint.ts";
import {
  createAuthSession,
  initialAuthState,
} from "../src/auth/auth-session.ts";

/**
 * #220 缺陷 5 与缺陷 6 的回归。
 *
 * 缺陷 5：冷启动时 `uni.getNetworkType` 是异步回调，直接读 `offline` 会把
 * 「明确断网」误判成「未知→在线」，发出必然失败的刷新并清掉 Keystore 凭据；
 * 另外存储读取返回 null（密文损坏/读失败）时不能跳过 `syncStorageStatus()`。
 *
 * 缺陷 6：明确离线与请求失败/超时必须给出不同反馈。
 */

/** 可手动结算的网络端口替身。 */
function createPorts() {
  const state = { pending: null, listeners: [], subscribed: 0 };
  return {
    state,
    current(success, fail) {
      // 模拟 uni.getNetworkType 的异步回调：先挂起，由测试决定何时返回。
      state.pending = { success, fail };
    },
    subscribe(listener) {
      state.subscribed += 1;
      state.listeners.push(listener);
      return () => {
        state.listeners = state.listeners.filter((item) => item !== listener);
      };
    },
    resolve(type) {
      state.pending?.success(type);
    },
    reject() {
      state.pending?.fail();
    },
    emit(type) {
      for (const listener of [...state.listeners]) listener(type);
    },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("ensureReady 在异步探测返回 offline 前保持未定，返回后给出真实状态", async () => {
  const ports = createPorts();
  const monitor = createNetworkMonitor(ports);
  // 冷启动瞬间：回调还没来，状态仍是 unknown。
  assert.equal(monitor.status(), "unknown");

  let settled = null;
  const waiting = monitor.ensureReady().then((status) => {
    settled = status;
    return status;
  });
  await tick();
  assert.equal(settled, null, "探测未返回前不应结算");

  ports.resolve("none");
  await waiting;
  assert.equal(settled, "offline", "应读到明确离线而不是 unknown");
  assert.equal(monitor.offline(), true);
});

test("ensureReady 超时后按当前已知状态结算，不永久挂起", async () => {
  const ports = createPorts();
  const monitor = createNetworkMonitor(ports);
  // 平台回调永不回来（原生异常或缺实现）。
  const status = await monitor.ensureReady(10);
  assert.equal(status, "unknown");
  // 已结算过：后续调用立即返回。
  assert.equal(await monitor.ensureReady(), "unknown");
});

test("ensureReady 只结算一次：并发调用共享首次探测结果", async () => {
  const ports = createPorts();
  const monitor = createNetworkMonitor(ports);
  const all = Promise.all([
    monitor.ensureReady(),
    monitor.ensureReady(),
    monitor.ensureReady(),
  ]);
  ports.resolve("wifi");
  assert.deepEqual(await all, ["online", "online", "online"]);
});

/** 记录读写次数的存储替身；`read` 返回预设值并上报降级状态。 */
function createStorage(readValue, status) {
  const calls = { read: 0, write: 0, clear: 0 };
  return {
    calls,
    read() {
      calls.read += 1;
      return readValue;
    },
    write() {
      calls.write += 1;
    },
    clear() {
      calls.clear += 1;
    },
    status() {
      return status;
    },
  };
}

/** 记录是否发出过刷新请求的 API 替身。 */
function createApi(behaviour = {}) {
  const calls = { refresh: 0 };
  function pending() {
    const request = { cancelled: false };
    request.promise = new Promise((_resolve, reject) => {
      if (behaviour.rejectWith) {
        request.cancel = () => {};
        reject(behaviour.rejectWith);
      }
    });
    request.promise.catch(() => {});
    request.cancel = request.cancel ?? (() => {});
    return request;
  }
  return {
    calls,
    refresh() {
      calls.refresh += 1;
      return pending();
    },
    profile() {
      return pending();
    },
    logout() {
      return pending();
    },
    updateNickname() {
      return pending();
    },
    detail() {
      return pending();
    },
  };
}

test("冷启动明确离线时不发刷新请求，也不清除本地凭据", async () => {
  const storage = createStorage("rt-keystore", {
    state: "ready",
    errorCode: null,
  });
  const api = createApi();
  const state = initialAuthState();
  const session = createAuthSession(state, api, storage, Date.now, {
    h5: false,
    isOffline: () => true,
  });

  await session.restore();
  assert.equal(api.calls.refresh, 0, "明确离线不应发出刷新请求");
  assert.equal(storage.read(), "rt-keystore", "本地凭据必须保留");
  assert.equal(storage.calls.clear, 0, "不得清除 Keystore 凭据");
  assert.equal(state.phase, "anonymous");
  assert.equal(state.pendingRestore, true);
});

test("冷启动密文损坏（read 返回 null）仍同步 storageDegraded 与错误码", async () => {
  const storage = createStorage(null, {
    state: "degraded",
    errorCode: "DECRYPT_FAILED",
  });
  const api = createApi();
  const state = initialAuthState();
  const session = createAuthSession(state, api, storage, Date.now, {
    h5: false,
    isOffline: () => false,
  });

  await session.restore();
  assert.equal(state.phase, "anonymous");
  assert.equal(api.calls.refresh, 0, "无凭据不应发刷新请求");
  // 关键回归：read() 为 null 时也必须已经同步过诊断状态，
  // 否则用户看不到「重启需要重新登录」的降级说明。
  assert.equal(state.storageDegraded, true);
  assert.equal(state.storageErrorCode, "DECRYPT_FAILED");
  assert.equal(storage.calls.read, 1);
});

test("存储读取失败同样置位降级状态，且不误报已登录", async () => {
  const storage = createStorage(null, {
    state: "degraded",
    errorCode: "STORAGE_IO_FAILED",
  });
  const state = initialAuthState();
  const session = createAuthSession(state, createApi(), storage, Date.now, {
    h5: false,
  });
  await session.restore();
  assert.equal(state.storageDegraded, true);
  assert.equal(state.storageErrorCode, "STORAGE_IO_FAILED");
  assert.equal(state.pendingRestore, false, "无凭据时不应挂待恢复");
});

test("离线提示与请求失败提示文案不同，且离线不给无用的重试按钮", () => {
  const offline = failureHint({ offline: true, error: "网络连接失败" });
  assert.equal(offline.title, OFFLINE_TITLE);
  assert.equal(offline.message, OFFLINE_HINT);
  assert.match(offline.message, /未连接网络/);
  assert.match(offline.message, /自动重试/, "离线应说明恢复后自动重试");
  assert.equal(offline.retryable, false, "离线时重试必然失败，不展示按钮");
  assert.equal(offline.showRequestId, false, "离线时请求未发出，无编号");

  const failed = failureHint({ offline: false, error: "服务暂时不可用" });
  assert.equal(failed.title, "加载失败");
  assert.equal(failed.message, "服务暂时不可用", "在线时应回显真实错误");
  assert.equal(failed.retryable, true, "在线失败应保留重试入口");
  assert.equal(failed.showRequestId, true);

  // 两种反馈必须可区分，不能退化成同一句话。
  assert.notEqual(offline.message, failed.message);
  assert.notEqual(offline.title, failed.title);
});
