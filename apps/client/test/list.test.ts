// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia } from "pinia";
import { createMemoryHistory, RouterView } from "vue-router";
import { colleges } from "@hehuoda/client-domain/colleges";
import CompetitionList from "../src/CompetitionList.vue";

const capacitorGet = vi.hoisted(() => vi.fn());
vi.mock("@capacitor/core", () => ({
  CapacitorHttp: { get: capacitorGet },
  Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" },
  registerPlugin: () => ({ open: vi.fn() }),
}));

const collegeDirectory = colleges.map((c, order) => ({
  id: c.id,
  name: c.name,
  order,
}));

function makeEntry(
  id: string,
  name: string,
  stageId = `s-${id}`,
  status: "open" | "upcoming" | "closed" = "open",
  host = "agriculture",
) {
  return {
    competition: {
      id,
      name,
      edition: "2026",
      category: "学科竞赛",
      organizer: "教务处",
      origin: "official" as const,
    },
    primaryStatus: status,
    totalMatchedStages: 1,
    stages: [
      {
        id: stageId,
        name: "校赛报名",
        hosts: [host],
        scope: { kind: "all" as const, colleges: [], note: "" },
        status,
        conflict: false,
        deadline: { precision: "date" as const, value: "2026-12-31" },
        materialsAt: { precision: "unknown" as const, value: null },
      },
    ],
  };
}

const samplePage = {
  items: [makeEntry("c-1", "川农创新赛", "s-1")],
  page: 1,
  pageSize: 4,
  totalCompetitions: 1,
  totalStages: 1,
  totalPages: 1,
  hasMore: false,
  evaluatedAt: "2026-12-15T00:00:00Z",
};

const emptyPage = {
  items: [],
  page: 1,
  pageSize: 4,
  totalCompetitions: 0,
  totalStages: 0,
  totalPages: 1,
  hasMore: false,
  evaluatedAt: "2026-12-15T00:00:00Z",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  capacitorGet.mockReset();
});

it("游客同源请求失败后可在原页重试，空列表与失败分开显示", async () => {
  let listAttempts = 0;
  const get = vi.fn(async (url: string) => {
    if (url === "/api/v1/colleges") {
      return Response.json(collegeDirectory);
    }
    listAttempts += 1;
    if (listAttempts === 1) return new Response(null, { status: 503 });
    return Response.json(emptyPage);
  });
  vi.stubGlobal("fetch", get);
  const page = mount(CompetitionList, { global: { plugins: [createPinia()] } });
  expect(page.text()).toContain("正在加载");
  await flushPromises();
  expect(get).toHaveBeenCalledWith(
    "/api/v1/colleges",
    expect.objectContaining({ credentials: "omit", redirect: "error" }),
  );
  expect(get).toHaveBeenCalledWith(
    "/api/v1/competitions/grouped?page=1&pageSize=4",
    expect.objectContaining({ credentials: "omit", redirect: "error" }),
  );
  expect(page.get('[role="alert"]').text()).toContain("加载失败");
  await page.get("button").trigger("click");
  await flushPromises();
  expect(listAttempts).toBe(2);
  expect(page.text()).toContain("暂无公开比赛");
  page.unmount();
});

it("拒绝格式错误的成功响应，不显示无效比赛", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/v1/colleges") return Response.json(collegeDirectory);
      return Response.json({ items: [{}] });
    }),
  );
  const page = mount(CompetitionList, { global: { plugins: [createPinia()] } });
  await flushPromises();
  expect(page.get('[role="alert"]').text()).toContain("加载失败");
  expect(page.find("article").exists()).toBe(false);
  page.unmount();
});

it("已有列表后刷新失败时隐藏旧更新时间，点击回到顶部会滚动并聚焦", async () => {
  let listCalls = 0;
  const get = vi.fn(async (url: string) => {
    if (url === "/api/v1/colleges") return Response.json(collegeDirectory);
    listCalls += 1;
    if (listCalls === 1) return Response.json(samplePage);
    return new Response(null, { status: 503 });
  });
  const scrollTo = vi.fn();
  vi.stubGlobal("fetch", get);
  vi.stubGlobal("scrollTo", scrollTo);
  const page = mount(CompetitionList, {
    attachTo: document.body,
    global: { plugins: [createPinia()] },
  });
  await flushPromises();
  expect(page.get("footer").text()).toContain("更新于");

  await page.get('a[href="#top"]').trigger("click");
  await flushPromises();
  expect(scrollTo).toHaveBeenCalledWith({ top: 0 });
  expect(document.activeElement?.id).toBe("top");

  await page.get("button").trigger("click");
  await flushPromises();
  expect(page.get('[role="alert"]').text()).toContain("加载失败");
  expect(page.get("footer").text()).not.toContain("更新于");
  expect(page.get("footer").text()).toContain("禾伙搭 · 比赛信息");
  page.unmount();
});

