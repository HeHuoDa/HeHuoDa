import { describe, expect, it, vi } from "vitest";
import {
  createH5TabSync,
  type H5BroadcastChannelLike,
  type H5CoordRecord,
  type H5CoordStorage,
  type H5LocksLike,
} from "../src/auth/h5-tab-sync";
import { RequestError } from "../src/auth/http";

function createTestBus() {
  const channels = new Set<{
    onmessage: ((event: { data: unknown }) => void) | null;
    closed: boolean;
  }>();
  const createChannel = (): H5BroadcastChannelLike => {
    const ch = {
      closed: false,
      onmessage: null as ((event: { data: unknown }) => void) | null,
      postMessage(message: unknown) {
        for (const peer of channels) {
          if (peer !== ch && !peer.closed) {
            peer.onmessage?.({ data: message });
          }
        }
      },
      close() {
        ch.closed = true;
        channels.delete(ch);
      },
    };
    channels.add(ch);
    return ch;
  };
  let lockTail = Promise.resolve();
  const locks: H5LocksLike = {
    async request<T>(_name: string, callback: () => Promise<T>): Promise<T> {
      const prev = lockTail;
      let release!: () => void;
      lockTail = new Promise<void>((r) => {
        release = r;
      });
      await prev;
      try {
        return await callback();
      } finally {
        release();
      }
    },
  };
  let stored: H5CoordRecord | null = null;
  const coordStorage: H5CoordStorage = {
    read: () => (stored ? { ...stored } : null),
    write: (r) => {
      stored = { ...r };
    },
  };
  return {
    createChannel,
    locks,
    coordStorage,
    getStored: () => stored,
    setStored: (r: H5CoordRecord | null) => {
      stored = r;
    },
  };
}

const h5Cred = (at = "at-new") => ({
  kind: "active" as const,
  user: { id: "u1", nickname: "禾伙搭用户", status: "active" as const },
  accessToken: at,
  accessExpiresAt: "2099-01-01T00:15:00.000Z",
  sessionExpiresAt: "2099-02-01T00:00:00.000Z",
});

