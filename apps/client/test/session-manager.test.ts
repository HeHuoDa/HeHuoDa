import { describe, expect, it } from "vitest";
import { createAuthApi } from "../src/auth/auth-api";
import { createAuthHttpClient, type HttpTransport } from "../src/auth/http";
import {
  createSessionManager,
  initialSessionState,
} from "../src/auth/session-manager";
import type {
  AsyncAuthStorage,
  AuthStorageErrorCode,
  StorageActionResult,
  StorageReadResult,
} from "../src/auth/storage-types";

interface PersistentDisk {
  token: string | null;
  pendingLogout: boolean;
  inflightRound: string | null;
}

function createTestableStorage(
  disk: PersistentDisk = {
    token: null,
    pendingLogout: false,
    inflightRound: null,
  },
) {
  const counts = {
    reads: 0,
    writes: 0,
    clears: 0,
    beginRefresh: 0,
    commitRefresh: 0,
    abortRefresh: 0,
    beginLogout: 0,
    completeLogout: 0,
  };
  const faults: {
    read?: StorageReadResult;
    writeFail?: AuthStorageErrorCode;
    beginRefreshFail?: AuthStorageErrorCode;
    abortFail?: AuthStorageErrorCode;
    commitFail?: AuthStorageErrorCode;
    beginLogoutFail?: AuthStorageErrorCode;
    completeLogoutFail?: AuthStorageErrorCode;
    delayRead?: Promise<void>;
  } = {};

  let latestGen = 0;

  const okAction = (
    status: string,
    extra: Partial<StorageActionResult> = {},
  ): StorageActionResult => ({
    ok: true,
    status,
    errorCode: null,
    diagnostic: null,
    markerCleared: false,
    keyRevoked: false,
    ...extra,
  });

  const failAction = (
    errorCode: AuthStorageErrorCode,
    stale = false,
  ): StorageActionResult => ({
    ok: false,
    stale,
    status: stale ? "stale" : "unavailable",
    errorCode,
    diagnostic: "fault-injected",
    markerCleared: false,
    keyRevoked: false,
  });

  const storage: AsyncAuthStorage = {
    persistent: true,
    async read(generation) {
      counts.reads += 1;
      if (faults.delayRead) await faults.delayRead;
      if (generation < latestGen) return { status: "stale" };
      if (faults.read) return faults.read;
      if (disk.pendingLogout) {
        disk.token = null;
        disk.inflightRound = null;
        disk.pendingLogout = false;
        counts.clears += 1;
        return { status: "empty", hadPendingLogout: true };
      }
      if (disk.inflightRound) {
        disk.token = null;
        disk.inflightRound = null;
        counts.clears += 1;
        return {
          status: "invalidated",
          errorCode: "PENDING_ROTATION_INTERRUPTED",
          diagnostic: "inflight-refresh-interrupted",
        };
      }
      if (!disk.token) {
        return { status: "empty", hadPendingLogout: false };
      }
      return { status: "available", token: disk.token };
    },
    async write(token, generation) {
      counts.writes += 1;
      if (generation < latestGen) return failAction("STALE_GENERATION", true);
      if (faults.writeFail) return failAction(faults.writeFail);
      disk.token = token;
      return okAction("written");
    },
    async beginRefresh(roundId, generation) {
      counts.beginRefresh += 1;
      if (generation < latestGen) return failAction("STALE_GENERATION", true);
      if (faults.beginRefreshFail) return failAction(faults.beginRefreshFail);
      disk.inflightRound = roundId;
      return okAction("recorded");
    },
    async commitRefresh(token, roundId, generation) {
      counts.commitRefresh += 1;
      if (generation < latestGen) return failAction("STALE_GENERATION", true);
      if (faults.commitFail) {
        // 写回失败必须删除旧凭据防止重放
        disk.token = null;
        counts.clears += 1;
        return failAction(faults.commitFail);
      }
      if (disk.inflightRound !== roundId) {
        return failAction("STORAGE_IO_FAILED");
      }
      disk.token = token;
      disk.inflightRound = null;
      return okAction("written");
    },
    async abortRefresh(_roundId, resultUnknown, generation) {
      counts.abortRefresh += 1;
      if (generation < latestGen) {
        return failAction("STALE_GENERATION", true);
      }
      if (faults.abortFail) {
        return failAction(faults.abortFail);
      }
      if (resultUnknown) {
        disk.token = null;
        counts.clears += 1;
      }
      disk.inflightRound = null;
      return okAction("aborted");
    },
    async beginLogout(generation) {
      counts.beginLogout += 1;
      latestGen = Math.max(latestGen, generation);
      if (faults.beginLogoutFail) return failAction(faults.beginLogoutFail);
      disk.pendingLogout = true;
      return okAction("marked");
    },
    async completeLogout(generation) {
      counts.completeLogout += 1;
      if (generation < latestGen) return failAction("STALE_GENERATION", true);
      if (faults.completeLogoutFail) {
        return failAction(faults.completeLogoutFail);
      }
      disk.token = null;
      disk.inflightRound = null;
      disk.pendingLogout = false;
      counts.clears += 1;
      return okAction("cleared", { markerCleared: true });
    },
    async invalidateGeneration(generation) {
      latestGen = Math.max(latestGen, generation);
      return okAction("invalidated");
    },
  };

  return { disk, counts, faults, storage };
}

