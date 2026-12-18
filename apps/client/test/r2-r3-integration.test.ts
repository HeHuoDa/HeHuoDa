// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory } from "vue-router";
import { colleges } from "@hehuoda/client-domain/colleges";
import AppShell from "../src/AppShell.vue";
import { createClientRouter } from "../src/router";
import { useAuthStore } from "../src/stores/auth";

const { mockCapacitorHttp, mockSourceReader } = vi.hoisted(() => ({
  mockCapacitorHttp: { get: vi.fn(), request: vi.fn() },
  mockSourceReader: { open: vi.fn() },
}));

vi.mock("@capacitor/core", () => ({
  CapacitorHttp: mockCapacitorHttp,
  Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" },
  registerPlugin: (name: string) => {
    if (name === "SecureAuthStorage") {
      return {
        readToken: async ({
          requestId,
          generation,
        }: {
          requestId: string;
          generation: number;
        }) => ({
          ok: true,
          operation: "read",
          phase: "completed",
          status: "empty",
          requestId,
          generation,
          hadPendingLogout: false,
        }),
        writeToken: async ({
          requestId,
          generation,
        }: {
          requestId: string;
          generation: number;
        }) => ({
          ok: true,
          operation: "write",
          phase: "completed",
          status: "written",
          requestId,
          generation,
        }),
        beginRefresh: async ({
          requestId,
          generation,
        }: {
          requestId: string;
          generation: number;
        }) => ({
          ok: true,
          operation: "beginRefresh",
          phase: "completed",
          status: "recorded",
          requestId,
          generation,
        }),
        commitRefresh: async ({
          requestId,
          generation,
        }: {
          requestId: string;
          generation: number;
        }) => ({
          ok: true,
          operation: "commitRefresh",
          phase: "completed",
          status: "written",
          requestId,
          generation,
        }),
        abortRefresh: async ({
          requestId,
          generation,
        }: {
          requestId: string;
          generation: number;
        }) => ({
          ok: true,
          operation: "abortRefresh",
          phase: "completed",
          status: "aborted",
          requestId,
          generation,
        }),
        beginLogout: async ({
          requestId,
          generation,
        }: {
          requestId: string;
          generation: number;
        }) => ({
          ok: true,
          operation: "beginLogout",
          phase: "completed",
          status: "marked",
          requestId,
          generation,
        }),
        completeLogout: async ({
          requestId,
          generation,
        }: {
          requestId: string;
          generation: number;
        }) => ({
          ok: true,
          operation: "completeLogout",
          phase: "completed",
          status: "cleared",
          requestId,
          generation,
          markerCleared: true,
          keyRevoked: true,
        }),
        invalidateGeneration: async ({
          requestId,
          generation,
        }: {
          requestId: string;
          generation: number;
        }) => ({
          ok: true,
          operation: "invalidate",
          phase: "completed",
          status: "invalidated",
          requestId,
          generation,
        }),
      };
    }
    return mockSourceReader;
  },
}));

const collegeDirectory = colleges.map((c, order) => ({
  id: c.id,
  name: c.name,
  order,
}));

const sampleGroupedPage = {
  items: [
    {
      competition: {
        id: "c-2",
        name: "川农跨端集成示例赛",
        edition: "2026",
        category: "创新创业",
        organizer: "信息工程学院",
        origin: "official" as const,
      },
      primaryStatus: "open" as const,
      totalMatchedStages: 1,
      stages: [
        {
          id: "s-21",
          name: "校赛报名",
          hosts: ["information-engineering"],
          scope: { kind: "all" as const, colleges: [], note: "" },
          status: "open" as const,
          conflict: false,
          deadline: { precision: "date" as const, value: "2026-12-31" },
          materialsAt: { precision: "unknown" as const, value: null },
        },
      ],
    },
  ],
  page: 1,
  pageSize: 4,
  totalCompetitions: 1,
  totalStages: 1,
  totalPages: 1,
  hasMore: false,
  evaluatedAt: "2026-12-15T00:00:00Z",
};

