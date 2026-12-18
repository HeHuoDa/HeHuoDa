// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia } from "pinia";
import { createMemoryHistory, RouterView } from "vue-router";
import { colleges } from "@hehuoda/client-domain/colleges";

vi.mock("@capacitor/core", () => ({
  CapacitorHttp: { get: vi.fn() },
  Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" },
  registerPlugin: () => ({ open: vi.fn() }),
}));

const collegeDirectory = colleges.map((c, order) => ({
  id: c.id,
  name: c.name,
  order,
}));

const page1 = {
  items: [
    {
      competition: {
        id: "c-1",
        name: "第一页比赛",
        edition: "2026",
        category: "学科竞赛",
        organizer: "农学院",
        origin: "official" as const,
      },
      primaryStatus: "open" as const,
      totalMatchedStages: 1,
      stages: [
        {
          id: "s-1",
          name: "校赛",
          hosts: ["agriculture"],
          scope: { kind: "all" as const, colleges: [], note: "" },
          status: "open" as const,
          conflict: false,
          deadline: { precision: "date" as const, value: "2026-12-31" },
          materialsAt: { precision: "unknown" as const, value: null },
        },
      ],
    },
    {
      competition: {
        id: "c-1b",
        name: "第一页比赛二",
        edition: "2026",
        category: "学科竞赛",
        organizer: "农学院",
        origin: "official" as const,
      },
      primaryStatus: "open" as const,
      totalMatchedStages: 1,
      stages: [
        {
          id: "s-1b",
          name: "校赛",
          hosts: ["agriculture"],
          scope: { kind: "all" as const, colleges: [], note: "" },
          status: "open" as const,
          conflict: false,
          deadline: { precision: "date" as const, value: "2026-12-31" },
          materialsAt: { precision: "unknown" as const, value: null },
        },
      ],
    },
    {
      competition: {
        id: "c-1c",
        name: "第一页比赛三",
        edition: "2026",
        category: "学科竞赛",
        organizer: "农学院",
        origin: "official" as const,
      },
      primaryStatus: "open" as const,
      totalMatchedStages: 1,
      stages: [
        {
          id: "s-1c",
          name: "校赛",
          hosts: ["agriculture"],
          scope: { kind: "all" as const, colleges: [], note: "" },
          status: "open" as const,
          conflict: false,
          deadline: { precision: "date" as const, value: "2026-12-31" },
          materialsAt: { precision: "unknown" as const, value: null },
        },
      ],
    },
    {
      competition: {
        id: "c-1d",
        name: "第一页比赛四",
        edition: "2026",
        category: "学科竞赛",
        organizer: "农学院",
        origin: "official" as const,
      },
      primaryStatus: "open" as const,
      totalMatchedStages: 1,
      stages: [
        {
          id: "s-1d",
          name: "校赛",
          hosts: ["agriculture"],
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
  totalCompetitions: 5,
  totalStages: 6,
  totalPages: 2,
  hasMore: true,
  evaluatedAt: "2026-12-15T00:00:00Z",
};

const page2 = {
  items: [
    {
      competition: {
        id: "c-2",
        name: "第二页多赛段比赛",
        edition: "2026",
        category: "创新创业",
        organizer: "信息工程学院",
        origin: "official" as const,
      },
      primaryStatus: "open" as const,
      totalMatchedStages: 2,
      stages: [
        {
          id: "s-21",
          name: "院级初赛",
          hosts: ["information-engineering"],
          scope: { kind: "all" as const, colleges: [], note: "" },
          status: "closed" as const,
          conflict: false,
          deadline: { precision: "date" as const, value: "2026-11-01" },
          materialsAt: { precision: "unknown" as const, value: null },
        },
        {
          id: "s-22",
          name: "校级复赛",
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
  page: 2,
  pageSize: 4,
  totalCompetitions: 5,
  totalStages: 6,
  totalPages: 2,
  hasMore: false,
  evaluatedAt: "2026-12-15T00:00:00Z",
};

const detailC2 = {
  id: "c-2",
  name: "第二页多赛段比赛",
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
      rules: "不超过 2 名指导教师；每人只能参加 1 支队伍",
    },
  ],
  notices: [
    {
      id: "n-1",
      title: "第二页多赛段比赛校赛复赛通知",
      publisher: "信息工程学院",
      kind: "registration" as const,
      url: "https://news.sicau.edu.cn/info/1024/12345.htm",
      publishedAt: "2026-12-01T00:00:00Z",
      checkedAt: "2026-12-15T00:00:00Z",
    },
  ],
  stages: [
    {
      id: "s-21",
      name: "院级初赛",
      order: 0,
      organizer: "信息工程学院",
      hosts: ["information-engineering"],
      scope: { kind: "all" as const, colleges: [], note: "全校本科生" },
      status: "closed" as const,
      conflict: false,
      startsAt: { precision: "date" as const, value: "2026-10-15" },
      deadline: { precision: "date" as const, value: "2026-11-01" },
      materialsAt: { precision: "unknown" as const, value: null },
      eventAt: { precision: "date" as const, value: "2026-11-10" },
      timeNote: "初赛材料线下提交",
      registration: "院网报名",
      sourceIds: [],
    },
    {
      id: "s-22",
      name: "校级复赛",
      order: 1,
      organizer: "教务处",
      hosts: ["information-engineering"],
      scope: { kind: "all" as const, colleges: [], note: "全校学生" },
      status: "open" as const,
      conflict: false,
      startsAt: { precision: "date" as const, value: "2026-12-01" },
      deadline: { precision: "date" as const, value: "2026-12-31" },
      materialsAt: { precision: "date" as const, value: "2027-01-05" },
      eventAt: { precision: "unknown" as const, value: null },
      timeNote: "进入复赛需提交商业计划书",
      registration: "官网在线报名",
      sourceIds: ["n-1"],
    },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("第 2 页非零位置进入第二赛段、读至中段后退恢复列表与卡片，再前进在异步加载后恢复赛段与正文阅读位置", async () => {
  const { createClientRouter } = await import("../src/router");

  let scrollY = 0;
  const scrollCalls: number[] = [];
  vi.stubGlobal("scrollTo", (opts: { top?: number } | number) => {
    const top = typeof opts === "number" ? opts : (opts?.top ?? 0);
    scrollY = top;
    scrollCalls.push(top);
  });
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    get: () => scrollY,
  });

  let resolvePendingDetail: ((res: Response) => void) | null = null;
  let delayDetail = false;

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url === "/api/v1/colleges") {
        return Promise.resolve(Response.json(collegeDirectory));
      }
      if (url.includes("/competitions/grouped")) {
        const pageNum = new URL(url, "http://localhost").searchParams.get(
          "page",
        );
        return Promise.resolve(Response.json(pageNum === "2" ? page2 : page1));
      }
      if (url === "/api/v1/competitions/c-2") {
        if (delayDetail) {
          return new Promise<Response>((resolve) => {
            resolvePendingDetail = resolve;
          });
        }
        return Promise.resolve(Response.json(detailC2));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    }),
  );

  const router = createClientRouter(createMemoryHistory());
  await router.push("/home");
  await router.isReady();
  const app = mount(RouterView, {
    attachTo: document.body,
    global: { plugins: [createPinia(), router] },
  });
  await flushPromises();

  // 1. 进入第 2 页
  await app
    .get('nav[aria-label="比赛分页"] button:last-child')
    .trigger("click");
  await flushPromises();
  expect(app.text()).toContain("第二页多赛段比赛");
  expect(router.currentRoute.value.query.page).toBe("2");

  // 2. 在第 2 页滚动到非零位置
  scrollY = 420;
  window.dispatchEvent(new Event("scroll"));

  // 3. 点击第 2 届比赛的第二赛段 s-22
  await app.get('[data-stage-id="s-22"] button').trigger("click");
  await flushPromises();
  expect(router.currentRoute.value.name).toBe("competition-detail");
  expect(router.currentRoute.value.query.stage).toBe("s-22");
  expect(app.text()).toContain("进入复赛需提交商业计划书");

  // 同时手动展开第一赛段，并滚动到详情正文中段
  await app.get("#stage-s-21 button.timeline-trigger").trigger("click");
  expect(app.text()).toContain("初赛材料线下提交");
  scrollY = 680;
  window.dispatchEvent(new Event("scroll"));

  // 4. 后退恢复原列表第 2 页、筛选及原滚动位置 420
  scrollCalls.length = 0;
  router.back();
  await flushPromises();
  expect(router.currentRoute.value.name).toBe("home");
  expect(router.currentRoute.value.query.page).toBe("2");
  expect(app.text()).toContain("第二页多赛段比赛");
  expect(scrollCalls).toContain(420);

  // 5. 再前进：开启异步延迟模拟详情接口加载期间 DOM 高度尚未展开的场景
  delayDetail = true;
  scrollCalls.length = 0;
  router.forward();
  await flushPromises();
  // 加载态期间不应把位置错误归零并丢弃待恢复位置
  expect(app.text()).toContain("正在加载比赛详情");
  expect(scrollCalls).toEqual([]);

  // 异步接口返回并渲染详情后，必须恢复展开的两个赛段与正文阅读位置 680
  resolvePendingDetail!(Response.json(detailC2));
  await flushPromises();
  expect(app.text()).toContain("进入复赛需提交商业计划书");
  expect(app.text()).toContain("初赛材料线下提交");
  expect(scrollCalls[scrollCalls.length - 1]).toBe(680);

  app.unmount();
});

it("支持分享直达、旧赛段锚点、失效 ID、无历史安全回首页与 404 状态", async () => {
  const { createClientRouter } = await import("../src/router");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/v1/colleges") return Response.json(collegeDirectory);
      if (url.includes("/competitions/grouped")) return Response.json(page1);
      if (url === "/api/v1/competitions/c-2") return Response.json(detailC2);
      return new Response(null, { status: 404 });
    }),
  );

  // 旧赛段锚点 #s-22 直达
  const router = createClientRouter(createMemoryHistory());
  await router.push("/home/competitions/c-2#s-22");
  await router.isReady();
  const app = mount(RouterView, {
    global: { plugins: [createPinia(), router] },
  });
  await flushPromises();
  expect(app.text()).toContain("进入复赛需提交商业计划书");

  expect(router.currentRoute.value.meta.hideTabBar).toBe(true);

  // 无历史记录时点返回按钮应安全回到首页，不死锁
  await app.get("header button.back-btn").trigger("click");
  await flushPromises();
  expect(router.currentRoute.value.name).toBe("home");
  expect(app.text()).toContain("第一页比赛");

  // 404 不存在比赛
  await router.push("/home/competitions/missing-id");
  await flushPromises();
  expect(app.text()).toContain("比赛不存在");

  // 非法格式 ID 拦截（不发请求）
  await router.push("/home/competitions/invalid$id");
  await flushPromises();
  expect(app.text()).toContain("无法打开比赛详情");

  app.unmount();
});

