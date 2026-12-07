import { expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory } from "vue-router";
import ElementPlus from "element-plus";
import SourceChannels from "./SourceChannels.vue";
import { createOperationsService, operationsKey } from "../operations";
import { defaultSettings } from "../console/ingestion-control";
import { ConsoleError } from "../console/resource";

it("配置409时保留可见输入并锁定写入，不把提交错误当作读取失败", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([
      {
        id: "registered",
        publisher: "登记来源",
        collegeId: "college",
        enabled: true,
        channels: [{ id: "one", adapterId: "vsb-selectors", version: "1" }],
        channelStates: [
          {
            id: "one",
            settings: defaultSettings,
            enabled: true,
            baseline: "baseline",
            verificationStatus: "verified",
            pendingCount: 0,
          },
        ],
      },
    ])
    .mockRejectedValueOnce(new ConsoleError(409, "changed"));
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/source", component: SourceChannels }],
  });
  await router.push("/source");
  const wrapper = mount(
    { template: "<RouterView />" },
    {
      global: {
        plugins: [router, ElementPlus],
        provide: {
          [operationsKey as symbol]: createOperationsService({ request }),
        },
      },
      attachTo: document.body,
    },
  );
  await flushPromises();
  const input = () =>
    wrapper
      .findAll("label")
      .find((l) => l.text() === "请求预算")!
      .get<HTMLInputElement>("input");
  await input().setValue(20);
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "确认保存栏目配置")!
    .trigger("click");
  await flushPromises();
  await wrapper.get("#action-reason").setValue("并发基线核对");
  await wrapper.get("form.editor-form").trigger("submit");
  await flushPromises();
  expect(wrapper.text()).toContain("栏目基线已过期");
  expect(input().element.value).toBe("20");
  expect(wrapper.findAll("fieldset")[1]!.attributes("disabled")).toBeDefined();
  wrapper.unmount();
  document.body.innerHTML = "";
});

it("栏目刷新失败后不能通过切换栏目解锁旧快照", async () => {
  const channel = (id: string) => ({
    id,
    settings: defaultSettings,
    enabled: true,
    baseline: id,
    verificationStatus: "verified",
    verifiedAt: null,
    lastSuccessfulCheck: null,
    pendingCount: 0,
    backoffUntil: null,
  });
  const request = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([
      {
        id: "registered",
        publisher: "登记来源",
        collegeId: "college",
        enabled: true,
        channels: [
          { id: "one", adapterId: "vsb-selectors", version: "1" },
          { id: "two", adapterId: "vsb-selectors", version: "1" },
        ],
        channelStates: [channel("one"), channel("two")],
      },
    ]);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/source", component: SourceChannels }],
  });
  await router.push("/source");
  const wrapper = mount(
    { template: "<RouterView />" },
    {
      global: {
        plugins: [router, ElementPlus],
        provide: {
          [operationsKey as symbol]: createOperationsService({ request }),
        },
      },
    },
  );
  await flushPromises();
  expect(
    wrapper.get('select[aria-label="运营栏目"]').attributes("disabled"),
  ).toBeUndefined();
  request.mockRejectedValueOnce(new Error("offline"));
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "重新查询栏目")!
    .trigger("click");
  await flushPromises();
  expect(wrapper.find('select[aria-label="运营栏目"]').exists()).toBe(false);
  expect(wrapper.get('[role="alert"]').text()).toContain("请求失败");
  wrapper.unmount();
});
it("没有注册来源时仍展示学院目录，而不是把目录当成可执行来源", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce([
      {
        collegeId: "pending",
        collegeName: "待核验学院",
        checkedAt: "2026-10-28",
        reason: "尚未完成核验",
      },
    ])
    .mockResolvedValueOnce([]);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/source", component: SourceChannels }],
  });
  await router.push("/source");
  const wrapper = mount(
    { template: "<RouterView />" },
    {
      global: {
        plugins: [router, ElementPlus],
        provide: {
          [operationsKey as symbol]: createOperationsService({ request }),
        },
      },
    },
  );
  await flushPromises();
  expect(wrapper.text()).toContain("目录 1 院");
  expect(wrapper.text()).toContain("待核验学院");
  expect(wrapper.findAll("option")).toHaveLength(0);
  wrapper.unmount();
});
it("会话失效后不再读取目录与栏目，退出时不打无意义请求", async () => {
  const request = vi.fn().mockResolvedValue([]);
  const { adminHttp } = await import("../runtime");
  const session = adminHttp.state.session;
  const ready = adminHttp.state.ready;
  adminHttp.state.session = null;
  adminHttp.state.ready = true;
  try {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/source", component: SourceChannels }],
    });
    await router.push("/source");
    const wrapper = mount(
      { template: "<RouterView />" },
      {
        global: {
          plugins: [router, ElementPlus],
          provide: {
            [operationsKey as symbol]: createOperationsService({ request }),
          },
        },
        attachTo: document.body,
      },
    );
    await flushPromises();
    expect(request).not.toHaveBeenCalled();
    wrapper.unmount();
  } finally {
    adminHttp.state.session = session;
    adminHttp.state.ready = ready;
  }
});