it("Android 未配置测试服务时显示断连提示且不发起网络请求", async () => {
  vi.stubEnv("MODE", "android");
  vi.stubEnv("VITE_PREVIEW_API_BASE", "");
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  const page = mount(CompetitionList, { global: { plugins: [createPinia()] } });
  await flushPromises();
  expect(page.text()).toContain("尚未连接测试服务");
  expect(page.find("button").exists()).toBe(false);
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(capacitorGet).not.toHaveBeenCalled();
  page.unmount();
});

it("Android 配置测试服务后通过 CapacitorHttp 禁重定向读取首组比赛并校验状态码", async () => {
  vi.stubEnv("MODE", "android");
  vi.stubEnv("VITE_PREVIEW_API_BASE", "https://test.example.org/api/v1");
  let listCalls = 0;
  capacitorGet.mockImplementation(async (opts: { url: string }) => {
    if (opts.url.endsWith("/colleges")) {
      return { status: 200, data: collegeDirectory };
    }
    listCalls += 1;
    if (listCalls === 1) return { status: 503, data: null };
    return { status: 200, data: samplePage };
  });
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  const page = mount(CompetitionList, { global: { plugins: [createPinia()] } });
  await flushPromises();
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(capacitorGet).toHaveBeenCalledWith({
    url: "https://test.example.org/api/v1/competitions/grouped?page=1&pageSize=4",
    disableRedirects: true,
    connectTimeout: 5000,
    readTimeout: 5000,
    responseType: "json",
  });
  expect(page.get('[role="alert"]').text()).toContain("加载失败");

  await page.get("button").trigger("click");
  await flushPromises();
  expect(page.text()).toContain("川农创新赛");
  page.unmount();
});

it("支持 / 与 /home 入口渲染比赛发现列表", async () => {
  const { createClientRouter } = await import("../src/router");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/v1/colleges") return Response.json(collegeDirectory);
      return Response.json(samplePage);
    }),
  );
  const router = createClientRouter(createMemoryHistory());
  await router.push("/home");
  await router.isReady();
  const app = mount(RouterView, {
    global: { plugins: [createPinia(), router] },
  });
  await flushPromises();
  expect(app.text()).toContain("川农创新赛");
  await router.push("/");
  await flushPromises();
  expect(app.text()).toContain("川农创新赛");
  app.unmount();
});

