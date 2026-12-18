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
  localStorage?.clear?.();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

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
    setupH5SyncGlobals();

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

  it("ProfilePage 完整展示 waiting、authenticated（含资料失败重试）与 guest 原因", async () => {
    let failMeOnce = true;
    let failRefreshRateLimit = true;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/auth/refresh")) {
          if (failRefreshRateLimit) {
            failRefreshRateLimit = false;
            return Response.json(
              {
                code: "TOO_MANY_REQUESTS",
                message: "限流",
                details: { retryAfterSeconds: 25 },
              },
              { status: 429 },
            );
          }
          return Response.json(
            { code: "ACCOUNT_RESTRICTED", message: "账号受限" },
            { status: 403 },
          );
        }
        if (url.endsWith("/auth/me")) {
          if (failMeOnce) {
            failMeOnce = false;
            return Response.json({ message: "服务异常" }, { status: 500 });
          }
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
    await router.push("/profile");
    await router.isReady();

    const auth = useAuthStore();
    // 1. waiting(rate_limit) 真实渲染与提示
    await auth.restore();
    const page = mount(ProfilePage, { global: { plugins: [pinia, router] } });
    await flushPromises();
    expect(auth.waiting).toBe(true);
    expect(auth.waitingReason).toBe("rate_limit");
    expect(page.text()).toContain("请求限流等待中");
    expect(page.text()).toContain("重试恢复登录");

    // 2. authenticated + /auth/me 首次失败后点击「重新读取账号资料」恢复显示校园身份
    await auth.applySchoolLogin({
      kind: "active",
      user: { id: "u1", nickname: "川农小禾", status: "active" },
      accessToken: "at-1",
      accessExpiresAt: "2099-01-01T00:15:00.000Z",
      sessionExpiresAt: "2099-02-01T00:00:00.000Z",
    });
    await flushPromises();
    expect(auth.authenticated).toBe(true);
    expect(page.text()).toContain("川农小禾");
    expect(page.text()).toContain("重新读取账号资料");

    const reloadBtn = page
      .findAll("button")
      .find((b) => b.text().includes("重新读取账号资料"));
    expect(reloadBtn).toBeDefined();
    await reloadBtn!.trigger("click");
    await flushPromises();
    expect(page.text()).toContain("校园身份已验证");
    expect(page.text()).toContain("••••88");

    // 3. 退出确认后进入 logged_out guest
    const logoutBtn = page
      .findAll("button")
      .find((b) => b.text().includes("确认退出"));
    expect(logoutBtn).toBeDefined();
    await logoutBtn!.trigger("click");
    await flushPromises();
    expect(auth.guest).toBe(true);
    expect(page.text()).toContain("已退出登录");

    // 4. guest(restricted) 需重登原因展示
    localStorage.clear();
    await auth.restore();
    await flushPromises();
    expect(auth.guestReason).toBe("restricted");
    expect(page.text()).toContain("需要重新登录");
    page.unmount();
  });

  it("SchoolLoginForm 支持密码与短信模式切换、说明弹窗打开与隐藏底栏路由", async () => {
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

    // 挂载登录表单并测试密码与短信切换与说明弹窗
    const formComp = mount(SchoolLoginForm, {
      global: { plugins: [pinia, router] },
    });
    await flushPromises();
    expect(formComp.text()).toContain("密码登录");
    expect(formComp.text()).toContain("短信登录");

    const policyBtn = formComp
      .findAll("button")
      .find((b) => b.text().includes("查看完整说明"));
    expect(policyBtn).toBeDefined();
    await policyBtn!.trigger("click");
    await flushPromises();
    const policyDialog = formComp.find("dialog.hhr-dialog");
    expect(policyDialog.attributes("open")).toBeDefined();
    expect(policyDialog.text()).toContain("统一身份认证完整说明内容");
    expect(formComp.find("dialog h2#school-policy-dialog-title").exists()).toBe(
      true,
    );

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

  it("短信发送遇 CAMPUS_CAPTCHA_FAILED 自动刷图期保留表单挂载，Android 端不显示无效重试按钮", async () => {
    let challengeSeq = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/campus-verification/policy")) {
          return Response.json({ version: 2, content: "说明" });
        }
        if (url.endsWith("/auth/school/challenges")) {
          challengeSeq += 1;
          return Response.json(
            {
              id: `tx-${challengeSeq}`,
              status: "waiting",
              expiresAt: "2099-01-01T00:10:00.000Z",
              reason: null,
              holderToken: "holder-1",
              challenge: {
                version: `c${challengeSeq}`,
                imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
                expiresAt: "2099-01-01T00:05:00.000Z",
              },
            },
            { status: 201 },
          );
        }
        if (url.includes("/sms/send")) {
          return Response.json(
            { code: "CAMPUS_CAPTCHA_FAILED", message: "验证码错误" },
            { status: 400 },
          );
        }
        if (url.includes("/captcha")) {
          // 保持 Promise 在微任务后完成，验证刷新期 form 不卸载
          await new Promise((r) => setTimeout(r, 15));
          return Response.json({
            id: "tx-1",
            status: "waiting",
            expiresAt: "2099-01-01T00:10:00.000Z",
            reason: null,
            holderToken: "holder-1",
            challenge: {
              version: "c2",
              imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
              expiresAt: "2099-01-01T00:05:00.000Z",
            },
          });
        }
        if (url.endsWith("/auth/me")) {
          return Response.json({
            user: { id: "u1", nickname: "安端同学", status: "active" },
            campus: {
              status: "valid",
              termId: "2026-fall",
              verifiedAt: "2026-10-01T00:00:00.000Z",
              validUntil: "2099-02-01T00:00:00.000Z",
            },
            availability: { teaming: false },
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

    const form = mount(SchoolLoginForm, {
      global: { plugins: [pinia, router] },
    });
    await flushPromises();
    await form.get("#school-tab-sms").trigger("click");
    await form.get("#school-phone").setValue("13800138000");
    await form.get("#school-captcha").setValue("WRNG");
    await form.get("#school-consent").setValue(true);

    const originalFormEl = form.get("#school-login-form-panel").element;
    const smsBtn = form
      .findAll("button")
      .find((b) => b.text().includes("获取验证码"));
    await smsBtn!.trigger("click");
    await new Promise((r) => setTimeout(r, 5));
    // 刷图进行中，表单 DOM 节点保持同一实例不卸载
    expect(form.find("#school-login-form-panel").exists()).toBe(true);
    expect(form.get("#school-login-form-panel").element).toBe(originalFormEl);
    await flushPromises();
    await new Promise((r) => setTimeout(r, 25));
    await flushPromises();
    expect(form.find("#school-login-form-panel").exists()).toBe(true);
    form.unmount();

    // Android 模式下退出远端撤销未确认，ProfilePage 不渲染无效的「重试撤销远端会话」按钮
    vi.stubEnv("MODE", "android");
    vi.stubEnv("VITE_PREVIEW_API_BASE", "https://api.example/api/v1");
    const androidPinia = createPinia();
    setActivePinia(androidPinia);
    const authAndroid = useAuthStore();
    expect(authAndroid.isH5).toBe(false);
    await authAndroid.applySchoolLogin({
      kind: "active",
      user: { id: "u1", nickname: "安端同学", status: "active" },
      accessToken: "at-1",
      refreshToken: "rt-1",
      accessExpiresAt: "2099-01-01T00:15:00.000Z",
      sessionExpiresAt: "2099-02-01T00:00:00.000Z",
    });
    await authAndroid.logout();
    const profilePage = mount(ProfilePage, {
      global: { plugins: [androidPinia, router] },
    });
    await flushPromises();
    expect(authAndroid.logoutNotice).toBeTruthy();
    expect(profilePage.text()).not.toContain("重试撤销远端会话");
    profilePage.unmount();
  });
});
