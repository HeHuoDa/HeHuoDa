import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createRecoveryGate,
  isNetworkFailure,
} from "../src/lifecycle/error-recovery.ts";
import { createRecoveryTrigger } from "../src/lifecycle/use-network-recovery.ts";
import { RequestError } from "../src/api/http.ts";
import {
  createDiscoveryController,
  initialDiscoveryState,
} from "../src/stores/discovery-controller.ts";
import {
  createDetailController,
  initialDetailState,
} from "../src/stores/detail-controller.ts";

/**
 * 仅网络错误态的静默重拉（#220 契约 4）。
 *
 * 目标：联网恢复或回前台时只对“因网络失败而停在错误态”的资源重拉一次；
 * 已就绪页面不重刷，4xx/5xx 等非网络失败也不自动重试（保留手动重试入口）。
 */

test("只有 network 与 timeout 归类为可自动重拉的网络失败", () => {
  assert.equal(isNetworkFailure(new RequestError("network", "断网")), true);
  assert.equal(isNetworkFailure(new RequestError("timeout", "超时")), true);
  for (const error of [
    new RequestError("http", "500", { statusCode: 500 }),
    new RequestError("http", "404", { statusCode: 404 }),
    new RequestError("invalid-response", "格式异常"),
    new RequestError("cancelled", "已取消"),
    new RequestError("config", "配置错误"),
    new Error("其它异常"),
    null,
    "network",
  ])
    assert.equal(isNetworkFailure(error), false, String(error));
});

test("闸门只触发一次，成功后清除待恢复标记", () => {
  const gate = createRecoveryGate();
  let runs = 0;
  assert.equal(gate.pending(), false);
  assert.equal(
    gate.trigger(() => runs++),
    false,
  );
  assert.equal(runs, 0);

  gate.markFailed();
  assert.equal(gate.pending(), true);
  assert.equal(
    gate.trigger(() => runs++),
    true,
  );
  assert.equal(runs, 1);
  // 状态已消费：连点联网/回前台不会重复重拉。
  assert.equal(
    gate.trigger(() => runs++),
    false,
  );
  assert.equal(runs, 1);

  gate.markFailed();
  gate.markRecovered();
  assert.equal(
    gate.trigger(() => runs++),
    false,
  );
  assert.equal(runs, 1);
});

test("已就绪页面不被重拉：没有失败标记时不触发任何请求", async () => {
  const gate = createRecoveryGate();
  const requests = [];
  const load = () => requests.push("list");
  // 页面正常加载成功：控制器调用 markRecovered（等价于从未失败）。
  gate.markRecovered();
  gate.trigger(load);
  assert.deepEqual(requests, []);

  // 网络错误后联网恢复：只重拉一次。
  gate.markFailed();
  gate.trigger(load);
  gate.trigger(load);
  assert.deepEqual(requests, ["list"]);
});

test("非网络失败不自动重试，仍保留手动重试入口", () => {
  const gate = createRecoveryGate();
  const attempts = [];
  const load = () => attempts.push("manual");

  // 5xx 属于服务错误：控制器不调用 markFailed，因此联网事件无动作。
  assert.equal(
    isNetworkFailure(
      new RequestError("http", "500", {
        statusCode: 500,
      }),
    ),
    false,
  );
  gate.trigger(load);
  assert.deepEqual(attempts, [], "服务错误不应被联网事件自动重拉");

  // 用户手动点击「重试加载」不经过闸门。
  load();
  assert.deepEqual(attempts, ["manual"]);
});

test("多个页面各持一份闸门，互不影响", () => {
  const listGate = createRecoveryGate();
  const detailGate = createRecoveryGate();
  const runs = [];
  listGate.markFailed();
  // 只有失败过的页面被重拉。
  listGate.trigger(() => runs.push("list"));
  detailGate.trigger(() => runs.push("detail"));
  assert.deepEqual(runs, ["list"]);
});

/**
 * 可结算的请求替身：控制器会取消迟到请求，取消时按契约以 RequestError 拒绝，
 * 否则 `await controller.load()` 永远等不到结算，测试进程挂起。
 */
function pending() {
  let settled = false;
  let settle;
  const promise = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  promise.catch(() => {});
  const finish = (fn, value) => {
    if (settled) return;
    settled = true;
    fn(value);
  };
  return {
    promise,
    resolve: (value) => finish(settle.resolve, value),
    reject: (error) => finish(settle.reject, error),
    cancel() {
      finish(
        settle.reject,
        new RequestError("cancelled", "请求已取消。", { requestId: "mock" }),
      );
    },
  };
}