const sampleDetail = {
  id: "c-2",
  name: "川农跨端集成示例赛",
  edition: "2026",
  category: "创新创业",
  organizer: "信息工程学院",
  origin: "official" as const,
  evaluatedAt: "2026-12-15T00:00:00Z",
  tracks: [
    {
      id: "t-1",
      name: "主赛道",
      mode: "team" as const,
      members: "每支队伍 3-5 人，含队长",
      rules: "每人只能参加 1 支队伍",
    },
  ],
  notices: [
    {
      id: "n-1",
      title: "示例官方通知",
      publisher: "信息工程学院",
      kind: "registration" as const,
      url: "https://smkx.sicau.edu.cn/info/1061/29621.htm",
      publishedAt: "2026-12-01T00:00:00Z",
      checkedAt: "2026-12-15T00:00:00Z",
    },
  ],
  stages: [
    {
      id: "s-21",
      name: "校赛报名",
      order: 0,
      organizer: "信息工程学院",
      hosts: ["information-engineering"],
      scope: { kind: "all" as const, colleges: [], note: "全校本科生" },
      status: "open" as const,
      conflict: false,
      startsAt: { precision: "date" as const, value: "2026-12-01" },
      deadline: { precision: "date" as const, value: "2026-12-31" },
      materialsAt: { precision: "unknown" as const, value: null },
      eventAt: { precision: "unknown" as const, value: null },
      timeNote: "按官网通知提交材料",
      registration: "官网在线报名",
      sourceIds: ["n-1"],
    },
  ],
};

function setupH5SyncGlobals() {
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage: unknown = null;
      postMessage() {}
      close() {}
    },
  );
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (_name: string, cb: () => Promise<unknown>) => cb(),
    },
  });
}

function hasAuthorizationHeader(init?: RequestInit): boolean {
  const headers = init?.headers;
  if (!headers) return false;
  if (headers instanceof Headers) return headers.has("authorization");
  if (Array.isArray(headers)) {
    return headers.some(([k]) => k.toLowerCase() === "authorization");
  }
  return Object.keys(headers).some((k) => k.toLowerCase() === "authorization");
}

function extractCssStyleRules(
  css: string,
): Array<{ selectors: string[]; body: string }> {
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Array<{ selectors: string[]; body: string }> = [];

  function walk(block: string) {
    let i = 0;
    while (i < block.length) {
      const open = block.indexOf("{", i);
      if (open === -1) break;
      const prelude = block.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < block.length && depth > 0) {
        if (block[j] === "{") depth++;
        else if (block[j] === "}") depth--;
        j++;
      }
      const inner = block.slice(open + 1, j - 1);
      if (prelude.startsWith("@")) {
        walk(inner);
      } else if (prelude) {
        rules.push({
          selectors: prelude
            .split(",")
            .map((s) => s.replace(/\s+/g, " ").trim())
            .filter(Boolean),
          body: inner,
        });
      }
      i = j;
    }
  }

  walk(cleaned);
  return rules;
}

