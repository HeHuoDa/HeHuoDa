import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createAuthSession,
  initialAuthState,
} from "../src/auth/auth-session.ts";
import { createNetworkMonitor } from "../src/network/monitor.ts";
import { RequestError } from "../src/api/http.ts";

/**
 * 冷启动离线保护（#220 契约 1）。
 *
 * 只覆盖“请求发出前明确无网 → 跳过并保留凭据 → 联网/回前台补恢复一次”的分支，
 * 以及“请求已发出但超时/结果不明 → 仍按 ADR 0011 清理凭据”的反向边界。
 */

const tick = () => new Promise((resolve) => setImmediate(resolve));

const credential = (overrides = {}) => ({
  kind: "active",
  user: { id: "u1", nickname: "禾伙搭用户", status: "active" },
  accessToken: "at-1",
  refreshToken: "rt-1",
  accessExpiresAt: "2026-10-25T12:15:00.000Z",
  sessionExpiresAt: "2026-11-24T12:00:00.000Z",
  ...overrides,
});

const profile = () => ({
  user: { id: "u1", nickname: "禾伙搭用户", status: "active" },
  campus: {
    status: "unverified",
    termId: null,
    verifiedAt: null,
    validUntil: null,
  },
  availability: { teaming: false },
});

function createApi() {
  const calls = [];
  const api = {
    calls,
    pending(label, arg) {
      let settle;
      const promise = new Promise((resolve, reject) => {
        settle = { resolve, reject };
      });
      promise.catch(() => {});
      const call = {
        label,
        arg,
        promise,
        resolve: settle.resolve,
        reject: settle.reject,
        cancel() {
          settle.reject(new RequestError("cancelled", "请求已取消。"));
        },
      };
      calls.push(call);
      return call;
    },
    refresh(token) {
      return api.pending("refresh", token);
    },
    logout() {
      return api.pending("logout", undefined);
    },
    profile() {
      return api.pending("profile", undefined);
    },
    updateNickname(nickname) {
      return api.pending("nickname", nickname);
    },
  };
  return api;
}

function createStorage(initial = null) {
  const state = { value: initial, writes: 0, clears: 0 };
  return {
    state,
    read: () => state.value,
    write(value) {
      state.value = value;
      state.writes += 1;
    },
    clear() {
      state.value = null;
      state.clears += 1;
    },
  };
}

function setup(initialRefresh = "rt-1") {
  const state = initialAuthState();
  const api = createApi();
  const storage = createStorage(initialRefresh);
  const offline = { value: false };
  const session = createAuthSession(state, api, storage, Date.now, {
    isOffline: () => offline.value,
  });
  return { state, api, storage, session, offline };
}

test("冷启动明确无网时跳过刷新并保留本地刷新凭据", async () => {
  const ctx = setup();
  ctx.offline.value = true;
  await ctx.session.restore();
  // 一次请求都不发，凭据原样保留，会话保持游客态并标记待恢复。
  assert.equal(ctx.api.calls.length, 0);
  assert.equal(ctx.storage.state.value, "rt-1");
  assert.equal(ctx.storage.state.clears, 0);
  assert.equal(ctx.state.phase, "anonymous");
  assert.equal(ctx.state.pendingRestore, true);
  assert.equal(ctx.state.errorMessage, null);
});

test("恢复联网后补恢复一次，成功后登录并消费待恢复标记", async () => {
  const ctx = setup();
  ctx.offline.value = true;
  await ctx.session.restore();
  assert.equal(ctx.state.pendingRestore, true);

  ctx.offline.value = false;
  const resuming = ctx.session.resumePendingRestore();
  assert.equal(ctx.state.pendingRestore, false);
  assert.equal(ctx.state.phase, "authenticating");
  await tick();
  assert.equal(ctx.api.calls[0].label, "refresh");
  assert.equal(ctx.api.calls[0].arg, "rt-1");
  ctx.api.calls[0].resolve(credential());
  await tick();
  ctx.api.calls[1].resolve(profile());
  await resuming;
  assert.equal(ctx.state.phase, "authenticated");
  assert.equal(ctx.session.accessToken(), "at-1");
});