it("学院多选弹窗支持 Android 返回拦截关闭且未确认草稿不改变筛选", async () => {
  const { createClientRouter } = await import("../src/router");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/v1/colleges") return Response.json(collegeDirectory);
      return Response.json(page1);
    }),
  );

  const router = createClientRouter(createMemoryHistory());
  await router.push("/home");
  await router.isReady();
  const app = mount(RouterView, {
    attachTo: document.body,
    global: { plugins: [createPinia(), router] },
  });
  await flushPromises();

  await app.get("button.filter-entry").trigger("click");
  await flushPromises();
  // 在弹窗内点选农学院但未点确定
  await app
    .get('dialog button[data-college-id="agriculture"]')
    .trigger("click");
  expect(window.__hehuodaBack?.()).toBe("handled");
  await flushPromises();
  expect(router.currentRoute.value.query.hosts).not.toBe("agriculture");
  expect(window.__hehuodaBack?.()).toBe("pass");

  app.unmount();
});

it("详情页弱网自动恢复后仍恢复赛段展开与定位，503 后离线不误示自动重试，且同 URL 不同历史槽位保持独立位置", async () => {
  const { createClientRouter } = await import("../src/router");
  const { bindRouterHistoryTracker } =
    await import("../src/navigation-history");

  let scrollY = 0;
  const scrollCalls: number[] = [];
  vi.stubGlobal("scrollTo", (opts: { top?: number } | number) => {
    const top = typeof opts === "number" ? opts : (opts?.top ?? 0);
    scrollY = top;
    scrollCalls.push(top);
  });
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    get: () => scrollY,
  });

  const scrollIntoView = vi.fn();
  const origGetById = document.getElementById.bind(document);
  vi.spyOn(document, "getElementById").mockImplementation((id: string) => {
    const el = origGetById(id);
    if (el && id === "stage-s-22") {
      el.scrollIntoView = scrollIntoView;
    }
    return el;
  });

  let detailMode: "network-fail" | "http-503" | "ok" = "network-fail";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/v1/colleges") return Response.json(collegeDirectory);
      if (url.includes("/competitions/grouped")) return Response.json(page1);
      if (url === "/api/v1/competitions/c-2") {
        if (detailMode === "network-fail")
          throw new TypeError("Failed to fetch");
        if (detailMode === "http-503")
          return new Response(null, { status: 503 });
        return Response.json(detailC2);
      }
      return new Response(null, { status: 404 });
    }),
  );

  Object.defineProperty(window.history, "scrollRestoration", {
    configurable: true,
    writable: true,
    value: "auto",
  });

  const router = createClientRouter(createMemoryHistory());
  expect(window.history.scrollRestoration).toBe("manual");
  await router.push("/home/competitions/c-2?stage=s-22");
  await router.isReady();
  const app = mount(RouterView, {
    attachTo: document.body,
    global: { plugins: [createPinia(), router] },
  });
  await flushPromises();
  expect(app.text()).toContain("网络连接失败");

  // 联网恢复后必须执行 loadDetail 后处理：展开并定位到 s-22
  detailMode = "ok";
  window.dispatchEvent(new Event("online"));
  await flushPromises();
  expect(app.text()).toContain("进入复赛需提交商业计划书");
  expect(scrollIntoView).toHaveBeenCalled();

  // 第一个历史槽位滚到 300 -> 去列表 -> 同 URL 第二个历史槽位滚到 720
  scrollY = 300;
  window.dispatchEvent(new Event("scroll"));
  await router.push("/home");
  await flushPromises();
  await router.push("/home/competitions/c-2?stage=s-22");
  await flushPromises();
  scrollY = 720;
  window.dispatchEvent(new Event("scroll"));
  await router.push("/my/favorites");
  await flushPromises();

  scrollCalls.length = 0;
  router.back();
  await flushPromises();
  expect(scrollCalls).toContain(720);

  // 503 后离线不应隐藏手动重试
  detailMode = "http-503";
  await router.push("/home/competitions/c-2");
  await flushPromises();
  vi.stubGlobal("navigator", { onLine: false });
  window.dispatchEvent(new Event("offline"));
  await flushPromises();
  expect(app.get('[role="alert"]').text()).not.toContain(
    "恢复联网后将自动重试",
  );
  expect(app.find('[role="alert"] button').exists()).toBe(true);

  bindRouterHistoryTracker(router).dispose();
  app.unmount();
});