it("管理端仅在单页栏目开放 single-page 选项，校验并提交单页证据，且展示覆盖限制", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([
      {
        id: "landscape-architecture",
        publisher: "风景园林学院",
        collegeId: "landscape-architecture",
        enabled: false,
        channels: [{ id: "default", adapterId: "vsb-selectors", version: "2" }],
        channelStates: [
          {
            id: "default",
            settings: defaultSettings,
            enabled: false,
            baseline: "b-multi",
            verificationStatus: "pending",
            pendingCount: 0,
            coverage: {},
            verification: [],
          },
        ],
      },
      {
        id: "horticulture",
        publisher: "园艺学院",
        collegeId: "horticulture",
        enabled: false,
        channels: [
          {
            id: "default",
            adapterId: "vsb-selectors",
            version: "1",
            pagination: { mode: "single-page" },
          },
        ],
        channelStates: [
          {
            id: "default",
            settings: defaultSettings,
            enabled: false,
            baseline: "b-single",
            verificationStatus: "pending",
            pendingCount: 0,
            coverage: {
              backfill: {
                total: 1,
                statuses: { succeeded: 1 },
                ranges: [
                  {
                    status: "succeeded",
                    from: "2025-12-07",
                    to: "2026-12-07",
                    pendingNotices: 0,
                    pendingPages: 0,
                    scope: "single-page-only",
                  },
                ],
              },
            },
            verification: [],
          },
        ],
      },
    ])
    .mockResolvedValueOnce({ id: "default", verificationStatus: "verified" })
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([]);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/source", component: SourceChannels }],
  });
  await router.push("/source");
  const wrapper = mount(
    { template: "<RouterView />" },
    {
      global: {
        plugins: [router, ElementPlus],
        provide: {
          [operationsKey as symbol]: createOperationsService({ request }),
        },
      },
      attachTo: document.body,
    },
  );
  await flushPromises();

  // 默认选中多页栏目：single-page 选项禁用
  const singlePageOption = () =>
    wrapper.get('option[value="single-page"]').element as HTMLOptionElement;
  expect(singlePageOption().disabled).toBe(true);

  // 切换到园艺学院单页栏目
  await wrapper
    .get('select[aria-label="运营栏目"]')
    .setValue("horticulture/default");
  await flushPromises();
  expect(singlePageOption().disabled).toBe(false);
  expect(wrapper.text()).toContain("仅限单页列表");
  expect(wrapper.text()).toContain("single-page-only");

  // 选择核验通过 + single-page，填写真实单页证据
  await wrapper
    .findAll("label")
    .find((l) => l.text().startsWith("核验结论"))!
    .get("select")
    .setValue("verified");
  await wrapper
    .findAll("label")
    .find((l) => l.text().startsWith("核验日期"))!
    .get("input")
    .setValue("2026-12-07");
  await wrapper
    .findAll("label")
    .find((l) => l.text().startsWith("分页结果"))!
    .get("select")
    .setValue("single-page");
  await wrapper
    .findAll("label")
    .find((l) => l.text().startsWith("公开赛事样本 URL"))!
    .get("textarea")
    .setValue("https://yyx.sicau.edu.cn/info/1058/9372.htm");

  // 仅填 next=null 时前端表单拒绝提交
  await wrapper.get("#sp-pagination-control").setValue("next=null");
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "确认登记核验")!
    .trigger("click");
  await flushPromises();
  expect(wrapper.get('[role="alert"]').text()).toContain("next=null");

  await wrapper
    .get("#sp-pagination-control")
    .setValue("首页上页1下页尾页（无翻页链接）");
  await wrapper.get("#sp-item-count").setValue("8");
  await wrapper.get("#sp-min-date").setValue("2026-09-09");
  await wrapper.get("#sp-max-date").setValue("2026-12-05");

  await wrapper
    .findAll("button")
    .find((b) => b.text() === "确认登记核验")!
    .trigger("click");
  await flushPromises();
  await wrapper.get("#action-reason").setValue("园艺学院单页实测核验");
  await wrapper.get("form.editor-form").trigger("submit");
  await flushPromises();

  expect(request).toHaveBeenCalledWith(
    "/ingestion/sources/horticulture/channels/default/verification",
    expect.objectContaining({
      method: "PUT",
      body: expect.objectContaining({
        status: "verified",
        checkedAt: "2026-12-07",
        paginationResult: "single-page",
        sampleUrls: ["https://yyx.sicau.edu.cn/info/1058/9372.htm"],
        singlePageEvidence: {
          paginationControl: "首页上页1下页尾页（无翻页链接）",
          itemCount: 8,
          minDate: "2026-09-09",
          maxDate: "2026-12-05",
        },
        reason: "园艺学院单页实测核验",
      }),
    }),
  );

  wrapper.unmount();
  document.body.innerHTML = "";
});
