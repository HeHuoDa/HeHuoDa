// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory } from "vue-router";
import { colleges } from "@hehuoda/client-domain/colleges";
import authUiCss from "../src/auth/auth-ui.css?raw";
import AppShell from "../src/AppShell.vue";
import { createClientRouter } from "../src/router";
import { useAuthStore } from "../src/stores/auth";

vi.mock("@capacitor/core", () => ({
  CapacitorHttp: { get: vi.fn(), request: vi.fn() },
  Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" },
  registerPlugin: () => ({ open: vi.fn() }),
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

afterEach(() => {
  localStorage?.clear?.();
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

    // 2. 登录后访问详情页，公开请求仍使用 credentials: omit 且无 Authorization 头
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

  it("auth-ui.css 不暴露顶层未限定作用域的 .hhr-btn 选择器", () => {
    const bareSelectors = authUiCss
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((line) => line.trim())
      .filter(
        (line) =>
          line.includes(".hhr-btn") &&
          !line.includes(".hhr-auth-card") &&
          !line.includes(".hhr-profile-shell"),
      );
    expect(bareSelectors).toEqual([]);
  });
});
