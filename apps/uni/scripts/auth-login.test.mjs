import assert from "node:assert/strict";
import { after, test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { extname } from "node:path";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { mount, textOf } from "./component-host.mjs";
import { resolveReturnTarget } from "../src/navigation/return-target.ts";

/**
 * 学校唯一登录面板组件测试（H5）：用平台替身替换底层传输，验证表单交互、
 * Cookie+CSRF 提交、内存凭据、告知版本变化与平台存储隔离。
 */
const CLIENT_DOUBLE = `
import { createHttpClient } from "./http.ts";
const transport = (options) => globalThis.__uniRequest(options);
const readConfig = () => ({ baseUrl: "/api/v1", timeout: 5000 });
export const http = createHttpClient(transport, readConfig);
export const authedHttp = createHttpClient(transport, readConfig, {
  accessToken: () => globalThis.__authAccessToken?.() ?? null,
  refresh: () => globalThis.__authRefresh?.(),
  generation: () => globalThis.__authGeneration?.() ?? 0,
});
export function bindAuthSession(session) {
  globalThis.__authAccessToken = session.accessToken;
  globalThis.__authRefresh = session.refresh;
  globalThis.__authGeneration = session.generation;
}
`;

const loader = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && !extname(specifier)) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(url)) return next(url.href, context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith("/src/api/client.ts"))
      return { format: "module", shortCircuit: true, source: CLIENT_DOUBLE };
    return next(url, context);
  },
});
after(() => loader.deregister());

const tick = () => new Promise((resolve) => setImmediate(resolve));

const h5Credential = {
  kind: "active",
  user: { id: "u1", nickname: "禾伙搭用户", status: "active" },
  accessToken: "at-school-1",
  accessExpiresAt: "2099-01-01T00:15:00.000Z",
  sessionExpiresAt: "2099-02-01T00:00:00.000Z",
};
const profile = {
  user: { id: "u1", nickname: "禾伙搭用户", status: "active" },
  campus: {
    status: "valid",
    termId: "2026-fall",
    verifiedAt: "2026-10-25T10:00:00.000Z",
    validUntil: "2027-01-31T16:00:00.000Z",
  },
  availability: { teaming: false },
};
const challengePayload = (version = "c1") => ({
  id: "tx-1",
  status: "waiting",
  expiresAt: "2099-01-01T00:10:00.000Z",
  reason: null,
  holderToken: "ht-1",
  challenge: {
    version,
    imageDataUrl: "data:image/png;base64,AA==",
    expiresAt: "2099-01-01T00:05:00.000Z",
  },
});

function installPlatform({ platform = "web" } = {}) {
  const requests = [];
  const storage = new Map();
  const calls = { switchTab: 0, redirect: 0 };
  globalThis.__uniRequest = (options) => {
    requests.push(options);
    return { abort() {} };
  };
  globalThis.uni = {
    getSystemInfoSync: () => ({ uniPlatform: platform }),
    getStorageSync: (key) => storage.get(key) ?? "",
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: (key) => storage.delete(key),
    switchTab() {
      calls.switchTab += 1;
    },
    reLaunch() {},
    navigateTo() {},
    redirectTo() {
      calls.redirect += 1;
    },
    navigateBack() {},
  };
  globalThis.getCurrentPages = () => [{ route: "pages/auth/login" }];
  return { requests, storage, calls };
}

async function openPanel(
  props = {},
  platform = installPlatform(),
  targetPlatform = "H5",
) {
  setActivePinia(createPinia());
  const app = await mount(
    "../src/components/SchoolLoginPanel.vue",
    props,
    targetPlatform,
  );
  await tick();
  // policy + challenge
  assert.equal(platform.requests[0].url, "/api/v1/campus-verification/policy");
  platform.requests[0].success({
    statusCode: 200,
    data: { version: 2, content: "学校统一身份认证隐私说明" },
  });
  await tick();
  assert.equal(platform.requests[1].url, "/api/v1/auth/school/challenges");
  platform.requests[1].success({
    statusCode: 201,
    data: challengePayload("c1"),
  });
  await tick();
  await nextTick();

  const text = () => textOf(app.container);
  const button = (label) => {
    const node = app.find(
      (n) =>
        (n.type === "button" || n.props.role === "button") &&
        textOf(n).includes(label),
    );
    assert.ok(node, `找不到按钮：${label}`);
    return node;
  };
  const tab = (label) => {
    const node = app.find(
      (n) => n.props.role === "tab" && textOf(n).includes(label),
    );
    assert.ok(node, `找不到页签：${label}`);
    return node;
  };
  const consent = () =>
    app.find((node) => node.props.role === "checkbox") ??
    assert.fail("找不到说明勾选框");
  const input = async (id, value) => {
    const node = app.find((n) => n.type === "input" && n.props.id === id);
    assert.ok(node, `找不到输入框：${id}`);
    if (targetPlatform === "H5") node.props.onInput({ target: { value } });
    else node.props.onInput({ detail: { value } });
    await nextTick();
  };
  return { app, text, button, tab, consent, input, platform };
}