afterEach(() => {
  localStorage?.clear?.();
  mockCapacitorHttp.get.mockReset();
  mockCapacitorHttp.request.mockReset();
  mockSourceReader.open.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("R2 + R3 集成接缝与跨线隔离回归", () => {
  it("AppShell 底栏在主栏保留并正确高亮，非主栏子页（含收藏、详情、原文与认证）隐藏", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/v1/colleges") return Response.json(collegeDirectory);
        if (url.includes("/competitions/grouped")) {
          return Response.json(sampleGroupedPage);
        }
        if (url === "/api/v1/competitions/c-2") {
          return Response.json(sampleDetail);
        }
        if (url.endsWith("/auth/refresh")) {
          return Response.json(
            { code: "INVALID_REFRESH_TOKEN", message: "未登录" },
            { status: 401 },
          );
        }
        if (url.endsWith("/campus-verification/policy")) {
          return Response.json({ version: 2, content: "说明" });
        }
        if (url.endsWith("/auth/school/challenges")) {
          return Response.json(
            {
              id: "tx-1",
              status: "waiting",
              expiresAt: "2099-01-01T00:10:00.000Z",
              reason: null,
              holderToken: "holder-1",
              challenge: {
                version: "c1",
                imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
                expiresAt: "2099-01-01T00:05:00.000Z",
              },
            },
            { status: 201 },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );
    setupH5SyncGlobals();

    const pinia = createPinia();
    setActivePinia(pinia);
    const router = createClientRouter(createMemoryHistory());
    await router.push("/");
    await router.isReady();

    const shell = mount(AppShell, { global: { plugins: [pinia, router] } });
    await flushPromises();

    for (const path of ["/", "/home"]) {
      await router.push(path);
      await flushPromises();
      const nav = shell.find("nav.hhr-tabbar");
      expect(nav.exists()).toBe(true);
      const links = nav.findAll("a");
      expect(links[0]?.attributes("aria-current")).toBe("page");
      expect(links[1]?.attributes("aria-current")).toBeUndefined();
    }

    await router.push("/profile");
    await flushPromises();
    {
      const nav = shell.find("nav.hhr-tabbar");
      expect(nav.exists()).toBe(true);
      const links = nav.findAll("a");
      expect(links[0]?.attributes("aria-current")).toBeUndefined();
      expect(links[1]?.attributes("aria-current")).toBe("page");
    }

    for (const hiddenPath of [
      "/home/competitions/c-2",
      "/my/favorites",
      "/source?url=https%3A%2F%2Fsmkx.sicau.edu.cn%2Finfo%2F1.htm",
      "/login",
      "/campus",
    ]) {
      await router.push(hiddenPath);
      await flushPromises();
      expect(
        shell.find("nav.hhr-tabbar").exists(),
        `${hiddenPath} should hide bottom tab bar`,
      ).toBe(false);
    }

    shell.unmount();
  });

  it("恢复身份挂起、已登录与退出登录后均不阻塞公开比赛浏览，且公开请求严格隔离凭据与认证头", async () => {
    let releaseRefresh!: (res: Response) => void;
    const publicCalls: Array<{ url: string; init?: RequestInit }> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (
          url === "/api/v1/colleges" ||
          url.includes("/competitions/grouped") ||
          url.startsWith("/api/v1/competitions/")
        ) {
          publicCalls.push({ url, init });
          if (url === "/api/v1/colleges")
            return Response.json(collegeDirectory);
          if (url.includes("/competitions/grouped")) {
            return Response.json(sampleGroupedPage);
          }
          return Response.json(sampleDetail);
        }
        if (url.endsWith("/auth/refresh")) {
          return new Promise<Response>((resolve) => {
            releaseRefresh = resolve;
          });
        }
        if (url.endsWith("/auth/me")) {
          return Response.json({
            user: { id: "u1", nickname: "川农小禾", status: "active" },
            campus: {
              status: "valid",
              termId: "2026-fall",
              verifiedAt: "2026-10-01T00:00:00.000Z",
              validUntil: "2099-02-01T00:00:00.000Z",
              maskedAccountNumber: "••••88",
            },
            availability: { teaming: false },
          });
        }
        if (url.endsWith("/auth/logout")) {
          return new Response(null, { status: 204 });
        }
        return new Response(null, { status: 404 });
      }),
    );
    setupH5SyncGlobals();

    const pinia = createPinia();
    setActivePinia(pinia);
    const router = createClientRouter(createMemoryHistory());
    await router.push("/");
    await router.isReady();

    const auth = useAuthStore();
    const shell = mount(AppShell, { global: { plugins: [pinia, router] } });
    await flushPromises();

    // 1. restoring 期间不阻塞公开列表加载
    expect(auth.restoring).toBe(true);
    expect(shell.text()).toContain("川农跨端集成示例赛");

    releaseRefresh(
      Response.json(
        { code: "INVALID_REFRESH_TOKEN", message: "未登录" },
        { status: 401 },
      ),
    );
    await flushPromises();

    // 2. 登录后访问详情页并执行 router.back() 返回列表，公开请求仍使用 credentials: omit 且无 Authorization 头
    await auth.applySchoolLogin({
      kind: "active",
      user: { id: "u1", nickname: "川农小禾", status: "active" },
      accessToken: "at-secret-token",
      accessExpiresAt: "2099-01-01T00:15:00.000Z",
      sessionExpiresAt: "2099-02-01T00:00:00.000Z",
    });
    await router.push("/home/competitions/c-2");
    await flushPromises();
    expect(auth.authenticated).toBe(true);
    expect(shell.text()).toContain("主赛道");

    router.back();
    await flushPromises();
    expect(router.currentRoute.value.name).toBe("home");
    expect(shell.text()).toContain("川农跨端集成示例赛");

    // 3. 退出登录后仍可回到首页继续浏览公开列表
    await auth.logout();
    expect(auth.guest).toBe(true);
    await router.push("/?q=示例");
    await flushPromises();
    expect(shell.text()).toContain("川农跨端集成示例赛");

    expect(publicCalls.length).toBeGreaterThanOrEqual(4);
    for (const call of publicCalls) {
      expect(call.init?.credentials).toBe("omit");
      expect(hasAuthorizationHeader(call.init)).toBe(false);
    }

    shell.unmount();
  });

  it("Android 模式下已登录浏览列表与详情并 back 返回，公开请求仅经 CapacitorHttp.get 且禁用重定向与身份头", async () => {
    vi.stubEnv("MODE", "android");
    vi.stubEnv("VITE_PREVIEW_API_BASE", "https://preview.example.test/api/v1");

    mockCapacitorHttp.get.mockImplementation(
      async (opts: { url: string; headers?: Record<string, string> }) => {
        if (opts.url.endsWith("/colleges")) {
          return { status: 200, data: collegeDirectory, headers: {} };
        }
        if (opts.url.includes("/competitions/grouped")) {
          return { status: 200, data: sampleGroupedPage, headers: {} };
        }
        if (opts.url.endsWith("/competitions/c-2")) {
          return { status: 200, data: sampleDetail, headers: {} };
        }
        return { status: 404, data: {}, headers: {} };
      },
    );

    mockCapacitorHttp.request.mockImplementation(
      async (opts: { url: string }) => {
        if (opts.url.endsWith("/auth/me")) {
          return {
            status: 200,
            data: {
              user: { id: "u-android", nickname: "安卓同学", status: "active" },
              campus: {
                status: "valid",
                termId: "2026-fall",
                verifiedAt: "2026-10-01T00:00:00.000Z",
                validUntil: "2099-02-01T00:00:00.000Z",
                maskedAccountNumber: "••••99",
              },
              availability: { teaming: true },
            },
            headers: {},
          };
        }
        return { status: 404, data: {}, headers: {} };
      },
    );

    const pinia = createPinia();
    setActivePinia(pinia);
    const router = createClientRouter(createMemoryHistory());
    await router.push("/");
    await router.isReady();

    const auth = useAuthStore();
    expect(auth.isH5).toBe(false);
    const shell = mount(AppShell, { global: { plugins: [pinia, router] } });
    await flushPromises();

    await auth.applySchoolLogin({
      kind: "active",
      user: { id: "u-android", nickname: "安卓同学", status: "active" },
      accessToken: "at-android-secret",
      refreshToken: "rt-android-secret",
      accessExpiresAt: "2099-01-01T00:15:00.000Z",
      sessionExpiresAt: "2099-02-01T00:00:00.000Z",
    });
    expect(auth.authenticated).toBe(true);

    await router.push("/home/competitions/c-2");
    await flushPromises();
    expect(shell.text()).toContain("主赛道");

    router.back();
    await flushPromises();
    expect(router.currentRoute.value.name).toBe("home");
    expect(shell.text()).toContain("川农跨端集成示例赛");

    expect(mockCapacitorHttp.get).toHaveBeenCalled();
    for (const [opts] of mockCapacitorHttp.get.mock.calls) {
      const req = opts as {
        url: string;
        disableRedirects?: boolean;
        headers?: Record<string, string>;
      };
      expect(req.url.startsWith("https://preview.example.test/api/v1/")).toBe(
        true,
      );
      expect(req.disableRedirects).toBe(true);
      const headerNames = Object.keys(req.headers ?? {}).map((k) =>
        k.toLowerCase(),
      );
      expect(headerNames).not.toContain("authorization");
      expect(headerNames).not.toContain("cookie");
    }

    shell.unmount();
  });

  it("非列表/详情页面跳转置顶并在后退时恢复滚动位置，不提前清零列表异步恢复快照", async () => {
    let scrollY = 0;
    const scrollCalls: number[] = [];
    vi.stubGlobal(
      "scrollTo",
      (leftOrOpts: { top?: number } | number, topArg?: number) => {
        const top =
          typeof leftOrOpts === "number"
            ? (topArg ?? 0)
            : (leftOrOpts?.top ?? 0);
        scrollY = top;
        scrollCalls.push(top);
      },
    );
    Object.defineProperty(window, "scrollY", {
      configurable: true,
      get: () => scrollY,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/v1/colleges") return Response.json(collegeDirectory);
        if (url.includes("/competitions/grouped")) {
          return Response.json(sampleGroupedPage);
        }
        if (url.endsWith("/auth/refresh")) {
          return Response.json(
            { code: "INVALID_REFRESH_TOKEN", message: "未登录" },
            { status: 401 },
          );
        }
        if (url.endsWith("/campus-verification/policy")) {
          return Response.json({ version: 2, content: "说明" });
        }
        if (url.endsWith("/auth/school/challenges")) {
          return Response.json(
            {
              id: "tx-1",
              status: "waiting",
              expiresAt: "2099-01-01T00:10:00.000Z",
              reason: null,
              holderToken: "holder-1",
              challenge: {
                version: "c1",
                imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
                expiresAt: "2099-01-01T00:05:00.000Z",
              },
            },
            { status: 201 },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );
    setupH5SyncGlobals();

    const pinia = createPinia();
    setActivePinia(pinia);
    const router = createClientRouter(createMemoryHistory());
    await router.push("/");
    await router.isReady();

    const shell = mount(AppShell, { global: { plugins: [pinia, router] } });
    await flushPromises();

    // 1. 列表滚动后进入 /profile，应置顶到 0
    scrollY = 480;
    scrollCalls.length = 0;
    await router.push("/profile");
    await flushPromises();
    expect(scrollCalls).toEqual([0]);

    // 2. /profile 滚动后进入 /login，应置顶到 0；back 回到 /profile 时恢复 260
    scrollY = 260;
    scrollCalls.length = 0;
    await router.push("/login");
    await flushPromises();
    expect(scrollCalls).toEqual([0]);

    scrollCalls.length = 0;
    router.back();
    await flushPromises();
    expect(router.currentRoute.value.name).toBe("profile");
    expect(scrollCalls).toEqual([260]);

    // 3. 再 back 回到列表首页，不应提前清零，应由列表恢复到原 scrollY=480
    scrollCalls.length = 0;
    router.back();
    await flushPromises();
    expect(router.currentRoute.value.name).toBe("home");
    expect(scrollCalls).toEqual([480]);

    shell.unmount();
  });

  it("auth-ui.css 通过规则块限定所有 .hhr-btn 选择器并修正 .hhr-app-shell > .shell 窄屏布局", () => {
    const cssPath = [
      resolve(process.cwd(), "src/auth/auth-ui.css"),
      resolve(process.cwd(), "apps/client/src/auth/auth-ui.css"),
    ].find((p) => existsSync(p));
    expect(cssPath).toBeDefined();
    const authUiCss = readFileSync(cssPath!, "utf8");
    const rules = extractCssStyleRules(authUiCss);
    expect(rules.length).toBeGreaterThan(20);

    const btnSelectors = rules
      .flatMap((rule) => rule.selectors)
      .filter((selector) => selector.includes(".hhr-btn"));
    expect(btnSelectors.length).toBeGreaterThan(0);

    const exposedBtnSelectors = btnSelectors.filter(
      (selector) =>
        !selector.includes(".hhr-auth-card") &&
        !selector.includes(".hhr-profile-shell"),
    );
    expect(exposedBtnSelectors).toEqual([]);

    const appShellChildRule = rules.find((rule) =>
      rule.selectors.includes(".hhr-app-shell > .shell"),
    );
    expect(appShellChildRule).toBeDefined();
    expect(appShellChildRule?.body).toMatch(/width\s*:\s*100%/);
    expect(appShellChildRule?.body).toMatch(/margin\s*:\s*0\s+auto/);
  });
});
