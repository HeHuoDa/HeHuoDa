import { describe, expect, it, vi } from "vitest";
import {
  createAndroidAsyncAuthStorage,
  type SecureAuthStoragePluginApi,
} from "../src/auth/secure-storage";
import { verifyBridgeResponse } from "../src/auth/storage-types";

function createFakePlugin(
  overrides: Partial<SecureAuthStoragePluginApi> = {},
): SecureAuthStoragePluginApi {
  return {
    readToken: vi.fn(async ({ requestId, generation }) => ({
      ok: true,
      operation: "read",
      phase: "completed",
      status: "empty",
      requestId,
      generation,
      hadPendingLogout: false,
    })),
    writeToken: vi.fn(async ({ requestId, generation }) => ({
      ok: true,
      operation: "write",
      phase: "completed",
      status: "written",
      requestId,
      generation,
    })),
    beginRefresh: vi.fn(async ({ requestId, generation }) => ({
      ok: true,
      operation: "beginRefresh",
      phase: "completed",
      status: "recorded",
      requestId,
      generation,
    })),
    commitRefresh: vi.fn(async ({ requestId, generation }) => ({
      ok: true,
      operation: "commitRefresh",
      phase: "completed",
      status: "written",
      requestId,
      generation,
    })),
    abortRefresh: vi.fn(async ({ requestId, generation }) => ({
      ok: true,
      operation: "abortRefresh",
      phase: "completed",
      status: "aborted",
      requestId,
      generation,
    })),
    beginLogout: vi.fn(async ({ requestId, generation }) => ({
      ok: true,
      operation: "beginLogout",
      phase: "completed",
      status: "marked",
      requestId,
      generation,
    })),
    completeLogout: vi.fn(async ({ requestId, generation }) => ({
      ok: true,
      operation: "completeLogout",
      phase: "completed",
      status: "cleared",
      requestId,
      generation,
      markerCleared: true,
      keyRevoked: false,
    })),
    invalidateGeneration: vi.fn(async ({ requestId, generation }) => ({
      ok: true,
      operation: "invalidate",
      phase: "completed",
      status: "invalidated",
      requestId,
      generation,
    })),
    ...overrides,
  };
}