test("缺字段或未勾选说明时禁止提交，补齐且勾选后才允许提交", async () => {
  const panel = await openPanel();
  try {
    const submitBtn = panel.button("学校账号登录");
    assert.equal(submitBtn.props["aria-disabled"], true);
    assert.equal(
      panel.app.find((n) => n.props.id === "school-name"),
      undefined,
      "取消手填姓名输入框",
    );

    await panel.input("school-account", " 20240001 ");
    await panel.input("school-password", "pw-123");
    await panel.input("school-captcha", "abcd");
    assert.equal(
      panel.button("学校账号登录").props["aria-disabled"],
      true,
      "未勾选仍禁用",
    );

    panel.consent().props.onClick();
    await nextTick();
    assert.equal(panel.button("学校账号登录").props["aria-disabled"], false);
  } finally {
    panel.app.unmount();
  }
});

test("H5 学校登录带 withCredentials+CSRF、密码不写入存储并刷新资料后回跳", async () => {
  const panel = await openPanel();
  try {
    await panel.input("school-account", " 20240001 ");
    await panel.input("school-password", "  pw-secret  ");
    await panel.input("school-captcha", "1234");
    panel.consent().props.onClick();
    await nextTick();

    panel.button("学校账号登录").props.onClick();
    await tick();
    await nextTick();

    // 提交后页面密码与验证码立即清空
    assert.equal(
      panel.app.find((n) => n.props.id === "school-password")?.props.value ??
        "",
      "",
    );
    assert.equal(
      panel.app.find((n) => n.props.id === "school-captcha")?.props.value ?? "",
      "",
    );

    const submitReq = panel.platform.requests[2];
    assert.equal(submitReq.method, "POST");
    assert.equal(
      submitReq.url,
      "/api/v1/auth/school/challenges/tx-1/submit/h5",
    );
    assert.equal(submitReq.withCredentials, true);
    assert.equal(submitReq.header["X-Refresh-CSRF"], "1");
    assert.equal(submitReq.header.Authorization, undefined);
    assert.deepEqual(submitReq.data, {
      holderToken: "ht-1",
      account: "20240001",
      password: "  pw-secret  ",
      captcha: "1234",
      challengeVersion: "c1",
      consentVersion: 2,
    });

    submitReq.success({
      statusCode: 200,
      data: {
        id: "tx-1",
        status: "succeeded",
        expiresAt: "2099-01-01T00:10:00.000Z",
        reason: null,
        credential: h5Credential,
      },
    });
    await tick();

    const meReq = panel.platform.requests[3];
    assert.equal(meReq.method, "GET");
    assert.equal(meReq.url, "/api/v1/auth/me");
    assert.equal(meReq.header.Authorization, "Bearer at-school-1");
    meReq.success({ statusCode: 200, data: profile });
    await tick();
    await nextTick();

    assert.equal(panel.platform.storage.size, 0, "H5 不向本地存储写任何凭据");
    assert.match(panel.text(), /已登录：禾伙搭用户/);
    assert.equal(panel.platform.calls.switchTab, 1);
  } finally {
    panel.app.unmount();
  }
});

test("点击换一张刷新验证码并清除旧验证码输入", async () => {
  const panel = await openPanel();
  try {
    await panel.input("school-captcha", "old1");
    panel.button("换一张").props.onClick();
    await tick();
    await nextTick();

    assert.equal(
      panel.app.find((n) => n.props.id === "school-captcha").props.value,
      "",
    );
    const refreshReq = panel.platform.requests[2];
    assert.equal(refreshReq.url, "/api/v1/auth/school/challenges/tx-1/captcha");
    refreshReq.success({ statusCode: 200, data: challengePayload("c2") });
    await tick();
  } finally {
    panel.app.unmount();
  }
});

