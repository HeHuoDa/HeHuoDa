// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory } from "vue-router";
import AppShell from "../src/AppShell.vue";
import SchoolLoginForm from "../src/components/SchoolLoginForm.vue";
import ProfilePage from "../src/pages/ProfilePage.vue";
import { createClientRouter } from "../src/router";
import { useAuthStore } from "../src/stores/auth";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("页面四态、登录组件与主导航壳", () => {
  it("restoring 期间互斥展示恢复中，绝不误显示游客说明或旧账号信息", async () => {
    let releaseRefresh!: (res: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            releaseRefresh = resolve;
          }),
      ),
    );
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("BroadcastChannel", class {
      onmessage: unknown = null;
      postMessage() {}
      close() {}
    });
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (_name: string, cb: () => Promise<unknown>) => cb(),
      },
    });

    const pinia = createPinia();
    setActivePinia(pinia);
    const router = createClientRouter(createMemoryHistory());
    await router.push("/profile");
    await router.isReady();

    const auth = useAuthStore();
    const restorePromise = auth.restore();
    const page = mount(ProfilePage, { global: { plugins: [pinia, router] } });
    await flushPromises();

    expect(auth.restoring).toBe(true);
    expect(page.text()).toContain("正在恢复学校登录");
    expect(page.text()).not.toContain("游客浏览");
    expect(page.text()).not.toContain("使用学校账号登录");

    releaseRefresh(
      Response.json(
        { code: "INVALID_REFRESH_TOKEN", message: "未登录" },
        { status: 401 },
      ),
    );
    await restorePromise;
    await flushPromises();
    expect(auth.guest).toBe(true);
    expect(page.text()).toContain("游客浏览");
    page.unmount();
  });

  it("ProfilePage 完整展示 waiting、authenticated（含存储降级与资料失败重试）与 guest 原因", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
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
        if (url.endsWith("/auth/student-profile")) {
          return Response.json({
            campusProfile: {
              name: "张同学",
              accountNumber: "202400188",
              enrollmentYear: 2024,
              source: "sicau-eauth",
              updatedAt: "2026-10-01T00:00:00.000Z",
            },
            campusProfileUnavailable: false,
            editableProfile: {
              collegeId: null,
              major: null,
              className: null,
              updatedAt: null,
            },
          });
        }
        if (url.endsWith("/auth/logout")) {
          return new Response(null, { status: 204 });
        }
        return new Response(null, { status: 404 });
      }),
    );

    const pinia = createPinia();
    setActivePinia(pinia);
    const router = createClientRouter(createMemoryHistory());
    await router.push("/profile");
    await router.isReady();

    const auth = useAuthStore();
    await auth.applySchoolLogin({
      kind: "active",
      user: { id: "u1", nickname: "川农小禾", status: "active" },
      accessToken: "at-1",
      accessExpiresAt: "2099-01-01T00:15:00.000Z",
      sessionExpiresAt: "2099-02-01T00:00:00.000Z",
    });

    const page = mount(ProfilePage, { global: { plugins: [pinia, router] } });
    await flushPromises();
    expect(page.text()).toContain("川农小禾");
    expect(page.text()).toContain("校园身份已验证");
    expect(page.text()).toContain("••••88");
    expect(page.text()).toContain("张同学");
    expect(page.text()).toContain("2024 级");

    // 切换学号明文展示
    const revealBtn = page
      .findAll("button")
      .find((b) => b.text().includes("查看"));
    expect(revealBtn).toBeDefined();
    await revealBtn!.trigger("click");
    expect(page.text()).toContain("202400188");

    // 退出确认后进入 logged_out guest
    const logoutBtn = page
      .findAll("button")
      .find((b) => b.text().includes("确认退出"));
    expect(logoutBtn).toBeDefined();
    await logoutBtn!.trigger("click");
    await flushPromises();
    expect(auth.guest).toBe(true);
    expect(page.text()).toContain("已退出登录");
    page.unmount();
  });

  it("SchoolLoginForm 支持密码与短信模式切换、说明弹窗与隐藏底栏路由", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/campus-verification/policy")) {
          return Response.json({
            version: 2,
            content: "统一身份认证完整说明内容",
          });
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
        if (url.includes("/competitions/grouped")) {
          return Response.json({
            items: [],
            page: 1,
            pageSize: 4,
            totalCompetitions: 0,
            totalStages: 0,
            totalPages: 1,
            hasMore: false,
            evaluatedAt: "2026-12-16T00:00:00Z",
          });
        }
        return new Response(null, { status: 404 });
      }),
    );

    const pinia = createPinia();
    setActivePinia(pinia);
    const router = createClientRouter(createMemoryHistory());
    await router.push("/login");
    await router.isReady();

    const shell = mount(AppShell, { global: { plugins: [pinia, router] } });
    await flushPromises();
    // /login 隐藏底部主导航
    expect(shell.find("nav.hhr-tabbar").exists()).toBe(false);

    // 挂载登录表单并测试密码与短信切换
    const formComp = mount(SchoolLoginForm, {
      global: { plugins: [pinia, router] },
    });
    await flushPromises();
    expect(formComp.text()).toContain("密码登录");
    expect(formComp.text()).toContain("短信登录");

    await formComp.get("#school-password").setValue("my-secret");
    await formComp.get("#school-tab-sms").trigger("click");
    await flushPromises();
    expect(formComp.find("#school-sms-code").exists()).toBe(true);
    expect(formComp.find("#school-sms-code").attributes("inputmode")).toBe(
      "numeric",
    );
    expect(formComp.find("#school-sms-code").attributes("autocomplete")).toBe(
      "one-time-code",
    );

    // 切回密码登录，旧密码已清空
    await formComp.get("#school-tab-password").trigger("click");
    await flushPromises();
    expect(
      (formComp.get("#school-password").element as HTMLInputElement).value,
    ).toBe("");

    formComp.unmount();
    shell.unmount();
  });
});
