import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createAuthSession,
  initialAuthState,
  authFailureMessage,
  nicknameProblem,
} from "../src/auth/auth-session.ts";
import {
  createKeystoreAuthStorage,
  KeystorePortError,
} from "../src/auth/keystore-storage.ts";
import { RequestError } from "../src/api/http.ts";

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

const profile = (overrides = {}) => ({
  user: { id: "u1", nickname: "禾伙搭用户", status: "active" },
  campus: {
    status: "unverified",
    termId: null,
    verifiedAt: null,
    validUntil: null,
  },
  availability: { teaming: false },
  ...overrides,
});

/** 可手动结算的认证接口替身；cancelable=false 用于验证迟到回调。 */
function createApi() {
  const calls = [];
  const api = {
    calls,
    probe: () => null,
    pending(label, arg, cancelable = true) {
      let settle;
      const promise = new Promise((resolve, reject) => {
        settle = { resolve, reject };
      });
      // 会话会把拒绝传播给调用方，这里先挂观察者避免测试进程告警。
      promise.catch(() => {});
      const call = {
        label,
        arg,
        promise,
        resolve: settle.resolve,
        reject: settle.reject,
        cancel() {
          if (!cancelable) return;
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
      return api.pending("logout", { token: api.probe() });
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

function setup(initialRefresh = null) {
  const state = initialAuthState();
  const api = createApi();
  const storage = createStorage(initialRefresh);
  const session = createAuthSession(state, api, storage);
  api.probe = () => session.accessToken();
  return { state, api, storage, session };
}

/** 完成一次学校登录：结算随后的资料请求。 */
async function loginOk(ctx, cred = credential(), prof = profile()) {
  const pending = ctx.session.applySchoolLogin(cred);
  await tick();
  ctx.api.calls.at(-1).resolve(prof);
  await pending;
}

test("学校登录只把刷新凭据写入存储，访问凭据仅在内存并提升代次", async () => {
  const ctx = setup();
  await loginOk(ctx);
  assert.equal(ctx.storage.state.value, "rt-1");
  assert.equal(ctx.session.accessToken(), "at-1");
  assert.equal(ctx.state.phase, "authenticated");
  assert.equal(ctx.state.user.nickname, "禾伙搭用户");
  assert.equal(ctx.state.generation, 1);
  // 登录不再经过任何平台登录兑换请求，只读取学校登录成功后的账号资料。
  assert.deepEqual(
    ctx.api.calls.map((call) => call.label),
    ["profile"],
  );
});

test("冷启动只用刷新凭据恢复；无凭据时不发任何请求", async () => {
  const empty = setup();
  await empty.session.restore();
  assert.equal(empty.state.phase, "anonymous");
  assert.equal(empty.api.calls.length, 0);

  const ctx = setup("rt-1");
  const restoring = ctx.session.restore();
  assert.equal(ctx.state.phase, "authenticating");
  ctx.api.calls[0].resolve(credential());
  await tick();
  ctx.api.calls[1].resolve(profile());
  await restoring;
  assert.equal(ctx.state.phase, "authenticated");
  assert.deepEqual(
    ctx.api.calls.map((call) => call.label),
    ["refresh", "profile"],
  );
  assert.equal(ctx.api.calls[0].arg, "rt-1");
});

test("刷新失败清理本地凭据并要求重新登录，不重试旧刷新凭据", async () => {
  const ctx = setup("rt-1");
  const pending = ctx.session.refresh();
  ctx.api.calls[0].reject(
    new RequestError("http", "登录状态已失效", {
      statusCode: 401,
      code: "REFRESH_TOKEN_REPLAY",
    }),
  );
  await assert.rejects(pending);
  assert.equal(ctx.storage.state.value, null);
  assert.equal(ctx.state.phase, "anonymous");
  assert.equal(ctx.session.accessToken(), null);
  assert.match(ctx.state.errorMessage, /重新使用学校账号登录/);
  assert.equal(ctx.api.calls.length, 1);
});

test("并发刷新共享同一次请求，避免轮换后重放撤销整族", async () => {
  const ctx = setup("rt-1");
  const first = ctx.session.refresh();
  const second = ctx.session.refresh();
  assert.equal(ctx.api.calls.length, 1);
  ctx.api.calls[0].resolve(credential());
  assert.equal(await first, "at-1");
  assert.equal(await second, "at-1");
  assert.equal(ctx.storage.state.writes, 1);
});

test("退出无论远端结果都清本地；远端失败如实返回状态不明", async () => {
  const ok = setup();
  await loginOk(ok);
  const result = await (async () => {
    const pending = ok.session.logout();
    const call = ok.api.calls.at(-1);
    // 撤销请求必须在清理前发出，否则会丢失认证头。
    assert.equal(call.label, "logout");
    assert.equal(call.arg.token, "at-1");
    call.resolve("");
    return pending;
  })();
  assert.equal(result.remoteRevoked, true);
  assert.equal(ok.storage.state.value, null);
  assert.equal(ok.state.phase, "anonymous");

  const failed = setup();
  await loginOk(failed);
  const pending = failed.session.logout();
  failed.api.calls
    .at(-1)
    .reject(new RequestError("network", "暂时无法连接服务。"));
  const failure = await pending;
  assert.equal(failure.remoteRevoked, false);
  assert.match(failure.message, /远端会话未能确认撤销/);
  assert.equal(failed.storage.state.value, null);
  assert.equal(failed.state.user, null);
  assert.equal(failed.state.phase, "anonymous");
});

test("账号切换后旧账号的迟到响应不写入新账号", async () => {
  const ctx = setup();
  const first = ctx.session.applySchoolLogin(credential());
  await tick();
  const lateProfile = ctx.api.calls[0];
  // 旧资料请求不被取消，模拟平台迟到回调。
  lateProfile.cancel = () => {};

  const second = ctx.session.applySchoolLogin(
    credential({
      user: { id: "u2", nickname: "第二位", status: "active" },
      accessToken: "at-2",
      refreshToken: "rt-2",
    }),
  );
  await tick();
  ctx.api.calls[1].resolve(
    profile({ user: { id: "u2", nickname: "第二位", status: "active" } }),
  );
  await second;

  lateProfile.resolve(
    profile({ user: { id: "u1", nickname: "旧账号", status: "active" } }),
  );
  await assert.rejects(first);
  assert.equal(ctx.state.user.id, "u2");
  assert.equal(ctx.state.user.nickname, "第二位");
  assert.equal(ctx.session.accessToken(), "at-2");
  assert.equal(ctx.storage.state.value, "rt-2");
});

test("昵称按 trim 后 1–20 字校验并写回资料", async () => {
  const ctx = setup();
  await loginOk(ctx);
  await assert.rejects(ctx.session.updateNickname("   "), /请填写昵称/);
  await assert.rejects(ctx.session.updateNickname("字".repeat(21)), /最多 20/);
  assert.equal(nicknameProblem("  禾小苗  "), null);

  const pending = ctx.session.updateNickname("  禾小苗  ");
  const call = ctx.api.calls.at(-1);
  assert.equal(call.label, "nickname");
  assert.equal(call.arg, "禾小苗");
  call.resolve(
    profile({ user: { id: "u1", nickname: "禾小苗", status: "active" } }),
  );
  await pending;
  assert.equal(ctx.state.user.nickname, "禾小苗");
});

test("会话绝对到期后清理凭据并要求重新登录", async () => {
  const ctx = setup();
  await loginOk(
    ctx,
    credential({ sessionExpiresAt: "2026-10-25T12:00:00.000Z" }),
  );
  assert.equal(
    ctx.session.expireIfNeeded(Date.parse("2026-10-25T11:59:59.000Z")),
    false,
  );
  assert.equal(
    ctx.session.expireIfNeeded(Date.parse("2026-10-25T12:00:01.000Z")),
    true,
  );
  assert.equal(ctx.state.phase, "anonymous");
  assert.equal(ctx.storage.state.value, null);
  assert.match(ctx.state.errorMessage, /登录已过期/);
});

test("错误映射只使用公开状态与错误码，不回显原始 message", () => {
  assert.equal(
    authFailureMessage(
      new RequestError("http", "内部堆栈", {
        statusCode: 429,
        code: "TOO_MANY_REQUESTS",
        details: { retryAfterSeconds: 42 },
      }),
    ),
    "请求过于频繁，请 42 秒后再试。",
  );
  assert.equal(
    authFailureMessage(
      new RequestError("http", "关闭", {
        statusCode: 503,
        code: "SERVICE_UNAVAILABLE",
      }),
    ),
    "服务暂时不可用，请稍后重试。",
  );
  assert.equal(
    authFailureMessage(
      new RequestError("http", "受限", {
        statusCode: 403,
        code: "ACCOUNT_RESTRICTED",
      }),
    ),
    "账号当前受限，无法继续操作。",
  );
  assert.equal(
    authFailureMessage(new RequestError("timeout", "超时")),
    "网络超时，结果未确认，请稍后重试。",
  );
  assert.equal(
    authFailureMessage(
      new RequestError("http", "forbidden", {
        statusCode: 403,
        code: "FORBIDDEN",
      }),
    ),
    "当前访问来源未获授权，请检查访问地址后重试。",
  );
});

function createH5Env() {
  let storedCoord = null;
  let lockChain = Promise.resolve();
  const listeners = new Set();
  const locks = {
    request(_name, callback) {
      const next = lockChain.then(() => callback());
      lockChain = next.catch(() => {});
      return next;
    },
  };
  const createChannel = () => {
    const channel = {
      onmessage: null,
      postMessage(msg) {
        queueMicrotask(() => {
          for (const target of listeners) {
            if (target !== channel && target.onmessage) {
              target.onmessage({ data: msg });
            }
          }
        });
      },
      close() {
        listeners.delete(channel);
      },
    };
    listeners.add(channel);
    return channel;
  };
  const coordStorage = {
    read: () => storedCoord,
    write: (record) => {
      storedCoord = record;
    },
  };
  return {
    env: (tabId) => ({
      isSecureContext: true,
      locks,
      createChannel,
      coordStorage,
      now: () => 1_700_000_000_000,
      graceMs: 80,
      logoutLockTimeoutMs: 100,
      tabId,
    }),
  };
}

test("H5 模式：学校登录凭据仅驻留内存，冷启动经协调静默恢复并在失败时平滑回到游客", async () => {
  const h5Cred = {
    kind: "active",
    user: { id: "u-h5", nickname: "禾伙搭用户", status: "active" },
    accessToken: "at-h5-1",
    accessExpiresAt: "2026-10-25T12:15:00.000Z",
    sessionExpiresAt: "2026-11-24T12:00:00.000Z",
  };
  const h5Prof = profile({
    user: { id: "u-h5", nickname: "禾伙搭用户", status: "active" },
    campus: {
      status: "valid",
      termId: "2026-fall",
      verifiedAt: "2026-10-25T10:00:00.000Z",
      validUntil: "2027-01-31T16:00:00.000Z",
    },
  });

  const bus = createH5Env();
  const state = initialAuthState();
  const api = createApi();
  const storage = createStorage();
  const session = createAuthSession(state, api, storage, Date.now, {
    h5: true,
    tabSyncEnv: bus.env("tab-a"),
  });

  const loginPending = session.applySchoolLogin(h5Cred);
  assert.equal(session.accessToken(), "at-h5-1");
  assert.equal(storage.state.writes, 0);
  await tick();
  api.calls.at(-1).resolve(h5Prof);
  await loginPending;
  assert.equal(state.phase, "authenticated");
  assert.equal(state.campus?.status, "valid");

  // 另一标签页冷启动恢复：经 Cookie 协调刷出新访问令牌并加载资料
  const state2 = initialAuthState();
  const api2 = createApi();
  const session2 = createAuthSession(state2, api2, createStorage(), Date.now, {
    h5: true,
    tabSyncEnv: bus.env("tab-b"),
  });
  const restorePending = session2.restore();
  await tick();
  api2.calls[0].resolve({ ...h5Cred, accessToken: "at-h5-2" });
  await tick();
  api2.calls[1].resolve(h5Prof);
  await restorePending;
  assert.equal(state2.phase, "authenticated");
  assert.equal(session2.accessToken(), "at-h5-2");

  // 刷新失败的冷启动不抛错，平滑回到游客态
  const busFail = createH5Env();
  const state3 = initialAuthState();
  const api3 = createApi();
  const session3 = createAuthSession(state3, api3, createStorage(), Date.now, {
    h5: true,
    tabSyncEnv: busFail.env("tab-c"),
  });
  const restoreFail = session3.restore();
  await tick();
  api3.calls[0].reject(
    new RequestError("http", "no cookie", {
      statusCode: 401,
      code: "INVALID_REFRESH_TOKEN",
    }),
  );
  await restoreFail;
  assert.equal(state3.phase, "anonymous");
  assert.equal(session3.accessToken(), null);
  assert.equal(state3.errorMessage, null);
});

test("H5 模式：登出清除内存凭据且不依赖 Bearer，远端失败可安全重试并同步清理其他标签", async () => {
  const bus = createH5Env();
  const stateA = initialAuthState();
  const apiA = createApi();
  const sessionA = createAuthSession(stateA, apiA, createStorage(), Date.now, {
    h5: true,
    tabSyncEnv: bus.env("tab-a"),
  });
  apiA.probe = () => sessionA.accessToken();

  const stateB = initialAuthState();
  const apiB = createApi();
  const sessionB = createAuthSession(stateB, apiB, createStorage(), Date.now, {
    h5: true,
    tabSyncEnv: bus.env("tab-b"),
  });

  const h5Cred = {
    kind: "active",
    user: { id: "u-h5", nickname: "禾伙搭用户", status: "active" },
    accessToken: "at-1",
    accessExpiresAt: "2026-10-25T12:15:00.000Z",
    sessionExpiresAt: "2026-11-24T12:00:00.000Z",
  };
  const pA = sessionA.applySchoolLogin(h5Cred);
  await tick();
  apiA.calls.at(-1).resolve(profile());
  await pA;

  // B 收到同源登录广播后同步建立会话
  await tick();
  assert.equal(stateB.phase, "authenticated");
  apiB.calls.at(-1)?.resolve(profile());
  await tick();

  // A 退出且远端首次失败：本地立清、B 同步清，且支持 retryRemoteLogout 重试
  const logoutPending = sessionA.logout();
  await tick();
  const logoutCall = apiA.calls.at(-1);
  assert.equal(logoutCall.label, "logout");
  assert.equal(
    logoutCall.arg.token,
    null,
    "H5 退出前已清内存 Bearer，走 Cookie+CSRF",
  );
  logoutCall.reject(new RequestError("network", "网络中断"));
  const res1 = await logoutPending;
  assert.equal(res1.remoteRevoked, false);
  assert.equal(stateA.phase, "anonymous");
  assert.equal(stateB.phase, "anonymous");
  assert.equal(sessionB.accessToken(), null);

  const retryPending = sessionA.retryRemoteLogout();
  await tick();
  apiA.calls.at(-1).resolve("");
  const res2 = await retryPending;
  assert.equal(res2.remoteRevoked, true);
});

test("Android Keystore 会话：成功保存、轮换覆盖密文、写失败清退、401/禁用/重放/登出清理及防旧请求覆盖", async () => {
  let failWrite = false;
  const portState = { cipher: null, writes: 0, removes: 0 };
  const port = {
    readCipher: () => portState.cipher,
    writeCipher(payload) {
      if (failWrite) throw new KeystorePortError("STORAGE_IO_FAILED");
      portState.cipher = payload;
      portState.writes += 1;
    },
    removeCipher() {
      portState.cipher = null;
      portState.removes += 1;
    },
    encrypt(plain) {
      return `v1:${Buffer.from("iv").toString("base64")}:${Buffer.from(plain).toString("base64")}`;
    },
    decrypt(payload) {
      const parts = /^v1:([^:]+):([^:]+)$/.exec(payload);
      if (!parts) throw new KeystorePortError("DECRYPT_FAILED");
      return Buffer.from(parts[2], "base64").toString();
    },
  };
  const storage = createKeystoreAuthStorage(port);
  const state = initialAuthState();
  const api = createApi();
  const session = createAuthSession(state, api, storage, Date.now, {
    h5: false,
  });
  api.probe = () => session.accessToken();

  // 1. 首次登录保存密文，accessToken 只留内存
  const loginP = session.applySchoolLogin(
    credential({ accessToken: "at-1", refreshToken: "rt-1" }),
  );
  await tick();
  api.calls.at(-1).resolve(profile());
  await loginP;
  assert.match(portState.cipher, /^v1:/);
  assert.doesNotMatch(portState.cipher, /rt-1|at-1/);
  assert.equal(storage.read(), "rt-1");
  assert.equal(session.accessToken(), "at-1");
  assert.equal(state.storageDegraded, false);

  // 2. 令牌刷新：请求体传 rt-1，成功后覆盖密文为 rt-2
  const refreshP = session.refresh();
  assert.equal(api.calls.at(-1).label, "refresh");
  assert.equal(api.calls.at(-1).arg, "rt-1");
  api.calls
    .at(-1)
    .resolve(credential({ accessToken: "at-2", refreshToken: "rt-2" }));
  assert.equal(await refreshP, "at-2");
  assert.equal(storage.read(), "rt-2");
  assert.equal(portState.writes, 2);

  // 3. 轮换写失败清退旧密文并置位 storageDegraded，保留本次内存会话
  failWrite = true;
  const refreshFailWrite = session.refresh();
  api.calls
    .at(-1)
    .resolve(credential({ accessToken: "at-3", refreshToken: "rt-3" }));
  assert.equal(await refreshFailWrite, "at-3");
  assert.equal(portState.cipher, null, "写失败必须清退旧密文防重放");
  assert.equal(storage.read(), null);
  assert.equal(state.storageDegraded, true);
  assert.equal(state.storageErrorCode, "STORAGE_IO_FAILED");
  assert.equal(state.phase, "authenticated");
  assert.equal(session.accessToken(), "at-3");

  // 4. 登出清除内存与存储；退出期间在途旧刷新不得覆盖新状态
  failWrite = false;
  const loginP2 = session.applySchoolLogin(
    credential({ accessToken: "at-4", refreshToken: "rt-4" }),
  );
  await tick();
  api.calls.at(-1).resolve(profile());
  await loginP2;
  assert.equal(storage.read(), "rt-4");

  const staleRefresh = session.refresh();
  const staleCall = api.calls.at(-1);
  const logoutP = session.logout();
  api.calls.at(-1).resolve("");
  await logoutP;
  assert.equal(state.phase, "anonymous");
  assert.equal(session.accessToken(), null);
  assert.equal(portState.cipher, null);

  // 迟到的旧刷新返回：被代次拦截，不得写回登录态或密文
  staleCall.resolve(
    credential({ accessToken: "at-stale", refreshToken: "rt-stale" }),
  );
  await assert.rejects(staleRefresh, (err) => err.kind === "cancelled");
  assert.equal(state.phase, "anonymous");
  assert.equal(session.accessToken(), null);
  assert.equal(portState.cipher, null);

  // 5. 刷新遇到 403 账号受限（禁用）清理密文与内存会话
  const loginP3 = session.applySchoolLogin(
    credential({ accessToken: "at-5", refreshToken: "rt-5" }),
  );
  await tick();
  api.calls.at(-1).resolve(profile());
  await loginP3;
  const restrictedRefresh = session.refresh();
  api.calls.at(-1).reject(
    new RequestError("http", "账号受限", {
      statusCode: 403,
      code: "ACCOUNT_RESTRICTED",
    }),
  );
  await assert.rejects(restrictedRefresh);
  assert.equal(state.phase, "anonymous");
  assert.equal(session.accessToken(), null);
  assert.equal(portState.cipher, null);
  assert.match(state.errorMessage, /账号当前受限/);

  // 6. 冷启动无密文保持游客态且不发请求
  await session.restore();
  assert.equal(state.phase, "anonymous");
});