test("H5 与 Android 均为空存储：预置旧令牌也不读、不写、不清", async () => {
  const { platformAuthStorage } =
    await import("../src/auth/platform-storage.ts");
  // 预置遗留刷新令牌：空适配器必须不读回它，也不触碰平台存储。
  const STALE = "rt-stale-from-retired-platform";
  for (const platform of [
    "web",
    "h5",
    "app",
    "app-plus",
    "",
    "mp-weixin",
    "mp-alipay",
  ]) {
    const touched = [];
    globalThis.uni = {
      getSystemInfoSync: () => ({ uniPlatform: platform }),
      getStorageSync: (key) => {
        touched.push(["read", key]);
        return STALE;
      },
      setStorageSync: (key) => touched.push(["write", key]),
      removeStorageSync: (key) => touched.push(["clear", key]),
    };
    const storage = platformAuthStorage();
    assert.equal(storage.read(), null, `${platform || "空串"} read`);
    storage.write("rt-next");
    storage.clear();
    assert.deepEqual(touched, [], `${platform || "空串"} 未触碰平台存储`);
  }
  // 平台探测本身抛错时同样降级为空存储，不阻断本次会话。
  const touched = [];
  globalThis.uni = {
    getSystemInfoSync: () => {
      throw new Error("platform probe unavailable");
    },
    getStorageSync: () => touched.push("read"),
    setStorageSync: () => touched.push("write"),
    removeStorageSync: () => touched.push("clear"),
  };
  const fallback = platformAuthStorage();
  assert.equal(fallback.read(), null);
  fallback.write("rt-next");
  fallback.clear();
  assert.deepEqual(touched, []);
});

test("返回目标只接受注册表内的平台页面", () => {
  assert.equal(resolveReturnTarget("team-new"), "team-new");
  assert.equal(resolveReturnTarget("/pages/teams/new"), "team-new");
  assert.equal(
    resolveReturnTarget("/pages/teams/detail?id=abc"),
    "team-detail",
  );
  for (const raw of [
    "https://evil.example.com",
    "//evil.example.com",
    "weixin://dl/business",
    "javascript:alert(1)",
    "login",
    "register",
    "not-found",
    "profile",
    "pages/unknown/index",
    "",
    null,
    42,
  ])
    assert.equal(resolveReturnTarget(raw), null, String(raw));
});

test("Android APP-PLUS 学校登录走 /submit JSON 契约、不写明文存储、支持键盘焦点顺移与降级提示", async () => {
  const nativeCredential = {
    kind: "active",
    user: { id: "u1", nickname: "禾伙搭用户", status: "active" },
    accessToken: "at-android-1",
    refreshToken: "rt-android-1",
    accessExpiresAt: "2099-01-01T00:15:00.000Z",
    sessionExpiresAt: "2099-02-01T00:00:00.000Z",
  };
  const panel = await openPanel(
    { entry: "login" },
    installPlatform({ platform: "app" }),
    "APP-PLUS",
  );
  try {
    const field = (id) =>
      panel.app.find((n) => n.type === "input" && n.props.id === id);

    // 软键盘确认键类型与焦点顺移：学号 → 密码 → 验证码
    assert.equal(field("school-account").props["confirm-type"], "next");
    assert.equal(field("school-account").props["confirm-hold"], true);
    assert.equal(field("school-password").props["confirm-type"], "next");
    assert.equal(field("school-captcha").props["confirm-type"], "done");
    assert.equal(field("school-captcha").props["confirm-hold"], false);

    field("school-account").props.onConfirm();
    await nextTick();
    await nextTick();
    assert.equal(field("school-password").props.focus, true);

    field("school-password").props.onConfirm();
    await nextTick();
    await nextTick();
    assert.equal(field("school-captcha").props.focus, true);

    await panel.input("school-account", " 20240001 ");
    await panel.input("school-password", "pw-secret");
    await panel.input("school-captcha", "old1");

    // 验证码刷新保留学号并清旧验证码
    panel.button("换一张").props.onClick();
    await tick();
    await nextTick();
    assert.equal(field("school-captcha").props.value, "");
    const refreshReq = panel.platform.requests[2];
    assert.equal(refreshReq.url, "/api/v1/auth/school/challenges/tx-1/captcha");
    refreshReq.success({ statusCode: 200, data: challengePayload("c2") });
    await tick();
    await nextTick();

    await panel.input("school-captcha", "5678");
    panel.consent().props.onClick();
    await nextTick();

    // 验证码键盘确认直接提交到原生 /submit
    field("school-captcha").props.onConfirm();
    await tick();
    await nextTick();
    assert.equal(field("school-password")?.props.value ?? "", "");
    assert.equal(field("school-captcha")?.props.value ?? "", "");

    const submitReq = panel.platform.requests[3];
    assert.equal(submitReq.method, "POST");
    assert.equal(submitReq.url, "/api/v1/auth/school/challenges/tx-1/submit");
    assert.equal(submitReq.withCredentials, undefined);
    assert.equal(submitReq.header, undefined);
    assert.equal(submitReq.data.challengeVersion, "c2");

    submitReq.success({
      statusCode: 200,
      data: {
        id: "tx-1",
        status: "succeeded",
        expiresAt: "2099-01-01T00:10:00.000Z",
        reason: null,
        credential: nativeCredential,
      },
    });
    await tick();

    const meReq = panel.platform.requests[4];
    assert.equal(meReq.url, "/api/v1/auth/me");
    assert.equal(meReq.header.Authorization, "Bearer at-android-1");
    meReq.success({ statusCode: 200, data: profile });
    await tick();
    await nextTick();

    assert.equal(
      panel.platform.storage.size,
      0,
      "Android 不得回退明文 uni.setStorageSync",
    );
    assert.match(panel.text(), /已登录：禾伙搭用户/);
    // Node 测试环境无 plus.android，storageDegraded 为 true，界面提示重启需重新登录
    assert.match(panel.text(), /安全存储不可用.*重启应用后需要重新登录/);
    assert.equal(panel.platform.calls.switchTab, 1);
  } finally {
    panel.app.unmount();
  }
});

