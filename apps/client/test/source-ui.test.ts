// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia } from "pinia";
import { createMemoryHistory, RouterView } from "vue-router";
import type { CompetitionDetail } from "@hehuoda/api-types";

const readerOpen = vi.hoisted(() => vi.fn());
const capacitorGet = vi.hoisted(() => vi.fn());
vi.mock("@capacitor/core", () => ({
  CapacitorHttp: { get: capacitorGet },
  Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" },
  registerPlugin: () => ({ open: readerOpen }),
}));

function detailWithUrl(url: string): CompetitionDetail {
  return {
    id: "c-src",
    name: "原文测试赛",
    edition: "2026",
    category: "学科竞赛",
    organizer: "教务处",
    origin: "official" as const,
    evaluatedAt: "2026-12-15T00:00:00Z",
    tracks: [],
    notices: [
      {
        id: "n-1",
        title: "官方通知原文",
        publisher: "外部主办方",
        kind: "registration" as const,
        url,
        publishedAt: "2026-12-01T00:00:00Z",
        checkedAt: "2026-12-15T00:00:00Z",
      },
    ],
    stages: [
      {
        id: "s-1",
        name: "报名阶段",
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
        sourceIds: ["n-1"],
      },
    ],
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  readerOpen.mockReset();
  capacitorGet.mockReset();
});

it("H5 合法非川农 HTTPS 原文使用断开 opener 的新标签打开，且始终提供独立复制与手动复制回退", async () => {
  const { createClientRouter } = await import("../src/router");
  const validUrl = "https://official-contest.org/notice/2026.html?id=1";

  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(detailWithUrl(validUrl))),
  );
  const writeText = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("denied"));
  vi.stubGlobal("navigator", { clipboard: { writeText } });

  const router = createClientRouter(createMemoryHistory());
  await router.push("/home/competitions/c-src");
  await router.isReady();
  const app = mount(RouterView, {
    global: { plugins: [createPinia(), router] },
  });
  await flushPromises();

  const link = app.get('a[target="_blank"]');
  expect(link.attributes("href")).toBe(validUrl);
  expect(link.attributes("rel")).toBe("noopener noreferrer");

  // 独立复制按钮可用
  await app.get("button.copy-btn").trigger("click");
  await flushPromises();
  expect(writeText).toHaveBeenCalledWith(validUrl);
  expect(app.text()).toContain("官方链接已复制");

  // 剪贴板拒绝时降级展示可手动复制的原始链接
  await app.get("button.copy-btn").trigger("click");
  await flushPromises();
  expect(app.text()).toContain("手动复制");
  expect(app.text()).toContain(validUrl);

  app.unmount();
});

it("非法原文地址不得提供可点击外链或复制按钮", async () => {
  const { createClientRouter } = await import("../src/router");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(detailWithUrl("http://user:pass@127.0.0.1:8080/bad")),
    ),
  );

  const router = createClientRouter(createMemoryHistory());
  await router.push("/home/competitions/c-src");
  await router.isReady();
  const app = mount(RouterView, {
    global: { plugins: [createPinia(), router] },
  });
  await flushPromises();

  expect(app.find('a[target="_blank"]').exists()).toBe(false);
  expect(app.find("button.copy-btn").exists()).toBe(false);
  expect(app.text()).toContain("来源地址无效，无法打开或复制");
  app.unmount();
});

it("Android 阅读器打不开时仍保持独立复制可用，且兼容 pages/source/index", async () => {
  vi.stubEnv("MODE", "android");
  const { createClientRouter } = await import("../src/router");
  const validUrl = "https://example.org/news/article.htm?a=1%262";

  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(detailWithUrl(validUrl))),
  );
  readerOpen.mockRejectedValueOnce(new Error("activity unavailable"));

  const router = createClientRouter(createMemoryHistory());
  await router.push(
    `/pages/source/index?url=${encodeURIComponent(validUrl)}&title=${encodeURIComponent("测试原文")}`,
  );
  await router.isReady();
  const app = mount(RouterView, {
    global: { plugins: [createPinia(), router] },
  });
  await flushPromises();

  expect(app.text()).toContain("测试原文");
  await app.get(".source-actions button").trigger("click");
  await flushPromises();
  expect(readerOpen).toHaveBeenCalledWith({
    url: validUrl,
    title: "测试原文",
  });
  expect(app.text()).toContain("暂时无法打开内置原文阅读器");
  expect(app.find(".source-actions button:last-child").text()).toContain(
    "复制官方链接",
  );
  app.unmount();
});

it("openValidatedSource 在 noopener 返回 null 时不误报拦截，Android 补充文件打不开可独立复制该链接", async () => {
  const { openValidatedSource } = await import("../src/source-actions");
  const openSpy = vi.fn(() => null);
  vi.stubGlobal("window", { open: openSpy });
  const h5Res = await openValidatedSource("https://example.org/notice.htm");
  expect(h5Res.status).toBe("opened");
  expect(openSpy).toHaveBeenCalledWith(
    "https://example.org/notice.htm",
    "_blank",
    "noopener,noreferrer",
  );

  vi.unstubAllGlobals();
  vi.stubEnv("MODE", "android");
  vi.stubEnv("VITE_PREVIEW_API_BASE", "https://test.example.org/api/v1");
  const { createClientRouter } = await import("../src/router");
  const detail = detailWithUrl("https://example.org/main.htm");
  const extraUrl = "https://other.edu.cn/attachment.pdf";
  detail.notices.push({
    id: "n-extra",
    title: "补充附件",
    publisher: "协办方",
    kind: "supplement" as const,
    url: extraUrl,
    publishedAt: "2026-12-01T00:00:00Z",
    checkedAt: "2026-12-15T00:00:00Z",
  });
  capacitorGet.mockResolvedValue({ status: 200, data: detail });
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  readerOpen.mockRejectedValueOnce(new Error("blocked"));

  const router = createClientRouter(createMemoryHistory());
  await router.push("/home/competitions/c-src");
  await router.isReady();
  const app = mount(RouterView, {
    global: { plugins: [createPinia(), router] },
  });
  await flushPromises();

  await app.get("button.extra-link").trigger("click");
  await flushPromises();
  expect(app.text()).toContain("暂时无法打开内置原文阅读器");
  await app.get("button.inline-copy-btn").trigger("click");
  await flushPromises();
  expect(writeText).toHaveBeenCalledWith(extraUrl);
  app.unmount();
});

it("原文入口路由声明 hideTabBar: true 且兼容直达 /source 与 /pages/source/index", async () => {
  const { createClientRouter } = await import("../src/router");
  const router = createClientRouter(createMemoryHistory());

  await router.push("/source?url=https%3A%2F%2Fexample.org%2Fa");
  await router.isReady();
  expect(router.currentRoute.value.meta.hideTabBar).toBe(true);

  await router.push("/pages/source/index?url=https%3A%2F%2Fexample.org%2Fa");
  expect(router.currentRoute.value.meta.hideTabBar).toBe(true);
});
