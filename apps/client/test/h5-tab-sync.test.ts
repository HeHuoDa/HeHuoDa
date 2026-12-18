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

  it("历史凭据缓存生命周期受控、按退出/换号/失效/dispose 及时释放，且不破坏并发多等待者", async () => {
    let fakeNow = 50_000;
    const bus = createTestBus();
    const onRemoteRefresh = vi.fn();
    const onRemoteLogin = vi.fn();
    const onRemoteLogout = vi.fn();
    const onRemoteInvalidated = vi.fn();

    const attachedChannel = bus.createChannel();
    const receiver = createH5TabSync(
      {
        currentAccessToken: () => null,
        onRemoteRefresh,
        onRemoteLogin,
        onRemoteLogout,
        onRemoteInvalidated,
      },
      {
        isSecureContext: true,
        locks: bus.locks,
        createChannel: () => attachedChannel,
        coordStorage: bus.coordStorage,
        now: () => fakeNow,
        graceMs: 30,
        resultTtlMs: 200,
        tabId: "recv-tab",
      },
    );
    const peerChannel = bus.createChannel();

    // 1. 连续接收多轮登录/刷新消息：后来的成功消息替代旧凭据，缓存严格有界
    for (let i = 1; i <= 3; i += 1) {
      peerChannel.postMessage({
        kind: "login-succeeded",
        seq: i,
        roundId: `login-${i}`,
        senderTabId: "other-tab",
        credential: h5Cred(`at-user-${i}`),
      });
    }
    expect(receiver.stats().cachedResults).toBe(1);
    expect(onRemoteLogin).toHaveBeenCalledTimes(3);

    // 2. 远端退出后立即清空历史凭据且不留待消费项，迟到登录/刷新消息也被阻断
    peerChannel.postMessage({
      kind: "logout",
      seq: 10,
      senderTabId: "other-tab",
    });
    expect(onRemoteLogout).toHaveBeenCalledTimes(1);
    expect(receiver.stats().cachedResults).toBe(0);

    peerChannel.postMessage({
      kind: "refresh-result",
      seq: 8,
      roundId: "late-before-logout",
      senderTabId: "other-tab",
      outcome: "succeeded",
      credential: h5Cred("at-late-zombie"),
    });
    expect(receiver.stats().cachedResults).toBe(0);
    expect(onRemoteRefresh).not.toHaveBeenCalled();

    // 3. A 账号切换 B 账号后，A 的迟到 refresh-result 不可被采用也不可重新积累
    peerChannel.postMessage({
      kind: "login-succeeded",
      seq: 20,
      roundId: "login-B",
      senderTabId: "other-tab",
      credential: h5Cred("at-account-B"),
    });
    peerChannel.postMessage({
      kind: "refresh-result",
      seq: 19,
      roundId: "refresh-A-stale",
      senderTabId: "other-tab",
      outcome: "succeeded",
      credential: h5Cred("at-account-A-stale"),
    });
    expect(onRemoteRefresh).not.toHaveBeenCalled();
    expect(receiver.stats().cachedResults).toBeLessThanOrEqual(1);

    for (const seq of [21, 22, 23]) {
      peerChannel.postMessage({
        kind: "refresh-result",
        seq,
        roundId: "renew-" + seq,
        senderTabId: "other-tab",
        outcome: "succeeded",
        credential: h5Cred(),
      });
      expect(receiver.stats().cachedResults).toBe(1);
    }
    peerChannel.postMessage({
      kind: "refresh-result",
      seq: 24,
      roundId: "invalid",
      senderTabId: "other-tab",
      outcome: "failed",
    });
    expect(receiver.stats().cachedResults).toBe(0);
    expect(onRemoteInvalidated).toHaveBeenCalledTimes(1);
    peerChannel.postMessage({
      kind: "login-succeeded",
      seq: 25,
      roundId: "login-C",
      senderTabId: "other-tab",
      credential: h5Cred(),
    });
    expect(receiver.stats().cachedResults).toBe(1);
    // 4. 本地退出清空历史凭据
    await receiver.coordinateLogout(async () => {});
    expect(receiver.stats().cachedResults).toBe(0);

    // 5. 成功消息先于等待者到达：合法等待者消费一次并立即释放；同一 roundId 第二次不能重复消费
    const earlyBus = createTestBus();
    const earlySender = createH5TabSync(
      {
        currentAccessToken: () => null,
        onRemoteRefresh: vi.fn(),
        onRemoteLogin: vi.fn(),
        onRemoteLogout: vi.fn(),
        onRemoteInvalidated: vi.fn(),
      },
      {
        isSecureContext: true,
        locks: earlyBus.locks,
        createChannel: earlyBus.createChannel,
        coordStorage: earlyBus.coordStorage,
        now: () => fakeNow,
        tabId: "early-sender",
      },
    );
    const adoptedRefresh = vi.fn();
    const earlyWaiter = createH5TabSync(
      {
        currentAccessToken: () => null,
        onRemoteRefresh: adoptedRefresh,
        onRemoteLogin: vi.fn(),
        onRemoteLogout: vi.fn(),
        onRemoteInvalidated: vi.fn(),
      },
      {
        isSecureContext: true,
        locks: earlyBus.locks,
        createChannel: earlyBus.createChannel,
        coordStorage: earlyBus.coordStorage,
        now: () => fakeNow,
        graceMs: 25,
        resultTtlMs: 200,
        tabId: "early-waiter",
      },
    );
    const [, adoptedEarly] = await Promise.all([
      earlySender.coordinateRefresh(
        async () => {
          await new Promise((r) => setTimeout(r, 10));
          return h5Cred("at-early-1");
        },
        { reason: "restore" },
      ),
      earlyWaiter.coordinateRefresh(async () => h5Cred("at-unused"), {
        reason: "restore",
      }),
    ]);
    expect(adoptedEarly.kind).toBe("adopted");
    expect(
      (adoptedEarly as { credential: { accessToken: string } | null })
        .credential?.accessToken,
    ).toBe("at-early-1");
    expect(earlyWaiter.stats().cachedResults).toBe(0);

    // 同一 round 不可再次被重放消费（即使收到同 roundId 重复消息也不再入库/采纳）
    const consumedRoundId = earlyBus.getStored()!.roundId;
    let replayLock!: () => void;
    const lockHeld = earlyBus.locks.request("hehuoda:auth:h5", async () => {
      await new Promise<void>((r) => {
        replayLock = r;
      });
    });
    const replayAttemptPromise = earlyWaiter.coordinateRefresh(
      async () => h5Cred("at-should-timeout"),
      { reason: "retry", failedAccessToken: "at-old" },
    );
    await new Promise((r) => setTimeout(r, 5));
    earlyBus.setStored({
      seq: 99,
      roundId: consumedRoundId,
      status: "succeeded",
      ownerTabId: "early-sender",
      logoutSeq: 0,
      updatedAt: fakeNow,
    });
    const replayPeer = earlyBus.createChannel();
    replayPeer.postMessage({
      kind: "refresh-result",
      seq: 99,
      roundId: consumedRoundId,
      senderTabId: "early-sender",
      outcome: "succeeded",
      credential: h5Cred("at-replayed"),
    });
    replayLock();
    await lockHeld;
    const replayAttempt = await replayAttemptPromise;
    expect(replayAttempt.kind).toBe("unknown");
    expect(earlyWaiter.stats().cachedResults).toBe(0);
    expect(adoptedRefresh).toHaveBeenCalledTimes(1);
    replayPeer.close();

    // 6. 同时存在多个合法并发等待标签：均成功采用同一轮新凭据且各自立即清理缓存
    const multiBus = createTestBus();
    const multiTabs = ["m1", "m2", "m3"].map((id) =>
      createH5TabSync(
        {
          currentAccessToken: () => "at-old",
          onRemoteRefresh: vi.fn(),
          onRemoteLogin: vi.fn(),
          onRemoteLogout: vi.fn(),
          onRemoteInvalidated: vi.fn(),
        },
        {
          isSecureContext: true,
          locks: multiBus.locks,
          createChannel: multiBus.createChannel,
          coordStorage: multiBus.coordStorage,
          now: () => fakeNow,
          tabId: id,
        },
      ),
    );
    let mCalls = 0;
    const mRes = await Promise.all(
      multiTabs.map((t) =>
        t.coordinateRefresh(
          async () => {
            mCalls += 1;
            await new Promise((r) => setTimeout(r, 15));
            return h5Cred("at-multi-ok");
          },
          { reason: "retry", failedAccessToken: "at-old" },
        ),
      ),
    );
    expect(mCalls).toBe(1);
    expect(mRes[0].kind).toBe("refreshed");
    expect(mRes[1].kind).toBe("adopted");
    expect(mRes[2].kind).toBe("adopted");
    for (const t of multiTabs) {
      expect(t.stats().cachedResults).toBe(0);
      t.dispose();
    }

    // 7. 缓存过期后不再消费旧刷新凭据
    const expBus = createTestBus();
    const expWaiter = createH5TabSync(
      {
        currentAccessToken: () => null,
        onRemoteRefresh: vi.fn(),
        onRemoteLogin: vi.fn(),
        onRemoteLogout: vi.fn(),
        onRemoteInvalidated: vi.fn(),
      },
      {
        isSecureContext: true,
        locks: expBus.locks,
        createChannel: expBus.createChannel,
        coordStorage: expBus.coordStorage,
        now: () => fakeNow,
        graceMs: 15,
        resultTtlMs: 100,
        tabId: "exp-waiter",
      },
    );
    const expPeer = expBus.createChannel();
    let releaseExpLock!: () => void;
    const expLockHeld = expBus.locks.request("hehuoda:auth:h5", async () => {
      await new Promise<void>((r) => {
        releaseExpLock = r;
      });
    });
    let expRefreshCalls = 0;
    const expOutcomePromise = expWaiter.coordinateRefresh(
      async () => {
        expRefreshCalls += 1;
        return h5Cred("at-should-not-run");
      },
      { reason: "retry", failedAccessToken: "at-old" },
    );
    await new Promise((r) => setTimeout(r, 5));
    expBus.setStored({
      seq: 2,
      roundId: "exp-round",
      status: "succeeded",
      ownerTabId: "other",
      logoutSeq: 0,
      updatedAt: fakeNow,
    });
    expPeer.postMessage({
      kind: "refresh-result",
      seq: 2,
      roundId: "exp-round",
      senderTabId: "other",
      outcome: "succeeded",
      credential: h5Cred("at-expired-cache"),
    });
    expect(expWaiter.stats().cachedResults).toBe(1);
    fakeNow += 150;
    releaseExpLock();
    await expLockHeld;
    const expOutcome = await expOutcomePromise;
    expect(expOutcome.kind).toBe("unknown");
    expect(expRefreshCalls).toBe(0);
    expect(expWaiter.stats().cachedResults).toBe(0);

    // 8. dispose 清理缓存、定时器、等待者并解绑消息监听
    const waiting = receiver.coordinateRefresh(async () => h5Cred(), {
      reason: "retry",
    });
    bus.setStored({
      seq: 30,
      roundId: "pending",
      status: "succeeded",
      ownerTabId: "other-tab",
      logoutSeq: 26,
      updatedAt: fakeNow,
    });
    await Promise.resolve();
    expect(receiver.stats().pendingWaiters).toBe(1);
    expect(receiver.stats().activeTimers).toBe(1);
    receiver.dispose();
    expect((await waiting).kind).toBe("logged-out");
    expect(bus.getStored()?.status).toBe("succeeded");
    expect(receiver.stats().cachedResults).toBe(0);
    expect(receiver.stats().pendingWaiters).toBe(0);
    expect(receiver.stats().activeTimers).toBe(0);
    expect(attachedChannel?.onmessage).toBeNull();

    expPeer.postMessage({
      kind: "login-succeeded",
      seq: 5,
      roundId: "expiry",
      senderTabId: "other",
      credential: h5Cred(),
    });
    expect(expWaiter.stats().cachedResults).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(expWaiter.stats()).toEqual({
      cachedResults: 0,
      pendingWaiters: 0,
      activeTimers: 0,
    });
    expWaiter.dispose();
    expPeer.close();
    earlySender.dispose();
    earlyWaiter.dispose();
    peerChannel.close();
  });
});