test("Android APP-PLUS 提交超时后经 /status 查询 404 可恢复重新获取验证码", async () => {
  const panel = await openPanel(
    { entry: "login" },
    installPlatform({ platform: "app" }),
    "APP-PLUS",
  );
  try {
    await panel.input("school-account", "20240002");
    await panel.input("school-password", "pw-secret");
    await panel.input("school-captcha", "1234");
    panel.consent().props.onClick();
    await nextTick();

    panel.button("学校账号登录").props.onClick();
    await tick();

    const submitReq = panel.platform.requests[2];
    assert.equal(submitReq.url, "/api/v1/auth/school/challenges/tx-1/submit");
    submitReq.fail({ errMsg: "request:fail timeout" });
    await tick();
    await nextTick();

    const statusReq = panel.platform.requests[3];
    assert.equal(statusReq.url, "/api/v1/auth/school/challenges/tx-1/status");
    statusReq.success({
      statusCode: 404,
      data: { code: "CAMPUS_INVALID_SESSION", message: "not found" },
    });
    await tick();
    await nextTick();

    assert.match(panel.text(), /原登录会话已失效/);
    const restartBtn = panel.button("重新获取验证码");
    restartBtn.props.onClick();
    await tick();
    assert.equal(
      panel.platform.requests[4].url,
      "/api/v1/auth/school/challenges",
    );
  } finally {
    panel.app.unmount();
  }
});

test("完整说明弹层注册页面弹窗栈，关闭后恢复未开启状态", async () => {
  const { dialogStack } = await import("../src/navigation/dialog-stack.ts");
  const p = installPlatform({ platform: "app" });
  globalThis.uni.getWindowInfo = () => ({ windowHeight: 800 });
  globalThis.uni.onWindowResize = () => {};
  globalThis.uni.offWindowResize = () => {};
  const panel = await openPanel({ entry: "login" }, p, "APP-PLUS");
  try {
    assert.equal(dialogStack.has(), false);
    panel.button("查看完整说明").props.onClick();
    await nextTick();
    await nextTick();
    assert.equal(dialogStack.has(), true);
    assert.equal(dialogStack.top()?.id, "school-policy-dialog");
    assert.match(panel.text(), /学校统一身份认证隐私说明/);
    assert.equal(dialogStack.closeTop(), "closed");
    await nextTick();
    assert.equal(dialogStack.has(), false);
  } finally {
    panel.app.unmount();
  }
});