const colleges = [
  { id: "c1", name: "农学院", order: 0 },
  { id: "c2", name: "动物科学院", order: 1 },
];

test("联网恢复只在从非在线变为在线时触发，离线与重复在线不重拉", () => {
  const gate = createRecoveryGate();
  const runs = [];
  const trigger = createRecoveryTrigger(gate, () => runs.push("reload"));

  gate.markFailed();
  // 明确离线：不重拉，闸门保持待恢复。
  assert.equal(trigger.offer("offline"), false);
  assert.equal(gate.pending(), true);
  // 恢复在线：重拉一次并消费闸门。
  assert.equal(trigger.offer("online"), true);
  assert.deepEqual(runs, ["reload"]);
  assert.equal(gate.pending(), false);
  // 同一在线状态的其它变化不重复重拉。
  assert.equal(trigger.offer("online"), false);
  assert.deepEqual(runs, ["reload"]);
});

test("回前台只对错误态重拉；后台时不重拉", () => {
  const gate = createRecoveryGate();
  const runs = [];
  let foreground = true;
  const trigger = createRecoveryTrigger(
    gate,
    () => runs.push("reload"),
    () => foreground,
  );
  // 未失败：回前台不重刷已就绪内容。
  assert.equal(trigger.offerForeground(), false);
  assert.deepEqual(runs, []);

  gate.markFailed();
  foreground = false;
  assert.equal(trigger.offerForeground(), false);
  assert.equal(gate.pending(), true, "后台不消费待恢复标记");

  foreground = true;
  assert.equal(trigger.offerForeground(), true);
  assert.deepEqual(runs, ["reload"]);
});

test("首页发现控制器：网络失败标记待恢复，成功与取消都清除标记", async () => {
  const gate = createRecoveryGate();
  const state = initialDiscoveryState();
  state.directoryStatus = "ready";
  state.directory = colleges;
  const requests = [];
  const controller = createDiscoveryController(
    state,
    {
      colleges: () => pending(),
      listGrouped: () => {
        const request = pending();
        requests.push(request);
        return request;
      },
    },
    gate,
  );

  const loading = controller.load();
  requests[0].reject(new RequestError("network", "暂时无法连接服务。"));
  await loading;
  assert.equal(state.status, "error");
  assert.equal(gate.pending(), true, "网络失败应标记待恢复");

  // 联网恢复 → 重拉一次成功后清除标记，后续恢复不再重拉。
  const retry = controller.load();
  requests[1].resolve({
    items: [],
    page: 1,
    totalPages: 1,
    hasMore: false,
    totalCompetitions: 0,
    totalStages: 0,
    evaluatedAt: "2026-10-25T12:00:00.000Z",
  });
  await retry;
  assert.equal(state.status, "ready");
  assert.equal(gate.pending(), false);

  // 取消（页面隐藏）也必须清除标记，避免隐藏时重拉。
  const cancelled = controller.load();
  controller.cancel();
  await cancelled;
  assert.equal(gate.pending(), false);
  assert.equal(requests.length, 3);
});

test("服务错误不标记待恢复，保留手动重试入口", async () => {
  const gate = createRecoveryGate();
  const state = initialDiscoveryState();
  state.directoryStatus = "ready";
  state.directory = colleges;
  const requests = [];
  const controller = createDiscoveryController(
    state,
    {
      colleges: () => pending(),
      listGrouped: () => {
        const request = pending();
        requests.push(request);
        return request;
      },
    },
    gate,
  );
  const loading = controller.load();
  requests[0].reject(
    new RequestError("http", "服务暂时不可用", { statusCode: 503 }),
  );
  await loading;
  assert.equal(state.status, "error");
  assert.equal(gate.pending(), false, "5xx 不应被联网事件自动重拉");
});

test("比赛详情控制器：仅网络失败标记待恢复，404 不重试", async () => {
  const gate = createRecoveryGate();
  const state = initialDetailState();
  let request = pending();
  const controller = createDetailController(
    state,
    { detail: () => request },
    gate,
  );

  const loading = controller.load("demo-1");
  request.reject(new RequestError("timeout", "网络超时"));
  await loading;
  assert.equal(state.status, "error");
  assert.equal(gate.pending(), true);

  controller.cancel();
  assert.equal(gate.pending(), false);

  request = pending();
  const missing = controller.load("demo-2");
  request.reject(new RequestError("http", "不存在", { statusCode: 404 }));
  await missing;
  assert.equal(state.status, "missing");
  assert.equal(gate.pending(), false, "404 不应自动重拉");
});