it("R4 底栏元信息兼容：详情与收藏子页隐藏全局底栏，首页保留底栏，且不破坏直达与返回", async () => {
  const { createClientRouter } = await import("../src/router");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/v1/colleges") return Response.json(collegeDirectory);
      if (url.includes("/competitions/grouped")) return Response.json(page1);
      if (url === "/api/v1/competitions/c-2") return Response.json(detailC2);
      return new Response(null, { status: 404 });
    }),
  );

  const router = createClientRouter(createMemoryHistory());
  await router.push("/home");
  await router.isReady();
  expect(router.currentRoute.value.meta.hideTabBar).toBeUndefined();

  await router.push("/my/favorites");
  expect(router.currentRoute.value.meta.hideTabBar).toBe(true);

  await router.push("/pages/home/competition?id=c-2");
  expect(router.currentRoute.value.name).toBe("competition-detail");
  expect(router.currentRoute.value.meta.hideTabBar).toBe(true);

  const app = mount(RouterView, {
    global: { plugins: [createPinia(), router] },
  });
  await flushPromises();
  expect(app.text()).toContain(detailC2.name);
  await app.get("header button.back-btn").trigger("click");
  await flushPromises();
  expect(router.currentRoute.value.name).toBe("favorites");
  expect(router.currentRoute.value.meta.hideTabBar).toBe(true);
  app.unmount();
});