const credential = (at = "at-1", rt = "rt-1", uid = "u1") => ({
  kind: "active" as const,
  user: { id: uid, nickname: "禾伙搭用户", status: "active" as const },
  accessToken: at,
  refreshToken: rt,
  accessExpiresAt: "2099-01-01T00:15:00.000Z",
  sessionExpiresAt: "2099-02-01T00:00:00.000Z",
});

const profile = (nickname = "禾伙搭用户", uid = "u1") => ({
  user: { id: uid, nickname, status: "active" as const },
  campus: {
    status: "valid" as const,
    termId: "2026-fall",
    verifiedAt: "2026-10-01T00:00:00.000Z",
    validUntil: "2099-02-01T00:00:00.000Z",
    maskedAccountNumber: "••••56",
  },
  availability: { teaming: false as const },
});

function buildEnv(
  handler: HttpTransport,
  opts: {
    disk?: PersistentDisk;
    offline?: () => boolean;
    now?: () => number;
  } = {},
) {
  const state = initialSessionState();
  const storageEnv = createTestableStorage(opts.disk);
  let managerRef: ReturnType<typeof createSessionManager> | null = null;

  const bare = createAuthHttpClient(handler, () => ({
    baseUrl: "https://api.example/api/v1",
    timeout: 5000,
  }));
  const authed = createAuthHttpClient(
    handler,
    () => ({ baseUrl: "https://api.example/api/v1", timeout: 5000 }),
    {
      accessToken: () => managerRef?.accessToken() ?? null,
      refresh: (failed) => managerRef!.refresh(failed),
      generation: () => state.generation,
    },
  );
  const api = createAuthApi(bare, authed, { h5: false });
  const manager = createSessionManager(
    state,
    api,
    storageEnv.storage,
    opts.now ?? Date.now,
    {
      h5: false,
      isOffline: opts.offline,
    },
  );
  managerRef = manager;
  return { state, api, manager, ...storageEnv };
}