describe("Android 安全存储 TS 桥接契约", () => {
  it("核对操作、阶段、状态、requestId 与代次，错配时一律判为未确认", async () => {
    let seq = 0;
    const storage = createAndroidAsyncAuthStorage(
      createFakePlugin({
        readToken: vi.fn(async () => ({
          ok: true,
          operation: "read",
          phase: "completed",
          status: "available",
          requestId: "wrong-request-id",
          generation: 1,
          value: "rt_should_not_trust",
        })),
        writeToken: vi.fn(async ({ requestId }) => ({
          ok: true,
          operation: "read", // 操作名错配
          phase: "completed",
          status: "written",
          requestId,
          generation: 1,
        })),
        commitRefresh: vi.fn(async ({ requestId }) => ({
          ok: true,
          operation: "commitRefresh",
          phase: "completed",
          status: "written",
          requestId,
          generation: 99, // 代次错配
        })),
      }),
      () => `req-${++seq}`,
    );

    const readRes = await storage.read(1);
    expect(readRes).toEqual({
      status: "unavailable",
      errorCode: "BRIDGE_MISMATCH",
      diagnostic: "bridge-envelope-mismatch",
    });

    const writeRes = await storage.write("rt_1", 1);
    expect(writeRes.ok).toBe(false);
    expect(writeRes.errorCode).toBe("BRIDGE_MISMATCH");

    const commitRes = await storage.commitRefresh("rt_2", "round-1", 1);
    expect(commitRes.ok).toBe(false);
    expect(commitRes.errorCode).toBe("BRIDGE_MISMATCH");
  });

  it("拒绝 completed 阶段缺少密文或 ok/phase 矛盾的回包", () => {
    expect(
      verifyBridgeResponse(
        {
          ok: true,
          operation: "read",
          phase: "completed",
          status: "available",
          requestId: "r1",
          generation: 1,
          value: "   ",
        },
        "read",
        "r1",
        1,
      ),
    ).toBeNull();

    expect(
      verifyBridgeResponse(
        {
          ok: true,
          operation: "write",
          phase: "failed",
          status: "unavailable",
          requestId: "r1",
          generation: 1,
        },
        "write",
        "r1",
        1,
      ),
    ).toBeNull();

    // completed 阶段绝不允许混入失败态 status（如 unavailable）
    expect(
      verifyBridgeResponse(
        {
          ok: true,
          operation: "write",
          phase: "completed",
          status: "unavailable",
          requestId: "r1",
          generation: 1,
        },
        "write",
        "r1",
        1,
      ),
    ).toBeNull();

    // failed 阶段绝不允许混入成功态 status（如 cleared）
    expect(
      verifyBridgeResponse(
        {
          ok: false,
          operation: "completeLogout",
          phase: "failed",
          status: "cleared",
          requestId: "r1",
          generation: 1,
        },
        "completeLogout",
        "r1",
        1,
      ),
    ).toBeNull();
  });

  it("准确透传 available / empty / unavailable / invalidated 与 stale 状态", async () => {
    const readToken = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        operation: "read",
        phase: "completed",
        status: "available",
        requestId: "r1",
        generation: 1,
        value: "rt_K1",
      })
      .mockResolvedValueOnce({
        ok: true,
        operation: "read",
        phase: "completed",
        status: "empty",
        requestId: "r2",
        generation: 1,
        hadPendingLogout: false,
      })
      .mockResolvedValueOnce({
        ok: true,
        operation: "read",
        phase: "completed",
        status: "empty",
        requestId: "r3",
        generation: 1,
        hadPendingLogout: true,
      })
      .mockResolvedValueOnce({
        ok: false,
        operation: "read",
        phase: "failed",
        status: "unavailable",
        requestId: "r4",
        generation: 1,
        errorCode: "KEYSTORE_UNAVAILABLE",
        diagnostic: "tee-busy",
      })
      .mockResolvedValueOnce({
        ok: false,
        operation: "read",
        phase: "failed",
        status: "invalidated",
        requestId: "r5",
        generation: 1,
        errorCode: "DECRYPT_FAILED",
      })
      .mockResolvedValueOnce({
        ok: false,
        operation: "read",
        phase: "stale",
        status: "stale",
        requestId: "r6",
        generation: 1,
        errorCode: "STALE_GENERATION",
      });
    let seq = 0;
    const storage = createAndroidAsyncAuthStorage(
      createFakePlugin({ readToken }),
      () => `r${++seq}`,
    );

    expect(await storage.read(1)).toEqual({
      status: "available",
      token: "rt_K1",
    });
    expect(await storage.read(1)).toEqual({
      status: "empty",
      hadPendingLogout: false,
    });
    expect(await storage.read(1)).toEqual({
      status: "empty",
      hadPendingLogout: true,
    });
    expect(await storage.read(1)).toEqual({
      status: "unavailable",
      errorCode: "KEYSTORE_UNAVAILABLE",
      diagnostic: "tee-busy",
    });
    expect(await storage.read(1)).toEqual({
      status: "invalidated",
      errorCode: "DECRYPT_FAILED",
      diagnostic: null,
    });
    expect(await storage.read(1)).toEqual({ status: "stale" });
  });

  it("异步获取 Capacitor Proxy 插件时绝不误触 Proxy.then 导致挂起或未捕获拒绝", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      // 1. 受控 Thenable 陷阱 Proxy（等价 Capacitor registerPlugin 对任意属性生成拦截函数）
      const accessedProps: string[] = [];
      const proxyPlugin = new Proxy(
        {},
        {
          get(_target, prop) {
            const key = String(prop);
            accessedProps.push(key);
            if (key === "then") {
              return () =>
                Promise.reject(
                  new Error('Plugin method "then" is not implemented'),
                );
            }
            if (key === "readToken") {
              return async (opts: {
                requestId: string;
                generation: number;
              }) => ({
                ok: true,
                operation: "read",
                phase: "completed",
                status: "available",
                requestId: opts.requestId,
                generation: opts.generation,
                value: "rt_proxy_ok",
              });
            }
            if (key === "writeToken") {
              return async (opts: {
                requestId: string;
                generation: number;
              }) => ({
                ok: true,
                operation: "write",
                phase: "completed",
                status: "written",
                requestId: opts.requestId,
                generation: opts.generation,
              });
            }
            return async () => ({});
          },
        },
      ) as SecureAuthStoragePluginApi;

      const wrappedStorage = createAndroidAsyncAuthStorage(proxyPlugin);
      const readRes = await Promise.race([
        wrappedStorage.read(1),
        new Promise<never>((_, rej) =>
          setTimeout(() => rej(new Error("read hung on proxy.then")), 300),
        ),
      ]);
      const writeRes = await Promise.race([
        wrappedStorage.write("rt_next", 1),
        new Promise<never>((_, rej) =>
          setTimeout(() => rej(new Error("write hung on proxy.then")), 300),
        ),
      ]);
      expect(readRes).toEqual({ status: "available", token: "rt_proxy_ok" });
      expect(writeRes.ok).toBe(true);
      expect(accessedProps).not.toContain("then");
      expect(accessedProps).toEqual(["readToken", "writeToken"]);

      // 2. 不传替身、直接走真实 @capacitor/core registerPlugin("SecureAuthStorage")
      const realCapacitorStorage = createAndroidAsyncAuthStorage();
      const realRead = await Promise.race([
        realCapacitorStorage.read(1),
        new Promise<never>((_, rej) =>
          setTimeout(() => rej(new Error("real registerPlugin hung")), 300),
        ),
      ]);
      const realWrite = await Promise.race([
        realCapacitorStorage.write("rt_1", 1),
        new Promise<never>((_, rej) =>
          setTimeout(
            () => rej(new Error("real registerPlugin write hung")),
            300,
          ),
        ),
      ]);
      expect(realRead.status).toBe("unavailable");
      expect(realWrite.ok).toBe(false);
      await new Promise((r) => setTimeout(r, 15));
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
