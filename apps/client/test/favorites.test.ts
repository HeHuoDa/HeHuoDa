// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia } from "pinia";
import { createMemoryHistory, RouterView } from "vue-router";
import { useFavorites } from "../src/favorites";

vi.mock("@capacitor/core", () => ({
  CapacitorHttp: { get: vi.fn() },
  Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" },
  registerPlugin: () => ({ open: vi.fn() }),
}));

const detailSample = {
  id: "c-10",
  name: "临时收藏测试赛",
  edition: "2026",
  category: "学科竞赛",
  organizer: "教务处",
  origin: "official" as const,
  evaluatedAt: "2026-12-15T00:00:00Z",
  tracks: [
    {
      id: "t-1",
      name: "常规",
      mode: "team" as const,
      members: "3人",
      rules: "无",
    },
  ],
  notices: [],
  stages: [
    {
      id: "s-1",
      name: "初赛",
      order: 0,
      organizer: "教务处",
      hosts: [],
      scope: { kind: "all" as const, colleges: [], note: "" },
      status: "open" as const,
      conflict: false,
      startsAt: { precision: "unknown" as const, value: null },
      deadline: { precision: "date" as const, value: "2026-12-31" },
      materialsAt: { precision: "unknown" as const, value: null },
      eventAt: { precision: "unknown" as const, value: null },
      timeNote: "",
      registration: "官网",
      sourceIds: [],
    },
    {
      id: "s-2",
      name: "决赛",
      order: 1,
      organizer: "教务处",
      hosts: [],
      scope: { kind: "all" as const, colleges: [], note: "" },
      status: "upcoming" as const,
      conflict: false,
      startsAt: { precision: "unknown" as const, value: null },
      deadline: { precision: "date" as const, value: "2027-01-15" },
      materialsAt: { precision: "unknown" as const, value: null },
      eventAt: { precision: "unknown" as const, value: null },
      timeNote: "",
      registration: "官网",
      sourceIds: [],
    },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("同一届不同赛段收藏按届次去重，详情与收藏页同步，支持下架、网络恢复与冷启动清空", async () => {
  const { createClientRouter } = await import("../src/router");

  let mode: "ok" | "network-fail" | "missing" = "ok";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/v1/competitions/c-10") {
        if (mode === "network-fail") throw new TypeError("Failed to fetch");
        if (mode === "missing") return new Response(null, { status: 404 });
        return Response.json(detailSample);
      }
      return Response.json({
        items: [],
        page: 1,
        pageSize: 4,
        totalCompetitions: 0,
        totalStages: 0,
        totalPages: 1,
        hasMore: false,
        evaluatedAt: "2026-12-15T00:00:00Z",
      });
    }),
  );

  const pinia = createPinia();
  const router = createClientRouter(createMemoryHistory());
  await router.push("/home/competitions/c-10?stage=s-1");
  await router.isReady();

  const app = mount(RouterView, {
    global: { plugins: [pinia, router] },
  });
  await flushPromises();

  const favStore = useFavorites(pinia);
  // 赛段 1 收藏
  await app.get("button.action-cell").trigger("click");
  expect(favStore.count).toBe(1);
  expect(app.text()).toContain("已收藏比赛");

  // 切换到同一届次的第二赛段 s-2：同一届次只能保留一份收藏
  await router.push("/home/competitions/c-10?stage=s-2");
  await flushPromises();
  expect(app.text()).toContain("已收藏比赛");
  favStore.add("c-10");
  expect(favStore.count).toBe(1);

  // 进入收藏页，普通切换不丢失，提示会话临时保存
  await router.push("/my/favorites");
  await flushPromises();
  expect(app.text()).toContain("仅当前会话有效，刷新页面或冷启动重启后会清空");
  expect(app.text()).toContain("临时收藏测试赛");

  // 模拟比赛已下架 (404)
  mode = "missing";
  favStore.clear();
  favStore.add("c-10");
  await flushPromises();
  expect(app.text()).toContain("比赛暂不可用");

  // 模拟网络失败后恢复联网自动重拉
  mode = "network-fail";
  favStore.clear();
  favStore.add("c-10");
  await flushPromises();
  expect(app.text()).toContain("暂时无法加载比赛");

  mode = "ok";
  window.dispatchEvent(new Event("online"));
  await flushPromises();
  expect(app.text()).toContain("临时收藏测试赛");

  // 取消收藏后展示空态
  await app.get("ol.fav-list button:last-child").trigger("click");
  await flushPromises();
  expect(favStore.count).toBe(0);
  expect(app.text()).toContain("还没有收藏的比赛");

  // 模拟页面刷新 / 冷启动：新 Pinia 实例为空
  const freshPinia = createPinia();
  expect(useFavorites(freshPinia).count).toBe(0);

  app.unmount();
});

it("收藏页并发加载一条成功一条网络失败时不误解除恢复闸门，且 503 离线不误示自动重试", async () => {
  const { createClientRouter } = await import("../src/router");

  let failA = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/v1/competitions/c-a") {
        if (failA) throw new TypeError("Failed to fetch");
        return Response.json({
          ...detailSample,
          id: "c-a",
          name: "恢复成功赛A",
        });
      }
      if (url === "/api/v1/competitions/c-b") {
        return Response.json({
          ...detailSample,
          id: "c-b",
          name: "首轮成功赛B",
        });
      }
      if (url === "/api/v1/competitions/c-503") {
        return new Response(null, { status: 503 });
      }
      return Response.json({
        items: [],
        page: 1,
        pageSize: 4,
        totalCompetitions: 0,
        totalStages: 0,
        totalPages: 1,
        hasMore: false,
        evaluatedAt: "2026-12-15T00:00:00Z",
      });
    }),
  );

  const pinia = createPinia();
  const favStore = useFavorites(pinia);
  favStore.add("c-a");
  favStore.add("c-b");

  const router = createClientRouter(createMemoryHistory());
  await router.push("/my/favorites");
  await router.isReady();

  const app = mount(RouterView, {
    global: { plugins: [pinia, router] },
  });
  await flushPromises();
  expect(app.text()).toContain("首轮成功赛B");
  expect(app.text()).toContain("暂时无法加载比赛");

  // 即使 c-b 已成功，联网后 c-a 仍应自动恢复
  failA = false;
  window.dispatchEvent(new Event("online"));
  await flushPromises();
  expect(app.text()).toContain("恢复成功赛A");

  // 503 后离线应保留手动重试，不显示自动重试文案
  favStore.add("c-503");
  await flushPromises();
  vi.stubGlobal("navigator", { onLine: false });
  window.dispatchEvent(new Event("offline"));
  await flushPromises();
  expect(app.get('[role="alert"]').text()).not.toContain(
    "恢复联网后将自动重试",
  );
  expect(app.text()).toContain("重试加载");

  app.unmount();
});