describe("统一异步 SessionManager", () => {
  describe("8 组业务 401 后刷新失败与存储暂障组合", () => {
    const scenarios = [
      {
        name: "429 + TOO_MANY_REQUESTS",
        expectedRefreshHttp: 1,
        expectedWaitingReason: "rate_limit" as const,
        setupFault: () => {},
        refreshResponse: {
          statusCode: 429,
          data: {
            code: "TOO_MANY_REQUESTS",
            message: "限流",
            details: { retryAfterSeconds: 45 },
          },
        },
      },
      {
        name: "轮换前 503 + WECHAT_LOGIN_UNAVAILABLE",
        expectedRefreshHttp: 1,
        expectedWaitingReason: "service" as const,
        setupFault: () => {},
        refreshResponse: {
          statusCode: 503,
          data: {
            code: "WECHAT_LOGIN_UNAVAILABLE",
            message: "通道暂不可用",
          },
        },
      },
      {
        name: "KEYSTORE_UNAVAILABLE",
        expectedRefreshHttp: 0,
        expectedWaitingReason: "storage" as const,
        setupFault: (
          faults: ReturnType<typeof createTestableStorage>["faults"],
        ) => {
          faults.read = {
            status: "unavailable",
            errorCode: "KEYSTORE_UNAVAILABLE",
            diagnostic: "tee-unavailable",
          };
        },
        refreshResponse: null,
      },
      {
        name: "STORAGE_IO_FAILED",
        expectedRefreshHttp: 0,
        expectedWaitingReason: "storage" as const,
        setupFault: (
          faults: ReturnType<typeof createTestableStorage>["faults"],
        ) => {
          faults.read = {
            status: "unavailable",
            errorCode: "STORAGE_IO_FAILED",
            diagnostic: "io-error",
          };
        },
        refreshResponse: null,
      },
    ];

    for (const op of ["profileRead", "nicknameWrite"] as const) {
      for (const s of scenarios) {
        it(`${op === "profileRead" ? "资料读取" : "昵称写入"} 401 后遇到 ${s.name}`, async () => {
          let refreshHttpCalls = 0;
          let businessCalls = 0;

          const env = buildEnv(async (req) => {
            if (req.url.endsWith("/auth/refresh")) {
              refreshHttpCalls += 1;
              return (
                s.refreshResponse ?? {
                  statusCode: 200,
                  data: credential("at-2", "rt-2"),
                }
              );
            }
            if (req.url.endsWith("/auth/me")) {
              businessCalls += 1;
              if (businessCalls === 1) {
                return { statusCode: 200, data: profile() };
              }
              return {
                statusCode: 401,
                data: { code: "UNAUTHORIZED", message: "访问令牌过期" },
              };
            }
            return { statusCode: 404, data: {} };
          });

          await env.manager.applySchoolLogin(credential("at-1", "rt-1"));
          expect(env.state.primaryState).toBe("authenticated");
          expect(env.disk.token).toBe("rt-1");

          businessCalls = 1; // 复位：接下来的调用是测试目标业务请求
          s.setupFault(env.faults);

          if (op === "profileRead") {
            const outcome = await env.manager.reloadProfile();
            expect(outcome).toBe("stale");
          } else {
            await expect(
              env.manager.updateNickname("新昵称"),
            ).rejects.toBeDefined();
          }

          expect(refreshHttpCalls).toBe(s.expectedRefreshHttp);
          expect(env.counts.clears).toBe(0);
          expect(env.disk.token).toBe("rt-1");
          expect(env.state.primaryState).toBe("waiting");
          expect(env.state.waitingReason).toBe(s.expectedWaitingReason);
          // 原始业务请求只发了 1 次（401 那次），没有重放
          expect(businessCalls).toBe(2);
        });
      }
    }
  });

  it("第一次异步读取之前建立单飞控制，并发 401 只读取一次存储和一次刷新", async () => {
    let releaseRead!: () => void;
    let refreshHttpCalls = 0;
    let profileCalls = 0;
    let expireAccessToken = false;

    const env = buildEnv(
      async (req) => {
        if (req.url.endsWith("/auth/refresh")) {
          refreshHttpCalls += 1;
          return { statusCode: 200, data: credential("at-2", "rt-2") };
        }
        if (req.url.endsWith("/auth/me")) {
          profileCalls += 1;
          if (
            expireAccessToken &&
            req.headers?.Authorization === "Bearer at-1"
          ) {
            return { statusCode: 401, data: { code: "UNAUTHORIZED" } };
          }
          return { statusCode: 200, data: profile("并发恢复后") };
        }
        return { statusCode: 404, data: {} };
      },
      { disk: { token: "rt-1", pendingLogout: false, inflightRound: null } },
    );

    await env.manager.applySchoolLogin(credential("at-1", "rt-1"));
    env.counts.reads = 0;
    profileCalls = 0;
    expireAccessToken = true;

    env.faults.delayRead = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });

    const p1 = env.api.profile().promise;
    const p2 = env.api.profile().promise;
    await new Promise((r) => setTimeout(r, 10));
    expect(env.counts.reads).toBe(1);

    releaseRead();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.user.nickname).toBe("并发恢复后");
    expect(r2.user.nickname).toBe("并发恢复后");
    expect(env.counts.reads).toBe(1);
    expect(refreshHttpCalls).toBe(1);
    expect(profileCalls).toBe(4);
    expect(env.disk.token).toBe("rt-2");
  });

  it("覆盖三个进程中断阶段：真实挂起发送前/提交后强停、与写回失败", async () => {
    const sharedDisk: PersistentDisk = {
      token: "rt-K1",
      pendingLogout: false,
      inflightRound: null,
    };

    // 阶段 1：挂起于 beginRefresh 落盘后、refresh 请求发出前模拟进程强停
    let releaseBeforeNet!: () => void;
    const preNetStorage = createTestableStorage(sharedDisk).storage;
    const origBegin = preNetStorage.beginRefresh;
    preNetStorage.beginRefresh = async (roundId, gen) => {
      const r = await origBegin(roundId, gen);
      await new Promise<void>((res) => {
        releaseBeforeNet = res;
      });
      return r;
    };
    let refreshCalls = 0;
    const crashBeforeSendState = initialSessionState();
    const crashBeforeSendHttp = createAuthHttpClient(
      async () => {
        refreshCalls += 1;
        return { statusCode: 200, data: credential() };
      },
      () => ({ baseUrl: "/api/v1", timeout: 5000 }),
    );
    const crashBeforeSend = createSessionManager(
      crashBeforeSendState,
      createAuthApi(crashBeforeSendHttp, crashBeforeSendHttp, { h5: false }),
      preNetStorage,
      () => 1_000,
      { h5: false },
    );
    const pending1 = crashBeforeSend.restore();
    await new Promise((r) => setTimeout(r, 10));
    expect(sharedDisk.inflightRound).not.toBeNull();
    expect(refreshCalls).toBe(0);
    // 强停后新进程重启
    crashBeforeSendState.generation = 999; // 模拟进程销毁不再继续跑完
    releaseBeforeNet();
    await pending1;

    const afterCrash1 = buildEnv(
      async () => {
        refreshCalls += 1;
        return { statusCode: 200, data: credential() };
      },
      { disk: sharedDisk },
    );
    await afterCrash1.manager.restore();
    expect(refreshCalls).toBe(0);
    expect(sharedDisk.token).toBeNull();
    expect(sharedDisk.inflightRound).toBeNull();
    expect(afterCrash1.state.primaryState).toBe("guest");
    expect(afterCrash1.state.guestReason).toBe("pending_rotation");

    // 阶段 2：挂起于服务端已轮换返回响应前强停 -> 重启绝不重放 K1
    sharedDisk.token = "rt-K1";
    sharedDisk.inflightRound = null;
    let releaseServer!: () => void;
    const envCrash2 = buildEnv(
      async (req) => {
        if (req.url.endsWith("/auth/refresh")) {
          await new Promise<void>((res) => {
            releaseServer = res;
          });
          return { statusCode: 200, data: credential("at-K2", "rt-K2") };
        }
        return { statusCode: 200, data: profile() };
      },
      { disk: sharedDisk },
    );
    const pending2 = envCrash2.manager.restore();
    await new Promise((r) => setTimeout(r, 10));
    expect(sharedDisk.inflightRound).not.toBeNull();
    envCrash2.state.generation = 999;
    releaseServer();
    await pending2;

    const afterCrash2 = buildEnv(
      async () => {
        refreshCalls += 1;
        return { statusCode: 200, data: credential() };
      },
      { disk: sharedDisk },
    );
    await afterCrash2.manager.restore();
    expect(refreshCalls).toBe(0);
    expect(sharedDisk.token).toBeNull();
    expect(afterCrash2.state.primaryState).toBe("guest");
    expect(afterCrash2.state.guestReason).toBe("pending_rotation");

    // 阶段 3：服务端成功返回 K2 但写回失败 -> 保留当前内存身份并提示重启需重登，且旧 K1 已清除
    sharedDisk.token = "rt-K1";
    sharedDisk.inflightRound = null;
    const env3 = buildEnv(
      async (req) => {
        if (req.url.endsWith("/auth/refresh")) {
          return { statusCode: 200, data: credential("at-K2", "rt-K2") };
        }
        return { statusCode: 200, data: profile() };
      },
      { disk: sharedDisk },
    );
    env3.faults.commitFail = "STORAGE_IO_FAILED";
    await env3.manager.restore();
    expect(env3.state.primaryState).toBe("authenticated");
    expect(env3.manager.accessToken()).toBe("at-K2");
    expect(env3.state.storageDegraded).toBe(true);
    expect(sharedDisk.token).toBeNull();
  });

  it("冷启动断网保留凭据，回网后合并恢复一次；限流等待期不因回前台绕过", async () => {
    let offline = true;
    let nowMs = 1_000_000;
    let refreshCalls = 0;

    const env = buildEnv(
      async (req) => {
        if (req.url.endsWith("/auth/refresh")) {
          refreshCalls += 1;
          if (refreshCalls === 1) {
            return {
              statusCode: 429,
              data: {
                code: "TOO_MANY_REQUESTS",
                details: { retryAfterSeconds: 30 },
              },
            };
          }
          return { statusCode: 200, data: credential("at-2", "rt-2") };
        }
        return { statusCode: 200, data: profile() };
      },
      {
        disk: { token: "rt-1", pendingLogout: false, inflightRound: null },
        offline: () => offline,
        now: () => nowMs,
      },
    );

    await env.manager.restore();
    expect(env.state.primaryState).toBe("waiting");
    expect(env.state.waitingReason).toBe("offline");
    expect(env.disk.token).toBe("rt-1");
    expect(refreshCalls).toBe(0);

    // 恢复联网并回前台，触发第一次刷新遇到 429
    offline = false;
    await Promise.all([
      env.manager.resumePendingRestore(),
      env.manager.resumePendingRestore(),
    ]);
    expect(refreshCalls).toBe(1);
    expect(env.state.primaryState).toBe("waiting");
    expect(env.state.waitingReason).toBe("rate_limit");
    expect(env.disk.token).toBe("rt-1");

    // 限流窗口内再次切前台不得绕过等待
    nowMs += 5_000;
    await env.manager.resumePendingRestore();
    expect(refreshCalls).toBe(1);

    // 超过限流时间后第二轮恢复成功
    nowMs += 30_000;
    await env.manager.resumePendingRestore();
    expect(refreshCalls).toBe(2);
    expect(env.state.primaryState).toBe("authenticated");
    expect(env.disk.token).toBe("rt-2");
  });

  it("通用 503、通用 403、发送后超时、重放/失效/受限、30天过期与资料读取超时分别正确处理", async () => {
    const { RequestError } = await import("../src/auth/http");

    // 1. 通用 503（非 WECHAT_LOGIN_UNAVAILABLE）按结果未知清理
    const env503 = buildEnv(
      async () => ({
        statusCode: 503,
        data: { code: "BAD_GATEWAY", message: "网关异常" },
      }),
      { disk: { token: "rt-1", pendingLogout: false, inflightRound: null } },
    );
    await env503.manager.restore();
    expect(env503.state.primaryState).toBe("guest");
    expect(env503.state.guestReason).toBe("unknown_refresh");
    expect(env503.disk.token).toBeNull();

    // 2. 通用 403 与发送后超时按结果未知清理，禁止再次重放
    const env403 = buildEnv(
      async () => ({
        statusCode: 403,
        data: { code: "FORBIDDEN", message: "拒绝访问" },
      }),
      { disk: { token: "rt-1", pendingLogout: false, inflightRound: null } },
    );
    await env403.manager.restore();
    expect(env403.state.primaryState).toBe("guest");
    expect(env403.state.guestReason).toBe("unknown_refresh");
    expect(env403.disk.token).toBeNull();

    const envTimeout = buildEnv(
      async () => {
        throw new RequestError("timeout", "刷新超时");
      },
      { disk: { token: "rt-1", pendingLogout: false, inflightRound: null } },
    );
    await envTimeout.manager.restore();
    expect(envTimeout.state.primaryState).toBe("guest");
    expect(envTimeout.state.guestReason).toBe("unknown_refresh");
    expect(envTimeout.disk.token).toBeNull();

    // 3. REFRESH_TOKEN_REPLAY / INVALID_REFRESH_TOKEN / ACCOUNT_RESTRICTED 明确失效清理
    for (const [code, expectedReason] of [
      ["REFRESH_TOKEN_REPLAY", "relogin_required"],
      ["INVALID_REFRESH_TOKEN", "relogin_required"],
      ["ACCOUNT_RESTRICTED", "restricted"],
    ] as const) {
      const envInvalid = buildEnv(
        async () => ({
          statusCode: code === "ACCOUNT_RESTRICTED" ? 403 : 401,
          data: { code, message: code },
        }),
        { disk: { token: "rt-1", pendingLogout: false, inflightRound: null } },
      );
      await envInvalid.manager.restore();
      expect(envInvalid.state.primaryState).toBe("guest");
      expect(envInvalid.state.guestReason).toBe(expectedReason);
      expect(envInvalid.disk.token).toBeNull();
    }

    // 4. 资料读取遇到 401（续期后重发仍 401）或 ACCOUNT_RESTRICTED 时，clearConfirmedSession 必须真正清理本地密文且不被推代次拦截
    const envProfile401 = buildEnv(
      async (req) => {
        if (req.url.endsWith("/auth/refresh")) {
          return { statusCode: 200, data: credential("at-2", "rt-2") };
        }
        if (req.url.endsWith("/auth/me")) {
          return { statusCode: 401, data: { code: "INVALID_REFRESH_TOKEN" } };
        }
        return { statusCode: 200, data: profile() };
      },
      { disk: { token: null, pendingLogout: false, inflightRound: null } },
    );
    await envProfile401.manager.applySchoolLogin(credential("at-1", "rt-1"));
    await new Promise((r) => setTimeout(r, 10));
    expect(envProfile401.state.primaryState).toBe("guest");
    expect(envProfile401.state.guestReason).toBe("relogin_required");
    expect(envProfile401.disk.token).toBeNull();

    const envProfileRestricted = buildEnv(
      async (req) => {
        if (req.url.endsWith("/auth/me")) {
          return { statusCode: 403, data: { code: "ACCOUNT_RESTRICTED" } };
        }
        return { statusCode: 200, data: profile() };
      },
      { disk: { token: null, pendingLogout: false, inflightRound: null } },
    );
    await envProfileRestricted.manager.applySchoolLogin(
      credential("at-1", "rt-1"),
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(envProfileRestricted.state.primaryState).toBe("guest");
    expect(envProfileRestricted.state.guestReason).toBe("restricted");
    expect(envProfileRestricted.disk.token).toBeNull();

    // 5. 30 天绝对会话过期 expireIfNeeded 触发退出并清理本地密文
    let nowMs = Date.parse("2026-10-01T00:00:00.000Z");
    const envExpire = buildEnv(
      async () => ({ statusCode: 200, data: profile() }),
      {
        disk: { token: null, pendingLogout: false, inflightRound: null },
        now: () => nowMs,
      },
    );
    await envExpire.manager.applySchoolLogin({
      ...credential("at-exp", "rt-exp"),
      sessionExpiresAt: "2026-10-31T00:00:00.000Z",
    });
    expect(envExpire.manager.expireIfNeeded()).toBe(false);
    nowMs = Date.parse("2026-10-31T00:00:01.000Z");
    expect(envExpire.manager.expireIfNeeded()).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(envExpire.state.primaryState).toBe("guest");
    expect(envExpire.state.guestReason).toBe("expired");
    expect(envExpire.disk.token).toBeNull();

    // 6. 资料读取超时不清会话
    const envProfileTimeout = buildEnv(async (req) => {
      if (req.url.endsWith("/auth/me")) {
        throw new RequestError("timeout", "资料读取超时");
      }
      return { statusCode: 200, data: profile() };
    });
    await envProfileTimeout.manager.applySchoolLogin(
      credential("at-1", "rt-1"),
    );
    expect(envProfileTimeout.state.primaryState).toBe("authenticated");
    expect(envProfileTimeout.state.profileError).toContain("超时");
    expect(envProfileTimeout.disk.token).toBe("rt-1");
  });

  it("退出双重删除失败保留保护、标记不可写明确警告，且换号隔离旧写入", async () => {
    const sharedDisk: PersistentDisk = {
      token: null,
      pendingLogout: false,
      inflightRound: null,
    };
    const env = buildEnv(async () => ({ statusCode: 200, data: profile() }), {
      disk: sharedDisk,
    });
    await env.manager.applySchoolLogin(credential("at-1", "rt-1"));

    // 模拟双重失败：completeLogout 失败，保留 pendingLogout 保护
    env.faults.completeLogoutFail = "STORAGE_IO_FAILED";
    const logoutRes = await env.manager.logout();
    expect(logoutRes.localCleared).toBe(false);
    expect(env.state.logoutCleanupUnconfirmed).toBe(true);
    expect(sharedDisk.pendingLogout).toBe(true);

    // 重启后先补清理再回到 guest(logged_out)，绝不恢复 rt-1
    const restarted = buildEnv(
      async () => ({ statusCode: 200, data: profile() }),
      { disk: sharedDisk },
    );
    await restarted.manager.restore();
    expect(restarted.state.primaryState).toBe("guest");
    expect(restarted.state.guestReason).toBe("logged_out");
    expect(sharedDisk.token).toBeNull();

    // 退出标记也写不下且远端撤销失败时明确提示清理未确认
    const envUnconfirmed = buildEnv(
      async (req) => {
        if (req.url.endsWith("/auth/logout")) {
          return { statusCode: 500, data: {} };
        }
        return { statusCode: 200, data: profile() };
      },
      { disk: { token: null, pendingLogout: false, inflightRound: null } },
    );
    await envUnconfirmed.manager.applySchoolLogin(credential("at-2", "rt-2"));
    envUnconfirmed.faults.beginLogoutFail = "STORAGE_IO_FAILED";
    envUnconfirmed.faults.completeLogoutFail = "STORAGE_IO_FAILED";
    const critical = await envUnconfirmed.manager.logout();
    expect(critical.localCleared).toBe(false);
    expect(critical.remoteRevoked).toBe(false);
    expect(envUnconfirmed.state.logoutCleanupUnconfirmed).toBe(true);
    expect(critical.message).toContain("清理未确认");

    // 换号隔离：账号 A 在挂起写入期间用户切换登录账号 B，账号 A 的迟到写入绝不得覆盖账号 B 凭据
    const switchDisk: PersistentDisk = {
      token: null,
      pendingLogout: false,
      inflightRound: null,
    };
    const switchStorage = createTestableStorage(switchDisk).storage;
    const origWrite = switchStorage.write;
    let releaseWriteA!: () => void;
    let writes = 0;
    switchStorage.write = async (token, generation) => {
      writes += 1;
      if (writes === 1) {
        await new Promise<void>((r) => {
          releaseWriteA = r;
        });
      }
      return origWrite(token, generation);
    };
    const switchState = initialSessionState();
    const switchHttp = createAuthHttpClient(
      async () => ({ statusCode: 200, data: profile() }),
      () => ({ baseUrl: "/api/v1", timeout: 5000 }),
    );
    const switchManager = createSessionManager(
      switchState,
      createAuthApi(switchHttp, switchHttp, { h5: false }),
      switchStorage,
      () => 1_000,
      { h5: false },
    );
    const loginA = switchManager.applySchoolLogin(credential("at-A", "rt-A"));
    await new Promise((r) => setTimeout(r, 10));
    await switchManager.applySchoolLogin(credential("at-B", "rt-B"));
    releaseWriteA();
    await expect(loginA).rejects.toMatchObject({ kind: "cancelled" });
    expect(switchDisk.token).toBe("rt-B");
    expect(switchManager.accessToken()).toBe("at-B");

    // 429 后 abortRefresh 失败 -> 进入 waiting(storage) 且保留磁盘在途记录
    const abortFailDisk: PersistentDisk = {
      token: "rt-1",
      pendingLogout: false,
      inflightRound: null,
    };
    const abortFailEnv = buildEnv(
      async (req) => {
        if (req.url.endsWith("/auth/refresh")) {
          return {
            statusCode: 429,
            data: {
              code: "TOO_MANY_REQUESTS",
              details: { retryAfterSeconds: 30 },
            },
          };
        }
        return { statusCode: 200, data: profile() };
      },
      { disk: abortFailDisk },
    );
    abortFailEnv.faults.abortFail = "STORAGE_IO_FAILED";
    await abortFailEnv.manager.restore();
    expect(abortFailEnv.state.primaryState).toBe("waiting");
    expect(abortFailEnv.state.waitingReason).toBe("storage");
    expect(abortFailDisk.inflightRound).not.toBeNull();

    // H5：503 轮换前进入 waiting(service) 后点击 retry 可恢复，且 restoring 期间 logout 触发远端撤销与跨标签广播
    const posted: unknown[] = [];
    const locks = {
      request: async <T>(_name: string, cb: () => Promise<T>) => cb(),
    };
    const createChannel = () => ({
      onmessage: null,
      postMessage: (m: unknown) => posted.push(m),
      close: () => {},
    });
    let h5RefreshCount = 0;
    let releaseRestoringRefresh!: () => void;
    let h5LogoutCount = 0;
    const h5Coord: { rec: unknown } = { rec: null };
    const h5Transport: HttpTransport = async (opt) => {
      if (opt.url.endsWith("/auth/refresh")) {
        h5RefreshCount += 1;
        if (h5RefreshCount === 1) {
          return {
            statusCode: 503,
            data: { code: "WECHAT_LOGIN_UNAVAILABLE", message: "维护" },
          };
        }
        if (h5RefreshCount === 2) {
          return {
            statusCode: 200,
            data: {
              kind: "active",
              user: profile().user,
              accessToken: "at-h5-ok",
              accessExpiresAt: "2099-01-01T00:15:00.000Z",
              sessionExpiresAt: "2099-02-01T00:00:00.000Z",
            },
          };
        }
        await new Promise<void>((res) => {
          releaseRestoringRefresh = res;
        });
        return { statusCode: 401, data: { code: "INVALID_REFRESH_TOKEN" } };
      }
      if (opt.url.endsWith("/auth/logout")) {
        h5LogoutCount += 1;
        return { statusCode: 204, data: null };
      }
      return { statusCode: 200, data: profile() };
    };
    const h5State = initialSessionState();
    const h5Http = createAuthHttpClient(h5Transport, () => ({
      baseUrl: "/api/v1",
      timeout: 5000,
    }));
    const h5Manager = createSessionManager(
      h5State,
      createAuthApi(h5Http, h5Http, { h5: true }),
      createTestableStorage().storage,
      () => 1_000,
      {
        h5: true,
        tabSyncEnv: {
          isSecureContext: true,
          locks,
          createChannel,
          coordStorage: {
            read: () =>
              h5Coord.rec as ReturnType<
                NonNullable<
                  Parameters<typeof createSessionManager>[4]
                >["tabSyncEnv"] extends { coordStorage?: infer S }
                  ? S extends { read(): infer R }
                    ? () => R
                    : never
                  : never
              >,
            write: (r) => {
              h5Coord.rec = r;
            },
          },
        },
      },
    );
    await h5Manager.restore();
    expect(h5State.primaryState).toBe("waiting");
    expect(h5State.waitingReason).toBe("service");
    await h5Manager.resumePendingRestore();
    expect(h5State.primaryState).toBe("authenticated");
    expect(h5Manager.accessToken()).toBe("at-h5-ok");

    // 冷启动处于 restoring 态中途点击退出 -> 触发 H5 远端撤销与 logout 广播
    h5Coord.rec = null;
    const restoringState = initialSessionState();
    const restoringManager = createSessionManager(
      restoringState,
      createAuthApi(h5Http, h5Http, { h5: true }),
      createTestableStorage().storage,
      () => 1_000,
      {
        h5: true,
        tabSyncEnv: {
          isSecureContext: true,
          locks,
          createChannel,
          coordStorage: {
            read: () =>
              h5Coord.rec as ReturnType<
                NonNullable<
                  Parameters<typeof createSessionManager>[4]
                >["tabSyncEnv"] extends { coordStorage?: infer S }
                  ? S extends { read(): infer R }
                    ? () => R
                    : never
                  : never
              >,
            write: (r) => {
              h5Coord.rec = r;
            },
          },
        },
      },
    );
    const restoringPromise = restoringManager.restore();
    await new Promise((r) => setTimeout(r, 5));
    expect(restoringState.primaryState).toBe("restoring");
    const logoutDuringRestore = await restoringManager.logout();
    expect(logoutDuringRestore.remoteRevoked).toBe(true);
    expect(h5LogoutCount).toBe(1);
    expect(posted.some((m) => (m as { kind?: string }).kind === "logout")).toBe(
      true,
    );
    releaseRestoringRefresh();
    await restoringPromise;
  });
});