test("已登录或再次明确离线时补恢复不重复发请求", async () => {
  const ctx = setup();
  ctx.offline.value = true;
  await ctx.session.restore();

  // 仍然离线：联网事件抖动不应消耗标记，也不算一次恢复。
  await ctx.session.resumePendingRestore();
  assert.equal(ctx.api.calls.length, 0);
  assert.equal(ctx.state.pendingRestore, true);

  // 已被其它路径（如学校登录）建立会话后，补恢复直接跳过。
  ctx.offline.value = false;
  ctx.state.phase = "authenticated";
  await ctx.session.resumePendingRestore();
  assert.equal(ctx.api.calls.length, 0);
  ctx.state.phase = "anonymous";
  ctx.state.pendingRestore = false;

  // 标记被消费后只恢复一次，重复调用不再刷新。
  const again = setup();
  again.offline.value = true;
  await again.session.restore();
  again.offline.value = false;
  const first = again.session.resumePendingRestore();
  await tick();
  again.api.calls[0].resolve(credential());
  await tick();
  again.api.calls[1].resolve(profile());
  await first;
  const before = again.api.calls.length;
  again.offline.value = true;
  await again.session.restore();
  await again.session.resumePendingRestore();
  assert.equal(again.api.calls.length, before);
});

test("补恢复时请求已发出却超时，仍清理凭据防止重放", async () => {
  const ctx = setup();
  ctx.offline.value = true;
  await ctx.session.restore();
  ctx.offline.value = false;
  const resuming = ctx.session.resumePendingRestore();
  await tick();
  ctx.api.calls[0].reject(
    new RequestError("timeout", "网络超时，结果未确认。"),
  );
  await resuming;
  assert.equal(ctx.state.phase, "anonymous");
  assert.equal(ctx.storage.state.value, null);
  // 请求已发出但结果不明：凭据必须清理，提示如实说明超时未确认。
  assert.match(ctx.state.errorMessage, /网络超时/);
});

test("在线冷启动照常刷新，不产生待恢复标记", async () => {
  const ctx = setup();
  const restoring = ctx.session.restore();
  assert.equal(ctx.state.pendingRestore, false);
  await tick();
  assert.equal(ctx.api.calls[0].label, "refresh");
  ctx.api.calls[0].resolve(credential());
  await tick();
  ctx.api.calls[1].resolve(profile());
  await restoring;
  assert.equal(ctx.state.phase, "authenticated");
});

test("isOffline 判定自身抛错时按在线处理，不把用户留在待恢复态", async () => {
  const state = initialAuthState();
  const api = createApi();
  const storage = createStorage("rt-1");
  const session = createAuthSession(state, api, storage, Date.now, {
    isOffline: () => {
      throw new Error("uni unavailable");
    },
  });
  const restoring = session.restore();
  await tick();
  assert.equal(state.pendingRestore, false);
  assert.equal(api.calls.length, 1);
  api.calls[0].resolve(credential());
  await tick();
  api.calls[1].resolve(profile());
  await restoring;
  assert.equal(state.phase, "authenticated");
});

test("网络 store 区分明确离线与请求失败，并只在状态真正变化时广播", async () => {
  let listener = null;
  let current = "wifi";
  const monitor = createNetworkMonitor({
    current(success) {
      success(current);
    },
    subscribe(callback) {
      listener = callback;
      return () => {
        listener = null;
      };
    },
  });
  assert.equal(monitor.status(), "online");
  assert.equal(monitor.offline(), false);

  const events = [];
  monitor.onChange((status) => events.push(status));
  listener("none");
  assert.equal(monitor.status(), "offline");
  assert.equal(monitor.offline(), true);
  // 重复的同值事件不广播，避免页面重复触发恢复重拉。
  listener("none");
  assert.deepEqual(events, ["offline"]);

  listener("4g");
  assert.equal(monitor.status(), "online");
  assert.deepEqual(events, ["offline", "online"]);

  // 已有明确结论时，读取失败不退回未知。
  current = "";
  monitor.refresh();
  assert.equal(monitor.status(), "online");

  monitor.dispose();
  assert.equal(listener, null);
});

test("网络 store 首次读取失败为未知，未知不等于离线", () => {
  const monitor = createNetworkMonitor({
    current(_success, fail) {
      fail();
    },
    subscribe() {
      return () => {};
    },
  });
  assert.equal(monitor.status(), "unknown");
  // 未知时不能当成“没有网络”，否则会误跳过冷启动恢复。
  assert.equal(monitor.offline(), false);
});