describe("H5 多标签会话协调", () => {
  it("双标签同时续期仅发一次刷新请求，协调记录不含任何身份或凭据", async () => {
    const bus = createTestBus();
    let refreshCount = 0;

    const tab1 = createH5TabSync(
      {
        currentAccessToken: () => "at-old",
        onRemoteRefresh: vi.fn(),
        onRemoteLogin: vi.fn(),
        onRemoteLogout: vi.fn(),
        onRemoteInvalidated: vi.fn(),
      },
      {
        isSecureContext: true,
        locks: bus.locks,
        createChannel: bus.createChannel,
        coordStorage: bus.coordStorage,
        tabId: "tab-1",
      },
    );
    const tab2 = createH5TabSync(
      {
        currentAccessToken: () => "at-old",
        onRemoteRefresh: vi.fn(),
        onRemoteLogin: vi.fn(),
        onRemoteLogout: vi.fn(),
        onRemoteInvalidated: vi.fn(),
      },
      {
        isSecureContext: true,
        locks: bus.locks,
        createChannel: bus.createChannel,
        coordStorage: bus.coordStorage,
        tabId: "tab-2",
      },
    );

    const runRefresh = async () => {
      refreshCount += 1;
      await new Promise((r) => setTimeout(r, 15));
      return h5Cred("at-rotated");
    };

    const [r1, r2] = await Promise.all([
      tab1.coordinateRefresh(runRefresh, {
        reason: "retry",
        failedAccessToken: "at-old",
      }),
      tab2.coordinateRefresh(runRefresh, {
        reason: "retry",
        failedAccessToken: "at-old",
      }),
    ]);

    expect(refreshCount).toBe(1);
    expect(r1.kind).toBe("refreshed");
    expect(r2.kind).toBe("adopted");
    const serialized = JSON.stringify(bus.getStored());
    expect(serialized).not.toContain("at-rotated");
    expect(serialized).not.toContain("u1");
    tab1.dispose();
    tab2.dispose();
  });

  it("主标签崩溃或广播迟到超时时停止重复续期，退出后其他标签及时清除且不被旧消息复活", async () => {
    const bus = createTestBus();
    bus.setStored({
      seq: 3,
      roundId: "crashed-round",
      status: "running",
      ownerTabId: "tab-dead",
      logoutSeq: 0,
      updatedAt: Date.now(),
    });

    const onRemoteLogout = vi.fn();
    const onRemoteRefresh = vi.fn();
    const onRemoteLogin = vi.fn();

    const tab1 = createH5TabSync(
      {
        currentAccessToken: () => null,
        onRemoteRefresh,
        onRemoteLogin,
        onRemoteLogout,
        onRemoteInvalidated: vi.fn(),
      },
      {
        isSecureContext: true,
        locks: bus.locks,
        createChannel: bus.createChannel,
        coordStorage: bus.coordStorage,
        tabId: "tab-1",
      },
    );
    let refreshCalls = 0;
    const crashedOutcome = await tab1.coordinateRefresh(
      async () => {
        refreshCalls += 1;
        return h5Cred();
      },
      { reason: "restore" },
    );
    expect(crashedOutcome.kind).toBe("unknown");
    expect(refreshCalls).toBe(0);

    // 换号登录与退出广播
    const tab2 = createH5TabSync(
      {
        currentAccessToken: () => "at-2",
        onRemoteRefresh: vi.fn(),
        onRemoteLogin: vi.fn(),
        onRemoteLogout: vi.fn(),
        onRemoteInvalidated: vi.fn(),
      },
      {
        isSecureContext: true,
        locks: bus.locks,
        createChannel: bus.createChannel,
        coordStorage: bus.coordStorage,
        tabId: "tab-2",
      },
    );

    await tab2.coordinateLogout(async () => {});
    expect(onRemoteLogout).toHaveBeenCalledTimes(1);

    // 退出后，迟到或更低 seq 的刷新成功消息不得复活 tab1 身份
    const staleChannel = bus.createChannel();
    staleChannel.postMessage({
      kind: "refresh-result",
      seq: 1,
      roundId: "old-round",
      senderTabId: "tab-stale",
      outcome: "succeeded",
      credential: h5Cred("at-ghost"),
    });
    expect(onRemoteRefresh).not.toHaveBeenCalled();

    // notifyLogin 通知其他标签登录且不倒退共享 logoutSeq
    const beforeLogoutSeq = bus.getStored()!.logoutSeq;
    tab2.notifyLogin(h5Cred("at-user-b"));
    expect(onRemoteLogin).toHaveBeenCalledTimes(1);
    expect(bus.getStored()!.logoutSeq).toBe(beforeLogoutSeq);

    // 协调不可用环境降级返回 unsupported，不抛未捕获异常
    const unsupported = createH5TabSync(
      {
        currentAccessToken: () => null,
        onRemoteRefresh: vi.fn(),
        onRemoteLogin: vi.fn(),
        onRemoteLogout: vi.fn(),
        onRemoteInvalidated: vi.fn(),
      },
      { isSecureContext: false, locks: null, createChannel: null },
    );
    expect(unsupported.isSupported()).toBe(false);
    expect(
      (
        await unsupported.coordinateRefresh(async () => h5Cred(), {
          reason: "restore",
        })
      ).kind,
    ).toBe("unsupported");

    // 429 与轮换前 503 写入 coordStorage：第二标签并发/短窗内直接识别等待态，forceRetry 与超时后可重新尝试恢复
    let fakeNow = 10_000;
    const rateBus = createTestBus();
    const rateTab1 = createH5TabSync(
      {
        currentAccessToken: () => "at-old",
        onRemoteRefresh: vi.fn(),
        onRemoteLogin: vi.fn(),
        onRemoteLogout: vi.fn(),
        onRemoteInvalidated: vi.fn(),
      },
      {
        isSecureContext: true,
        locks: rateBus.locks,
        createChannel: rateBus.createChannel,
        coordStorage: rateBus.coordStorage,
        now: () => fakeNow,
        tabId: "rate-1",
      },
    );
    const rateTab2 = createH5TabSync(
      {
        currentAccessToken: () => "at-old",
        onRemoteRefresh: vi.fn(),
        onRemoteLogin: vi.fn(),
        onRemoteLogout: vi.fn(),
        onRemoteInvalidated: vi.fn(),
      },
      {
        isSecureContext: true,
        locks: rateBus.locks,
        createChannel: rateBus.createChannel,
        coordStorage: rateBus.coordStorage,
        now: () => fakeNow,
        tabId: "rate-2",
      },
    );
    const rateRes = await rateTab1.coordinateRefresh(
      async () => {
        throw new RequestError("http", "限流", {
          statusCode: 429,
          code: "TOO_MANY_REQUESTS",
          details: { retryAfterSeconds: 20 },
        });
      },
      { reason: "retry", failedAccessToken: "at-old" },
    );
    expect(rateRes.kind).toBe("rate-limited");
    expect(rateBus.getStored()?.status).toBe("rate_limited");
    expect(rateBus.getStored()?.retryUntil).toBe(30_000);
    // 第二标签在限流窗内 restore 不发请求直接返回 rate-limited
    let tab2Calls = 0;
    const tab2Rate = await rateTab2.coordinateRefresh(
      async () => {
        tab2Calls += 1;
        return h5Cred();
      },
      { reason: "restore" },
    );
    expect(tab2Rate.kind).toBe("rate-limited");
    expect(tab2Calls).toBe(0);

    // 轮换前 503 + WECHAT_LOGIN_UNAVAILABLE：并发短窗内拦截，forceRetry 或冷却到期后恢复执行刷新
    let svcCalls = 0;
    const svcRes = await rateTab1.coordinateRefresh(
      async () => {
        svcCalls += 1;
        throw new RequestError("http", "维护", {
          statusCode: 503,
          code: "WECHAT_LOGIN_UNAVAILABLE",
        });
      },
      { reason: "retry", failedAccessToken: "at-old" },
    );
    expect(svcRes.kind).toBe("service-unavailable");
    expect(rateBus.getStored()?.status).toBe("service_unavailable");
    const tab2Svc = await rateTab2.coordinateRefresh(
      async () => {
        svcCalls += 1;
        return h5Cred("at-should-not-run");
      },
      { reason: "restore" },
    );
    expect(tab2Svc.kind).toBe("service-unavailable");
    expect(svcCalls).toBe(1);

    // 点击重试恢复（forceRetry: true）与自然冷却到期（fakeNow += 6000）都必须真正重发刷新并成功恢复
    const recoveredSvc = await rateTab1.coordinateRefresh(
      async () => {
        svcCalls += 1;
        return h5Cred("at-recovered");
      },
      { reason: "restore", forceRetry: true },
    );
    expect(svcCalls).toBe(2);
    expect(recoveredSvc.kind).toBe("refreshed");
    expect(rateBus.getStored()?.status).toBe("succeeded");

    await rateTab1.coordinateRefresh(
      async () => {
        svcCalls += 1;
        throw new RequestError("http", "维护", {
          statusCode: 503,
          code: "WECHAT_LOGIN_UNAVAILABLE",
        });
      },
      { reason: "retry", failedAccessToken: "at-old" },
    );
    fakeNow += 6_000;
    const cooledDownSvc = await rateTab2.coordinateRefresh(
      async () => {
        svcCalls += 1;
        return h5Cred("at-cooled");
      },
      { reason: "restore" },
    );
    expect(cooledDownSvc.kind).toBe("refreshed");
    expect(svcCalls).toBe(4);

    // 通用 403（非 ACCOUNT_RESTRICTED）归类为 unknown，而非 failed
    const forbiddenRes = await rateTab1.coordinateRefresh(
      async () => {
        throw new RequestError("http", "禁止访问", {
          statusCode: 403,
          code: "FORBIDDEN",
        });
      },
      { reason: "retry", failedAccessToken: "at-old" },
    );
    expect(forbiddenRes.kind).toBe("unknown");

    // restore 等锁期间遇其他标签 notifyLogin：应直接采用新登录凭据，绝不将 coordStorage 写回 unknown
    const loginBus = createTestBus();
    const loginTabA = createH5TabSync(
      {
        currentAccessToken: () => null,
        onRemoteRefresh: vi.fn(),
        onRemoteLogin: vi.fn(),
        onRemoteLogout: vi.fn(),
        onRemoteInvalidated: vi.fn(),
      },
      {
        isSecureContext: true,
        locks: loginBus.locks,
        createChannel: loginBus.createChannel,
        coordStorage: loginBus.coordStorage,
        tabId: "login-A",
      },
    );
    const loginTabB = createH5TabSync(
      {
        currentAccessToken: () => null,
        onRemoteRefresh: vi.fn(),
        onRemoteLogin: vi.fn(),
        onRemoteLogout: vi.fn(),
        onRemoteInvalidated: vi.fn(),
      },
      {
        isSecureContext: true,
        locks: loginBus.locks,
        createChannel: loginBus.createChannel,
        coordStorage: loginBus.coordStorage,
        graceMs: 30,
        tabId: "login-B",
      },
    );
    let releaseBlocker!: () => void;
    const blockerDone = loginBus.locks.request("hehuoda:auth:h5", async () => {
      await new Promise<void>((res) => {
        releaseBlocker = res;
      });
    });
    const tabBRestorePromise = loginTabB.coordinateRefresh(
      async () => h5Cred("at-unused"),
      { reason: "restore" },
    );
    await new Promise((r) => setTimeout(r, 5));
    loginTabA.notifyLogin(h5Cred("at-fresh-login"));
    releaseBlocker();
    await blockerDone;
    const adoptedRes = await tabBRestorePromise;
    expect(adoptedRes.kind).toBe("adopted");
    expect(loginBus.getStored()?.status).toBe("succeeded");

    loginTabA.dispose();
    loginTabB.dispose();
    rateTab2.dispose();

    // 主标签广播迟到超时（另一个标签持锁期间完成并把 succeeded 写入 coordStorage，但 BroadcastChannel 迟到超过 graceMs）-> 返回 unknown
    const graceBus = createTestBus();
    const graceTab = createH5TabSync(
      {
        currentAccessToken: () => "at-old",
        onRemoteRefresh: vi.fn(),
        onRemoteLogin: vi.fn(),
        onRemoteLogout: vi.fn(),
        onRemoteInvalidated: vi.fn(),
      },
      {
        isSecureContext: true,
        locks: graceBus.locks,
        createChannel: graceBus.createChannel,
        coordStorage: graceBus.coordStorage,
        graceMs: 15,
        tabId: "grace-1",
      },
    );
    let releaseLockHolder!: () => void;
    const holderDone = graceBus.locks.request("hehuoda:auth:h5", async () => {
      await new Promise<void>((res) => {
        releaseLockHolder = res;
      });
      graceBus.setStored({
        seq: 5,
        roundId: "missing-broadcast",
        status: "succeeded",
        ownerTabId: "tab-other",
        logoutSeq: 0,
        updatedAt: Date.now(),
      });
    });
    const waitTimeoutPromise = graceTab.coordinateRefresh(
      async () => h5Cred(),
      { reason: "retry", failedAccessToken: "at-old" },
    );
    await new Promise((r) => setTimeout(r, 5));
    releaseLockHolder();
    await holderDone;
    const timeoutOutcome = await waitTimeoutPromise;
    expect(timeoutOutcome.kind).toBe("unknown");

    graceTab.dispose();
    rateTab1.dispose();
    staleChannel.close();
    tab1.dispose();
    tab2.dispose();
  });
});
