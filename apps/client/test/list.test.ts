// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia } from "pinia";
import { createMemoryHistory, RouterView } from "vue-router";
import CompetitionList from "../src/CompetitionList.vue";

const capacitorGet = vi.hoisted(() => vi.fn());
vi.mock("@capacitor/core", () => ({
  CapacitorHttp: { get: capacitorGet },
}));

const samplePage = {
  items: [
    {
      competition: {
        id: "c-1",
        name: "川农创新赛",
        edition: "2026",
        category: "学科竞赛",
        organizer: "教务处",
        origin: "official",
      },
      primaryStatus: "open",
      totalMatchedStages: 1,
      stages: [
        {
          id: "s-1",
          name: "校赛报名",
          hosts: [],
          scope: { kind: "all", colleges: [], note: "" },
          status: "open",
          conflict: false,
          deadline: { precision: "date", value: "2026-12-31" },
          materialsAt: { precision: "unknown", value: null },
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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  capacitorGet.mockReset();
});

it("游客同源请求失败后可在原页重试，空列表与失败分开显示", async () => {
  const get = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({
        items: [],
        page: 1,
        pageSize: 4,
        totalCompetitions: 0,
        totalStages: 0,
        totalPages: 1,
        hasMore: false,
        evaluatedAt: "2026-12-15T00:00:00Z",
      }),
    );
  vi.stubGlobal("fetch", get);
  const page = mount(CompetitionList, { global: { plugins: [createPinia()] } });
  expect(page.text()).toContain("正在加载");
  await flushPromises();
  expect(get).toHaveBeenCalledWith(
    "/api/v1/competitions/grouped?page=1&pageSize=4",
    expect.objectContaining({ credentials: "omit", redirect: "error" }),
  );
  expect(page.get('[role="alert"]').text()).toContain("加载失败");
  await page.get("button").trigger("click");
  await flushPromises();
  expect(get).toHaveBeenCalledTimes(2);
  expect(page.text()).toContain("暂无公开比赛");
  page.unmount();
});

it("拒绝格式错误的成功响应，不显示无效比赛", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json({ items: [{}] })),
  );
  const page = mount(CompetitionList, { global: { plugins: [createPinia()] } });
  await flushPromises();
  expect(page.get('[role="alert"]').text()).toContain("加载失败");
  expect(page.find("article").exists()).toBe(false);
  page.unmount();
});

it("已有列表后刷新失败时隐藏旧更新时间，点击回到顶部会滚动并聚焦", async () => {
  const get = vi
    .fn()
    .mockResolvedValueOnce(Response.json(samplePage))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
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
  capacitorGet
    .mockResolvedValueOnce({ status: 503, data: null })
    .mockResolvedValueOnce({ status: 200, data: samplePage });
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
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(samplePage)));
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
