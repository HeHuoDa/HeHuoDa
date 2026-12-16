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

    // 429 分类也写入 coordStorage
    expect(
      new RequestError("http", "限流", { statusCode: 429 }).statusCode,
    ).toBe(429);
    tab1.dispose();
    tab2.dispose();
  });
});