it("支持学院多选、显式空选、关键词搜索、状态筛选与分页，改条件回第一页并校验服务端页码纠偏", async () => {
  const { createClientRouter } = await import("../src/router");
  const requestedUrls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      requestedUrls.push(url);
      if (url === "/api/v1/colleges") return Response.json(collegeDirectory);
      const parsed = new URL(url, "http://localhost");
      const hosts = parsed.searchParams.get("hosts");
      const q = parsed.searchParams.get("q") ?? "";
      const status = parsed.searchParams.get("status") ?? "";
      const page = Number(parsed.searchParams.get("page") ?? "1");
      if (hosts === "") {
        return Response.json(emptyPage);
      }
      if (q === "未命中") {
        return Response.json(emptyPage);
      }
      if (page >= 9) {
        return Response.json({
          items: [makeEntry("c-last", "末页比赛")],
          page: 2,
          pageSize: 4,
          totalCompetitions: 5,
          totalStages: 5,
          totalPages: 2,
          hasMore: false,
          evaluatedAt: "2026-12-15T00:00:00Z",
        });
      }
      if (page === 2) {
        return Response.json({
          items: [makeEntry("c-5", "第二页比赛")],
          page: 2,
          pageSize: 4,
          totalCompetitions: 5,
          totalStages: 5,
          totalPages: 2,
          hasMore: false,
          evaluatedAt: "2026-12-15T00:00:00Z",
        });
      }
      return Response.json({
        items: [
          makeEntry(
            "c-1",
            hosts ? `学院:${hosts}:${q}:${status}` : `第1页:${q}:${status}`,
          ),
          makeEntry("c-2", "比赛2"),
          makeEntry("c-3", "比赛3"),
          makeEntry("c-4", "比赛4"),
        ],
        page: 1,
        pageSize: 4,
        totalCompetitions: 5,
        totalStages: 5,
        totalPages: 2,
        hasMore: true,
        evaluatedAt: "2026-12-15T00:00:00Z",
      });
    }),
  );

  const router = createClientRouter(createMemoryHistory());
  await router.push("/home?category=legacy&eligible=all&page=99");
  await router.isReady();
  const app = mount(RouterView, {
    global: { plugins: [createPinia(), router] },
  });
  await flushPromises();

  // 越界页码按服务端实际页码纠偏为第 2 页，不发 category/eligible
  expect(app.text()).toContain("末页比赛");
  expect(router.currentRoute.value.query.page).toBe("2");
  expect(
    requestedUrls.some(
      (u) => u.includes("category=") || u.includes("eligible="),
    ),
  ).toBe(false);

  // 点击状态筛选「尚未开始」应回到第 1 页
  await app.get("button.status-pill:nth-child(3)").trigger("click");
  await flushPromises();
  expect(router.currentRoute.value.query.page).toBeUndefined();
  expect(router.currentRoute.value.query.status).toBe("upcoming");
  expect(app.text()).toContain("第1页::upcoming");

  // 显式取消全选学院 -> 发送 hosts= 空值，展示「尚未选择学院」
  await app.get('button[aria-label="全部学院"]').trigger("click");
  await flushPromises();
  expect(app.text()).toContain("尚未选择学院");
  expect(requestedUrls.some((u) => u.includes("hosts=&"))).toBe(true);

  // 点「选回全部学院」恢复
  await app.get("button.retry-btn").trigger("click");
  await flushPromises();
  expect(app.text()).toContain("比赛4");

  // 选择农学院 + 关键词搜索（中文 IME 组字中不提交，结束后提交）
  await app.get('button[data-college-id="agriculture"]').trigger("click");
  await flushPromises();
  expect(app.text()).toContain("学院:agriculture::upcoming");

  const input = app.get('input[aria-label="搜索比赛名称、届次"]');
  await input.trigger("compositionstart");
  (input.element as HTMLInputElement).value = "chuangxin";
  await input.trigger("input");
  await flushPromises();
  expect(requestedUrls.some((u) => u.includes("q=chuangxin"))).toBe(false);

  (input.element as HTMLInputElement).value = "创新";
  await input.trigger("compositionend");
  await app.get('button[aria-label="搜索比赛"]').trigger("click");
  await flushPromises();
  expect(app.text()).toContain("学院:agriculture:创新:upcoming");

  // 翻页到第 2 页
  await app
    .get('nav[aria-label="比赛分页"] button:last-child')
    .trigger("click");
  await flushPromises();
  expect(app.text()).toContain("第二页比赛");
  app.unmount();
});

it("乱序响应不会覆盖最后一次筛选结果", async () => {
  const { createClientRouter } = await import("../src/router");
  let resolveSlow!: (res: Response) => void;
  let resolveFast!: (res: Response) => void;

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url === "/api/v1/colleges") {
        return Promise.resolve(Response.json(collegeDirectory));
      }
      if (url.includes("status=open")) {
        return new Promise<Response>((r) => {
          resolveSlow = r;
        });
      }
      if (url.includes("status=closed")) {
        return new Promise<Response>((r) => {
          resolveFast = r;
        });
      }
      return Promise.resolve(Response.json(samplePage));
    }),
  );

  const router = createClientRouter(createMemoryHistory());
  await router.push("/home");
  await router.isReady();
  const app = mount(RouterView, {
    global: { plugins: [createPinia(), router] },
  });
  try {
    await flushPromises();

    await app.get("button.status-pill:nth-child(2)").trigger("click"); // open (slow)
    await flushPromises();
    await app.get("button.status-pill:nth-child(4)").trigger("click"); // closed (fast)
    await flushPromises();

    resolveFast(
      Response.json({
        items: [makeEntry("c-closed", "已截止最新结果", "s-c", "closed")],
        page: 1,
        pageSize: 4,
        totalCompetitions: 1,
        totalStages: 1,
        totalPages: 1,
        hasMore: false,
        evaluatedAt: "2026-12-15T00:00:00Z",
      }),
    );
    await flushPromises();
    expect(app.text()).toContain("已截止最新结果");

    // 旧请求迟到返回，不得覆盖最新结果
    resolveSlow(
      Response.json({
        items: [makeEntry("c-open", "旧请求迟到结果", "s-o", "open")],
        page: 1,
        pageSize: 4,
        totalCompetitions: 1,
        totalStages: 1,
        totalPages: 1,
        hasMore: false,
        evaluatedAt: "2026-12-15T00:00:00Z",
      }),
    );
    await flushPromises();
    expect(app.text()).toContain("已截止最新结果");
    expect(app.text()).not.toContain("旧请求迟到结果");
  } finally {
    app.unmount();
  }
});

