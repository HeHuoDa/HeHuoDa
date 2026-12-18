import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuthApi } from "../src/auth/auth-api";
import {
  createAndroidCapacitorTransport,
  createAuthHttpClient,
  createH5FetchTransport,
  RequestError,
  sanitizeNativeHeaders,
  type HttpTransport,
} from "../src/auth/http";

const capacitorRequest = vi.hoisted(() => vi.fn());
vi.mock("@capacitor/core", () => ({
  CapacitorHttp: { request: capacitorRequest },
}));

afterEach(() => {
  capacitorRequest.mockReset();
  vi.unstubAllGlobals();
});

const validProfile = {
  user: { id: "u1", nickname: "禾伙搭用户", status: "active" as const },
  campus: {
    status: "valid" as const,
    termId: "2026-fall",
    verifiedAt: "2026-10-01T00:00:00.000Z",
    validUntil: "2027-02-01T00:00:00.000Z",
  },
  availability: { teaming: false as const },
};

describe("认证 HTTP 通道与 401 协调", () => {
  it.each([5000, 12000])(
    "Android 刷新超时 %i ms 对照模拟 8 秒读取延迟",
    async (refreshTimeoutMs) => {
      vi.useFakeTimers();
      try {
        capacitorRequest.mockImplementationOnce(async ({ readTimeout }) => {
          await new Promise((resolve) =>
            setTimeout(resolve, Math.min(8000, readTimeout)),
          );
          if (readTimeout < 8000) throw new Error("read timeout");
          return {
            status: 200,
            headers: {},
            data: {
              kind: "active",
              user: validProfile.user,
              accessToken: "at-2",
              refreshToken: "rt-2",
              accessExpiresAt: "2099-10-01T00:15:00.000Z",
              sessionExpiresAt: "2099-11-01T00:00:00.000Z",
            },
          };
        });
        const http = createAuthHttpClient(
          createAndroidCapacitorTransport(),
          () => ({
            baseUrl: "https://api.example/api/v1",
            timeout: 5000,
          }),
        );
        const api = createAuthApi(http, http, { h5: false, refreshTimeoutMs });
        const pending = api.refresh("rt-1").promise;
        const check =
          refreshTimeoutMs === 5000
            ? expect(pending).rejects.toMatchObject({ kind: "timeout" })
            : expect(pending).resolves.toMatchObject({ kind: "active" });
        await vi.advanceTimersByTimeAsync(8000);
        await check;
        expect(capacitorRequest).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("Android 原生传输拒绝浏览器来源头、启用禁重定向并显式附带 JSON Content-Type", async () => {
    expect(() =>
      sanitizeNativeHeaders({ Origin: "https://h5.example" }),
    ).toThrow(RequestError);
    expect(() => sanitizeNativeHeaders({ "Sec-Fetch-Mode": "cors" })).toThrow(
      RequestError,
    );
    expect(() => sanitizeNativeHeaders({ Cookie: "a=b" })).toThrow(
      RequestError,
    );
    expect(() => sanitizeNativeHeaders({ "X-Refresh-CSRF": "1" })).toThrow(
      RequestError,
    );

    capacitorRequest.mockResolvedValueOnce({
      status: 200,
      data: {
        kind: "active",
        user: validProfile.user,
        accessToken: "at-2",
        refreshToken: "rt-2",
        accessExpiresAt: "2026-10-01T00:15:00.000Z",
        sessionExpiresAt: "2026-11-01T00:00:00.000Z",
      },
      headers: {},
    });

    const transport = createAndroidCapacitorTransport();
    const bare = createAuthHttpClient(transport, () => ({
      baseUrl: "https://api.example/api/v1",
      timeout: 5000,
    }));
    const authed = createAuthHttpClient(transport, () => ({
      baseUrl: "https://api.example/api/v1",
      timeout: 5000,
    }));
    const api = createAuthApi(bare, authed, {
      h5: false,
      refreshTimeoutMs: 12000,
    });

    await api.refresh("rt-1").promise;
    expect(capacitorRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://api.example/api/v1/auth/refresh",
        method: "POST",
        disableRedirects: true,
        connectTimeout: 12000,
        readTimeout: 12000,
        headers: expect.objectContaining({
          "Content-Type": "application/json",
        }),
        data: { refreshToken: "rt-1" },
      }),
    );

    // 302 重定向必须被阻断
    capacitorRequest.mockResolvedValueOnce({
      status: 302,
      data: "",
      headers: { Location: "https://evil.example" },
    });
    await expect(api.refresh("rt-1").promise).rejects.toMatchObject({
      kind: "network",
    });
  });

  it("H5 通道对 Cookie 接口发空对象、withCredentials 与 X-Refresh-CSRF: 1，登出支持 204", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          kind: "active",
          user: validProfile.user,
          accessToken: "at-h5",
          accessExpiresAt: "2026-10-01T00:15:00.000Z",
          sessionExpiresAt: "2026-11-01T00:00:00.000Z",
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    const transport = createH5FetchTransport();
    const bare = createAuthHttpClient(transport, () => ({
      baseUrl: "/api/v1",
      timeout: 5000,
    }));
    const api = createAuthApi(bare, bare, { h5: true });

    const res = await api.refresh().promise;
    expect(res.accessToken).toBe("at-h5");
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/auth/refresh",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        redirect: "error",
        body: "{}",
        headers: expect.objectContaining({
          "X-Refresh-CSRF": "1",
          "Content-Type": "application/json",
        }),
      }),
    );

    await api.logout().promise;
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/auth/logout",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: "{}",
        headers: expect.objectContaining({
          "X-Refresh-CSRF": "1",
        }),
      }),
    );
  });

  it("401 仅允许安全 GET 补发一次，写请求在续期后也不得自动重放", async () => {
    let token = "at-old";
    let refreshCount = 0;
    const calls: Array<{ url: string; method: string; auth?: string }> = [];

    const transport: HttpTransport = async (opt) => {
      calls.push({
        url: opt.url,
        method: opt.method,
        auth: opt.headers?.Authorization,
      });
      if (opt.headers?.Authorization === "Bearer at-old") {
        return {
          statusCode: 401,
          data: { code: "UNAUTHORIZED", message: "过期" },
        };
      }
      return { statusCode: 200, data: validProfile };
    };

    const client = createAuthHttpClient(
      transport,
      () => ({ baseUrl: "/api/v1", timeout: 5000 }),
      {
        accessToken: () => token,
        generation: () => 1,
        refresh: async () => {
          refreshCount += 1;
          token = "at-new";
          return token;
        },
      },
    );

    const api = createAuthApi(client, client, { h5: false });
    const prof = await api.profile().promise;
    expect(prof.user.id).toBe("u1");
    expect(refreshCount).toBe(1);
    expect(calls).toHaveLength(2);

    // 写请求遇到 401：触发刷新但绝不自动重放写请求
    token = "at-old";
    await expect(api.updateNickname("新昵称").promise).rejects.toMatchObject({
      code: "SESSION_REFRESHED_RESUBMIT",
    });
    expect(refreshCount).toBe(2);
    expect(calls).toHaveLength(3);
  });

  it("并发 401 错峰到达时发现 token 已轮换则直接复用新 token；换代次不复用旧刷新 Promise", async () => {
    let token = "at-1";
    const gen = 1;
    let refreshCount = 0;
    const seenAuths: string[] = [];

    // 1. 先模拟两个请求都携 at-1 发出；R1 先 401 完成刷新后，R2 的 401 才进入
    let releaseR2Http!: (res: { statusCode: number; data: unknown }) => void;
    const transport: HttpTransport = (opt) => {
      seenAuths.push(opt.headers?.Authorization ?? "");
      if (opt.headers?.Authorization === "Bearer at-1") {
        if (seenAuths.length === 2) {
          return new Promise((resolve) => {
            releaseR2Http = resolve;
          });
        }
        return Promise.resolve({
          statusCode: 401,
          data: { code: "UNAUTHORIZED", message: "过期" },
        });
      }
      return Promise.resolve({ statusCode: 200, data: validProfile });
    };

    const client = createAuthHttpClient(
      transport,
      () => ({ baseUrl: "/api/v1", timeout: 5000 }),
      {
        accessToken: () => token,
        generation: () => gen,
        refresh: async (failedToken) => {
          refreshCount += 1;
          expect(failedToken).toBe("at-1");
          token = "at-2";
          return token;
        },
      },
    );
    const api = createAuthApi(client, client, { h5: false });
    const p1 = api.profile().promise;
    const p2 = api.profile().promise;
    await p1;
    expect(refreshCount).toBe(1);

    // R1 已完成并清除了 inflightRefresh，此时 R2 才收到迟到的 401，绝不触发第二次 refresh
    releaseR2Http({
      statusCode: 401,
      data: { code: "UNAUTHORIZED", message: "过期" },
    });
    const res2 = await p2;
    expect(res2.user.id).toBe("u1");
    expect(refreshCount).toBe(1);

    // 2. 换代次时，新代次 401 不得复用旧代次的在途刷新
    let releaseOldRefresh!: (t: string) => void;
    let refreshCalls = 0;
    let curToken = "at-old";
    let curGen = 1;
    const genClient = createAuthHttpClient(
      async (opt) => {
        if (opt.headers?.Authorization === "Bearer at-old") {
          return { statusCode: 401, data: { code: "UNAUTHORIZED" } };
        }
        if (opt.headers?.Authorization === "Bearer at-b-old") {
          return { statusCode: 401, data: { code: "UNAUTHORIZED" } };
        }
        return { statusCode: 200, data: validProfile };
      },
      () => ({ baseUrl: "/api/v1", timeout: 5000 }),
      {
        accessToken: () => curToken,
        generation: () => curGen,
        refresh: () => {
          refreshCalls += 1;
          if (refreshCalls === 1) {
            return new Promise<string>((r) => {
              releaseOldRefresh = r;
            });
          }
          curToken = "at-b-new";
          return Promise.resolve(curToken);
        },
      },
    );
    const oldReq = genClient.get("/auth/me", (d): d is typeof validProfile =>
      Boolean(d),
    );
    await new Promise((r) => setTimeout(r, 5));
    // 换号切换至代次 2
    curGen = 2;
    curToken = "at-b-old";
    const newReq = genClient.get("/auth/me", (d): d is typeof validProfile =>
      Boolean(d),
    );
    const newRes = await newReq.promise;
    expect(newRes.user.id).toBe("u1");
    expect(refreshCalls).toBe(2);
    releaseOldRefresh("at-old-2");
    await expect(oldReq.promise).rejects.toMatchObject({ kind: "cancelled" });
  });
});