test("H5 切换短信登录、发送短信保持等待态并带 Cookie+CSRF 完成登录，切回密码清空敏感输入", async () => {
  const panel = await openPanel();
  try {
    const pwdTab = panel.tab("密码登录");
    const smsTab = panel.tab("短信登录");
    assert.equal(pwdTab.props["aria-selected"], true);
    assert.equal(smsTab.props["aria-selected"], false);

    await panel.input("school-password", "tmp-pw");
    await panel.input("school-captcha", "tmp1");
    smsTab.props.onClick();
    await nextTick();
    assert.equal(smsTab.props["aria-selected"], true);
    assert.equal(
      panel.app.find((n) => n.props.id === "school-captcha")?.props.value ?? "",
      "",
    );

    await panel.input("school-phone", "13800000000");
    await panel.input("school-captcha", "8899");
    panel.consent().props.onClick();
    await nextTick();

    panel.button("获取验证码").props.onClick();
    await tick();
    await nextTick();

    const smsSendReq = panel.platform.requests[2];
    assert.equal(
      smsSendReq.url,
      "/api/v1/auth/school/challenges/tx-1/sms/send",
    );
    assert.deepEqual(smsSendReq.data, {
      holderToken: "ht-1",
      phone: "13800000000",
      captcha: "8899",
      challengeVersion: "c1",
      consentVersion: 2,
    });
    smsSendReq.success({
      statusCode: 200,
      data: {
        id: "tx-1",
        status: "waiting",
        expiresAt: "2099-01-01T00:10:00.000Z",
        reason: null,
        challengeVersion: "c1",
        cooldownSeconds: 60,
        resendAvailableAt: new Date(Date.now() + 60_000).toISOString(),
      },
    });
    await tick();
    await nextTick();

    // 短信发送后图形验证码消费，但短信表单与提交按钮保持可见
    assert.ok(panel.app.find((n) => n.props.id === "school-sms-code"));
    assert.match(panel.text(), /后重发/);
    await panel.input("school-sms-code", "654321");

    const submitBtn = panel.button("学校账号登录");
    assert.equal(submitBtn.props["aria-disabled"], false);
    submitBtn.props.onClick();
    await tick();
    await nextTick();

    const smsSubmitReq = panel.platform.requests[3];
    assert.equal(
      smsSubmitReq.url,
      "/api/v1/auth/school/challenges/tx-1/sms/submit/h5",
    );
    assert.equal(smsSubmitReq.withCredentials, true);
    assert.equal(smsSubmitReq.header["X-Refresh-CSRF"], "1");
    assert.deepEqual(smsSubmitReq.data, {
      holderToken: "ht-1",
      phone: "13800000000",
      smsCode: "654321",
      consentVersion: 2,
    });
    smsSubmitReq.success({
      statusCode: 200,
      data: {
        id: "tx-1",
        status: "succeeded",
        expiresAt: "2099-01-01T00:10:00.000Z",
        reason: null,
        credential: h5Credential,
      },
    });
    await tick();
    panel.platform.requests[4].success({ statusCode: 200, data: profile });
    await tick();
    await nextTick();
    assert.match(panel.text(), /已登录：禾伙搭用户/);
  } finally {
    panel.app.unmount();
  }
});

test("Android APP-PLUS 短信登录走原生 /sms/submit JSON Token 契约", async () => {
  const nativeCredential = {
    kind: "active",
    user: { id: "u1", nickname: "禾伙搭用户", status: "active" },
    accessToken: "at-android-1",
    refreshToken: "rt-android-1",
    accessExpiresAt: "2099-01-01T00:15:00.000Z",
    sessionExpiresAt: "2099-02-01T00:00:00.000Z",
  };
  const panel = await openPanel(
    { entry: "login" },
    installPlatform({ platform: "app" }),
    "APP-PLUS",
  );
  try {
    panel.tab("短信登录").props.onClick();
    await nextTick();
    await panel.input("school-phone", "13900000000");
    await panel.input("school-captcha", "1234");
    panel.consent().props.onClick();
    await nextTick();
    panel.button("获取验证码").props.onClick();
    await tick();
    panel.platform.requests[2].success({
      statusCode: 200,
      data: {
        id: "tx-1",
        status: "waiting",
        expiresAt: "2099-01-01T00:10:00.000Z",
        reason: null,
        challengeVersion: "c1",
        cooldownSeconds: 60,
        resendAvailableAt: new Date(Date.now() + 60_000).toISOString(),
      },
    });
    await tick();
    await nextTick();
    await panel.input("school-sms-code", "112233");
    panel.button("学校账号登录").props.onClick();
    await tick();
    const smsSubmitReq = panel.platform.requests[3];
    assert.equal(
      smsSubmitReq.url,
      "/api/v1/auth/school/challenges/tx-1/sms/submit",
    );
    assert.equal(smsSubmitReq.withCredentials, undefined);
    smsSubmitReq.success({
      statusCode: 200,
      data: {
        id: "tx-1",
        status: "succeeded",
        expiresAt: "2099-01-01T00:10:00.000Z",
        reason: null,
        credential: nativeCredential,
      },
    });
    await tick();
    panel.platform.requests[4].success({ statusCode: 200, data: profile });
    await tick();
    await nextTick();
    assert.match(panel.text(), /已登录：禾伙搭用户/);
  } finally {
    panel.app.unmount();
  }
});