it("弱网恢复仅在页面可见、条件未变且确因网络失败时合并重试一次，服务端错误不自动重拉", async () => {
  const { createClientRouter } = await import("../src/router");
  let listAttempts = 0;
  let mode: "network-fail" | "http-503" | "ok" = "network-fail";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/v1/colleges") return Response.json(collegeDirectory);
      listAttempts += 1;
      if (mode === "network-fail") throw new TypeError("Failed to fetch");
      if (mode === "http-503") return new Response(null, { status: 503 });
      return Response.json(samplePage);
    }),
  );

  const router = createClientRouter(createMemoryHistory());
  await router.push("/home");
  await router.isReady();
  const app = mount(RouterView, {
    global: { plugins: [createPinia(), router] },
  });
  await flushPromises();
  expect(listAttempts).toBe(1);
  expect(app.get('[role="alert"]').text()).toContain("网络连接失败");

  // 触发多次 online 事件：恢复成功前只合并重拉一次，之后不再重复拉取
  mode = "ok";
  window.dispatchEvent(new Event("online"));
  window.dispatchEvent(new Event("online"));
  await flushPromises();
  expect(listAttempts).toBe(2);
  expect(app.text()).toContain("川农创新赛");

  // 成功后再次触发 online 不得刷新
  window.dispatchEvent(new Event("online"));
  await flushPromises();
  expect(listAttempts).toBe(2);

  // 服务端 503 错误后触发 online 不得自动重试
  mode = "http-503";
  await app.get("button").trigger("click");
  await flushPromises();
  expect(listAttempts).toBe(3);
  mode = "ok";
  window.dispatchEvent(new Event("online"));
  await flushPromises();
  expect(listAttempts).toBe(3);
  app.unmount();
});

it("保留未知查询参数、清理 page=1 脏 URL、刷新不隐藏已有列表，且 503 后离线不误示自动重试", async () => {
  const { createClientRouter } = await import("../src/router");
  let mode: "ok" | "slow-ok" | "http-503" = "ok";
  let resolveSlow!: (res: Response) => void;

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url === "/api/v1/colleges")
        return Promise.resolve(Response.json(collegeDirectory));
      if (mode === "slow-ok") {
        return new Promise<Response>((r) => {
          resolveSlow = r;
        });
      }
      if (mode === "http-503")
        return Promise.resolve(new Response(null, { status: 503 }));
      return Promise.resolve(Response.json(samplePage));
    }),
  );

  const router = createClientRouter(createMemoryHistory());
  await router.push(
    "/home?category=legacy&eligible=all&status=bad&page=1&from=share",
  );
  await router.isReady();
  const app = mount(RouterView, {
    global: { plugins: [createPinia(), router] },
  });
  await flushPromises();

  expect(router.currentRoute.value.query.category).toBeUndefined();
  expect(router.currentRoute.value.query.eligible).toBeUndefined();
  expect(router.currentRoute.value.query.status).toBeUndefined();
  expect(router.currentRoute.value.query.page).toBeUndefined();
  expect(router.currentRoute.value.query.from).toBe("share");

  // 刷新期间保留现有列表并展示刷新提示，筛选后仍保留未知参数 from=share
  mode = "slow-ok";
  await app.get("button.status-pill:nth-child(2)").trigger("click");
  await flushPromises();
  expect(router.currentRoute.value.query.from).toBe("share");
  expect(app.text()).toContain("正在刷新比赛列表");
  expect(app.text()).toContain("川农创新赛");
  resolveSlow(Response.json(samplePage));
  await flushPromises();

  // 503 服务端错误后切为离线，不得隐藏手动重试或承诺联网自动重试
  mode = "http-503";
  await app.get("header + main .heading button").trigger("click");
  await flushPromises();
  expect(app.get('[role="alert"]').text()).toContain("服务暂时不可用");
  vi.stubGlobal("navigator", { onLine: false });
  window.dispatchEvent(new Event("offline"));
  await flushPromises();
  expect(app.get('[role="alert"]').text()).not.toContain(
    "恢复联网后将自动重试",
  );
  expect(app.find("button.retry-btn").exists()).toBe(true);

  app.unmount();
});
