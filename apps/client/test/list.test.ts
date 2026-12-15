// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia } from "pinia";
import CompetitionList from "../src/CompetitionList.vue";

afterEach(() => vi.unstubAllGlobals());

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
