import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createSchoolLoginController,
  initialSchoolLoginState,
  schoolLoginFailureMessage,
} from "../src/auth/school-login.ts";
import { RequestError } from "../src/api/http.ts";

const tick = () => new Promise((resolve) => setImmediate(resolve));

function deferred(cancelable = true) {
  let settle;
  const promise = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  promise.catch(() => {});
  return {
    promise,
    resolve: settle.resolve,
    reject: settle.reject,
    cancel() {
      if (cancelable) {
        settle.reject(new RequestError("cancelled", "请求已取消。"));
      }
    },
  };
}

function makeHarness(overrides = {}) {
  const calls = [];
  const authenticated = [];
  let gen = 0;
  let now = 1_700_000_000_000;
  const state = initialSchoolLoginState();

  const api = {
    schoolPolicy() {
      const req = deferred();
      calls.push({ label: "policy", req });
      return req;
    },
    schoolCreateChallenge() {
      const req = deferred();
      calls.push({ label: "create", req });
      return req;
    },
    schoolRefreshChallenge(id, holderToken) {
      const req = deferred();
      calls.push({ label: "refresh", id, holderToken, req });
      return req;
    },
    schoolSubmit(id, body) {
      const req = deferred();
      calls.push({
        label: "submit",
        channel: "native",
        id,
        body: { ...body },
        req,
      });
      return req;
    },
    schoolSubmitH5(id, body) {
      const req = deferred();
      calls.push({
        label: "submit",
        channel: "h5",
        id,
        body: { ...body },
        req,
      });
      return req;
    },
    schoolSmsSend(id, body) {
      const req = deferred();
      calls.push({
        label: "sms-send",
        id,
        body: { ...body },
        req,
      });
      return req;
    },
    schoolSmsSubmit(id, body) {
      const req = deferred();
      calls.push({
        label: "sms-submit",
        channel: "native",
        id,
        body: { ...body },
        req,
      });
      return req;
    },
    schoolSmsSubmitH5(id, body) {
      const req = deferred();
      calls.push({
        label: "sms-submit",
        channel: "h5",
        id,
        body: { ...body },
        req,
      });
      return req;
    },
    schoolQueryStatus(id, holderToken) {
      const req = deferred();
      calls.push({ label: "status", id, holderToken, req });
      return req;
    },
    schoolCancel(id, holderToken) {
      const req = deferred();
      calls.push({ label: "cancel", id, holderToken, req });
      return req;
    },
  };

  const controller = createSchoolLoginController(state, api, {
    h5: overrides.h5 ?? false,
    now: () => now,
    generation: () => gen,
    pollMaxAttempts: overrides.pollMaxAttempts ?? 3,
    pollIntervalMs: 0,
    delay: async () => {},
    onAuthenticated: async (cred) => {
      authenticated.push(cred);
    },
  });

  const policy = (version = 1) => ({
    version,
    content: `说明 v${version}`,
  });

  const challenge = (
    version = "c1",
    expiresAt = "2099-01-01T00:10:00.000Z",
  ) => ({
    id: "tx-1",
    status: "waiting",
    expiresAt,
    reason: null,
    holderToken: "ht-secret",
    challenge: {
      version,
      imageDataUrl: "data:image/png;base64,AAAA",
      expiresAt,
    },
  });

  const h5Cred = (token = "at-1") => ({
    kind: "active",
    user: { id: "u1", nickname: "禾伙搭用户", status: "active" },
    accessToken: token,
    accessExpiresAt: "2099-01-01T00:15:00.000Z",
    sessionExpiresAt: "2099-02-01T00:00:00.000Z",
  });

  const nativeCred = (token = "at-native-1") => ({
    kind: "active",
    user: { id: "u1", nickname: "禾伙搭用户", status: "active" },
    accessToken: token,
    refreshToken: "rt-native-1",
    accessExpiresAt: "2099-01-01T00:15:00.000Z",
    sessionExpiresAt: "2099-02-01T00:00:00.000Z",
  });

  async function enterReady(version = 1) {
    const p = controller.show();
    await tick();
    calls.at(-1).req.resolve(policy(version));
    await tick();
    calls.at(-1).req.resolve(challenge("c1"));
    await p;
  }

  return {
    state,
    calls,
    authenticated,
    controller,
    policy,
    challenge,
    h5Cred,
    nativeCred,
    enterReady,
    advanceNow: (ms) => {
      now += ms;
    },
    bumpGen: () => {
      gen += 1;
    },
  };
}

test("进入加载政策并建码：holderToken 不暴露在响应式 state 中", async () => {
  const h = makeHarness();
  await h.enterReady(2);
  assert.equal(h.state.policy?.version, 2);
  assert.equal(h.state.transaction?.id, "tx-1");
  assert.equal(h.state.transaction?.challenge?.version, "c1");
  assert.equal(
    JSON.stringify(h.state).includes("ht-secret"),
    false,
    "holderToken 只能驻留在控制器闭包的内存中",
  );
});

test("缺字段、未同意或图片失效时不发起提交；学号去空格、密码原样提交并立清凭据", async () => {
  const h = makeHarness();
  await h.enterReady();

  h.controller.edit("account", " 20240001 ");
  h.controller.edit("password", "  pw space  ");
  h.controller.edit("captcha", " abcd ");

  // 未勾选同意：不提交且提示
  assert.equal(await h.controller.submit(), false);
  assert.equal(h.calls.filter((c) => c.label === "submit").length, 0);

  // 缺密码：不提交
  h.controller.setConsented(true);
  h.controller.edit("password", "");
  assert.equal(await h.controller.submit(), false);
  assert.equal(h.state.fieldErrors.password, "请填写统一身份认证密码");
  assert.equal(h.calls.filter((c) => c.label === "submit").length, 0);

  // 图片失败：不提交且清除秘密
  h.controller.edit("password", "  pw space  ");
  h.controller.imageError();
  assert.equal(h.state.password, "");
  assert.equal(h.state.captcha, "");
  assert.equal(await h.controller.submit(), false);
  assert.equal(h.calls.filter((c) => c.label === "submit").length, 0);

  // 刷新验证码清除旧验证码答案，恢复图片正常
  await (() => {
    const p = h.controller.refresh();
    h.calls.at(-1).req.resolve(h.challenge("c2"));
    return p;
  })();
  h.controller.edit("password", "  pw space  ");
  h.controller.edit("captcha", " 1234 ");

  const pSubmit = h.controller.submit();
  assert.equal(h.state.password, "", "提交后立即清空页面密码");
  assert.equal(h.state.captcha, "", "提交后立即清空页面验证码");
  const sub = h.calls.find((c) => c.label === "submit");
  assert.deepEqual(sub.body, {
    holderToken: "ht-secret",
    account: "20240001",
    password: "  pw space  ",
    captcha: "1234",
    challengeVersion: "c2",
    consentVersion: 1,
  });

  sub.req.resolve({
    id: "tx-1",
    status: "succeeded",
    expiresAt: "2099-01-01T00:10:00.000Z",
    reason: null,
    credential: h.h5Cred("at-school"),
  });
  assert.equal(await pSubmit, true);
  assert.equal(h.authenticated.length, 1);
  assert.equal(h.authenticated[0].accessToken, "at-school");
});

test("验证码刷新清除旧验证码答案并保留已输入账号", async () => {
  const h = makeHarness();
  await h.enterReady();
  h.controller.edit("account", "20240002");
  h.controller.edit("captcha", "old");

  const p = h.controller.refresh();
  assert.equal(h.state.captcha, "");
  assert.equal(h.state.account, "20240002");
  h.calls.at(-1).req.resolve({
    ...h.challenge("c2"),
    holderToken: "ht-2",
  });
  await p;
  assert.equal(h.state.transaction?.challenge?.version, "c2");
});

test("告知版本过期时取消勾选并重读说明，绝不自动重发密码", async () => {
  const h = makeHarness();
  await h.enterReady(1);
  h.controller.setConsented(true);
  h.controller.edit("account", "20240003");
  h.controller.edit("password", "secret");
  h.controller.edit("captcha", "9999");

  const p = h.controller.submit();
  h.calls.at(-1).req.reject(
    new RequestError("http", "consent mismatch", {
      statusCode: 400,
      code: "CAMPUS_CONSENT_MISMATCH",
      details: { currentVersion: 3 },
    }),
  );
  await tick();
  h.calls.at(-1).req.resolve(h.policy(3));
  assert.equal(await p, false);

  assert.equal(h.state.consented, false);
  assert.equal(h.state.policy?.version, 3);
  assert.equal(h.state.password, "");
  assert.equal(h.calls.filter((c) => c.label === "submit").length, 1);
  assert.match(h.state.message, /认证说明已更新/);
});

test("提交结果不明时查原事务有界轮询；状态为 succeeded 但无凭据不得建立登录态", async () => {
  const h = makeHarness({ pollMaxAttempts: 2 });
  await h.enterReady();
  h.controller.setConsented(true);
  h.controller.edit("account", "20240004");
  h.controller.edit("password", "pw");
  h.controller.edit("captcha", "1111");

  const p = h.controller.submit();
  h.calls.at(-1).req.reject(new RequestError("timeout", "timeout"));
  await tick();
  // 第 1 次 status 返回 processing
  const status1 = h.calls.at(-1);
  assert.equal(status1.label, "status");
  assert.equal(status1.id, "tx-1");
  status1.req.resolve({
    id: "tx-1",
    status: "processing",
    expiresAt: "2099-01-01T00:10:00.000Z",
    reason: null,
  });
  await tick();
  // 第 2 次 status 返回 succeeded（状态接口不发凭据）
  const status2 = h.calls.at(-1);
  assert.equal(status2.label, "status");
  status2.req.resolve({
    id: "tx-1",
    status: "succeeded",
    expiresAt: "2099-01-01T00:10:00.000Z",
    reason: null,
  });
  assert.equal(await p, false);

  assert.equal(h.authenticated.length, 0, "状态接口不得直接建立登录态");
  assert.equal(
    h.calls.filter((c) => c.label === "submit").length,
    1,
    "不自动重发密码",
  );
  assert.equal(h.state.transaction?.status, "failed");
  assert.match(h.state.message, /未送达|未下发/);
});

test("取消与离页会中止在途请求，迟到响应不得恢复已取消或已替换事务", async () => {
  const h = makeHarness();
  await h.enterReady();
  h.controller.setConsented(true);
  h.controller.edit("account", "20240005");
  h.controller.edit("password", "pw");
  h.controller.edit("captcha", "2222");

  // 刷新验证码途中用户点击取消
  const refreshP = h.controller.refresh();
  const refreshCall = h.calls.at(-1);
  refreshCall.req.cancel = () => {}; // 模拟底层未能即时取消的迟到响应

  const cancelP = h.controller.cancel();
  h.calls.at(-1).req.resolve({
    id: "tx-1",
    status: "cancelled",
    expiresAt: "2099-01-01T00:10:00.000Z",
    reason: null,
  });
  await cancelP;
  assert.equal(h.state.transaction?.status, "cancelled");

  // 迟到的刷新响应回落：不得覆盖已取消状态
  refreshCall.req.resolve(h.challenge("late"));
  await refreshP;
  assert.equal(h.state.transaction?.status, "cancelled");
  assert.equal(h.state.transaction?.challenge, undefined);

  // 错误文案映射覆盖常见后端学校错误码
  assert.match(
    schoolLoginFailureMessage(
      new RequestError("http", "x", {
        statusCode: 400,
        code: "CAMPUS_IDENTITY_MISMATCH",
      }),
    ),
    /学号不匹配/,
  );
  assert.match(
    schoolLoginFailureMessage(
      new RequestError("http", "x", {
        statusCode: 429,
        code: "CAMPUS_RATE_LIMITED",
        details: { retryAfterSeconds: 15 },
      }),
    ),
    /15 秒/,
  );
  assert.match(
    schoolLoginFailureMessage(
      new RequestError("http", "x", {
        statusCode: 403,
        code: "ACCOUNT_RESTRICTED",
      }),
    ),
    /账号当前受限/,
  );
  assert.match(
    schoolLoginFailureMessage(
      new RequestError("http", "x", {
        statusCode: 400,
        code: "CAMPUS_UNSUPPORTED_VERIFICATION",
        details: { reason: "multiple_identities" },
      }),
    ),
    /学校返回多个身份/,
  );
  assert.doesNotMatch(
    schoolLoginFailureMessage(
      new RequestError("http", "x", {
        statusCode: 400,
        code: "CAMPUS_UNSUPPORTED_VERIFICATION",
      }),
    ),
    /多个身份/,
  );
});

test("仅验证码过期而事务仍有效时，提交立即清空秘密并自动刷新验证码", async () => {
  const h = makeHarness();
  const txExpires = "2099-01-01T00:10:00.000Z";
  const challengeExpiredAt = new Date(1_700_000_000_000 + 60_000).toISOString();

  const showP = h.controller.show();
  await tick();
  h.calls.at(-1).req.resolve(h.policy(1));
  await tick();
  h.calls.at(-1).req.resolve({
    id: "tx-1",
    status: "waiting",
    expiresAt: txExpires,
    reason: null,
    holderToken: "ht-secret",
    challenge: {
      version: "c1",
      imageDataUrl: "data:image/png;base64,AAAA",
      expiresAt: challengeExpiredAt,
    },
  });
  await showP;

  h.controller.setConsented(true);
  h.controller.edit("account", "20240001");
  h.controller.edit("password", "pw-secret");
  h.controller.edit("captcha", "1234");
  h.advanceNow(120_000);

  const submitP = h.controller.submit();
  assert.equal(h.state.password, "");
  assert.equal(h.state.captcha, "");
  assert.equal(h.calls.filter((c) => c.label === "submit").length, 0);

  const refreshCall = h.calls.at(-1);
  assert.equal(refreshCall.label, "refresh");
  assert.equal(refreshCall.id, "tx-1");
  refreshCall.req.resolve({
    ...h.challenge("c2", txExpires),
    holderToken: "ht-2",
  });
  assert.equal(await submitP, false);
  assert.equal(h.state.transaction?.status, "waiting");
  assert.equal(h.state.transaction?.challenge?.version, "c2");
  assert.equal(h.state.account, "20240001");
  assert.equal(h.state.consented, true);
  assert.match(h.state.message, /验证码已过期，已自动刷新/);
});

test("事务本身过期时，提交直接结束事务且不发起验证码刷新", async () => {
  const h = makeHarness();
  const expiredAt = new Date(1_700_000_000_000 + 60_000).toISOString();

  const showP = h.controller.show();
  await tick();
  h.calls.at(-1).req.resolve(h.policy(1));
  await tick();
  h.calls.at(-1).req.resolve(h.challenge("c1", expiredAt));
  await showP;

  h.controller.setConsented(true);
  h.controller.edit("account", "20240001");
  h.controller.edit("password", "pw-secret");
  h.controller.edit("captcha", "1234");
  h.advanceNow(120_000);

  assert.equal(await h.controller.submit(), false);
  assert.equal(h.state.password, "");
  assert.equal(h.state.captcha, "");
  assert.equal(h.state.transaction?.status, "expired");
  assert.equal(h.calls.filter((c) => c.label === "refresh").length, 0);
  assert.match(h.state.message, /本次登录已过期/);
});

test("双端提交分流：原生端走 schoolSubmit 传回 refreshToken，H5 走 schoolSubmitH5", async () => {
  const nativeH = makeHarness({ h5: false });
  await nativeH.enterReady();
  nativeH.controller.setConsented(true);
  nativeH.controller.edit("account", "20240001");
  nativeH.controller.edit("password", "pw");
  nativeH.controller.edit("captcha", "1234");
  const pNative = nativeH.controller.submit();
  const subNative = nativeH.calls.at(-1);
  assert.equal(subNative.channel, "native");
  subNative.req.resolve({
    id: "tx-1",
    status: "succeeded",
    expiresAt: "2099-01-01T00:10:00.000Z",
    reason: null,
    credential: nativeH.nativeCred("at-app"),
  });
  assert.equal(await pNative, true);
  assert.equal(nativeH.authenticated[0].refreshToken, "rt-native-1");

  const h5H = makeHarness({ h5: true });
  await h5H.enterReady();
  h5H.controller.setConsented(true);
  h5H.controller.edit("account", "20240001");
  h5H.controller.edit("password", "pw");
  h5H.controller.edit("captcha", "1234");
  const pH5 = h5H.controller.submit();
  const subH5 = h5H.calls.at(-1);
  assert.equal(subH5.channel, "h5");
  subH5.req.resolve({
    id: "tx-1",
    status: "succeeded",
    expiresAt: "2099-01-01T00:10:00.000Z",
    reason: null,
    credential: h5H.h5Cred("at-web"),
  });
  assert.equal(await pH5, true);
  assert.equal(h5H.authenticated[0].refreshToken, undefined);
});

test("status 查询返回 404 时标记事务过期并允许重开事务", async () => {
  const h = makeHarness({ pollMaxAttempts: 1 });
  await h.enterReady();
  h.controller.setConsented(true);
  h.controller.edit("account", "20240001");
  h.controller.edit("password", "pw");
  h.controller.edit("captcha", "1234");

  const p = h.controller.submit();
  h.calls.at(-1).req.reject(new RequestError("timeout", "timeout"));
  await tick();
  h.calls
    .at(-1)
    .req.reject(new RequestError("http", "not found", { statusCode: 404 }));
  assert.equal(await p, false);
  assert.equal(h.state.transaction?.status, "expired");
  assert.equal(h.state.uncertain, false);
  assert.match(h.state.message, /原登录会话已失效/);
});

test("切换密码与短信登录时清理敏感输入，并按需补拉图形验证码", async () => {
  const h = makeHarness();
  await h.enterReady();
  h.controller.edit("account", "20240001");
  h.controller.edit("password", "secret-pw");
  h.controller.edit("captcha", "1234");
  await h.controller.switchMethod("sms");
  assert.equal(h.state.method, "sms");
  assert.equal(h.state.password, "");
  assert.equal(h.state.captcha, "");
  assert.equal(h.state.smsCode, "");
  assert.equal(h.state.account, "20240001");

  h.controller.setConsented(true);
  h.controller.edit("phone", "13800000000");
  h.controller.edit("captcha", "abcd");
  const sendP = h.controller.sendSms();
  h.calls.at(-1).req.resolve({
    id: "tx-1",
    status: "waiting",
    expiresAt: "2099-01-01T00:10:00.000Z",
    reason: null,
    challengeVersion: "c1",
    cooldownSeconds: 60,
    resendAvailableAt: new Date(1_700_000_000_000 + 60_000).toISOString(),
  });
  assert.equal(await sendP, true);
  assert.equal(h.state.smsSent, true);
  assert.equal(h.state.smsCooldownSeconds, 60);
  assert.equal(h.state.transaction?.challenge, undefined);

  h.controller.edit("smsCode", "654321");
  const switchBackP = h.controller.switchMethod("password");
  assert.equal(h.state.method, "password");
  assert.equal(h.state.smsCode, "");
  assert.equal(h.state.captcha, "");
  assert.equal(h.state.phone, "13800000000");
  const refreshCall = h.calls.at(-1);
  assert.equal(refreshCall.label, "refresh");
  refreshCall.req.resolve(h.challenge("c2"));
  await switchBackP;
  assert.equal(h.state.transaction?.challenge?.version, "c2");
  h.controller.reset();
});

test("短信发送校验、冷却拦截、图形验证码失败保留事务并刷新图片，以及短信验证码错误重试后登录成功", async () => {
  const h = makeHarness({ h5: true });
  await h.enterReady();
  await h.controller.switchMethod("sms");
  h.controller.setConsented(true);

  // 非法手机号或未发送短信不得提交
  h.controller.edit("phone", "12345");
  h.controller.edit("captcha", "abcd");
  assert.equal(await h.controller.sendSms(), false);
  assert.match(h.state.fieldErrors.phone ?? "", /11 位手机号/);
  assert.equal(h.calls.filter((c) => c.label === "sms-send").length, 0);

  // 未发短信直接提交被阻断
  h.controller.edit("phone", "13800000000");
  h.controller.edit("smsCode", "654321");
  assert.equal(await h.controller.submit(), false);
  assert.equal(h.calls.filter((c) => c.label === "sms-submit").length, 0);

  // 图形验证码错误：保持 waiting 事务并自动刷新新图
  const badCaptchaSend = h.controller.sendSms();
  assert.equal(h.state.captcha, "", "发送短信后立即清空图形验证码输入");
  h.calls.at(-1).req.reject(
    new RequestError("http", "captcha failed", {
      statusCode: 400,
      code: "CAMPUS_CAPTCHA_FAILED",
    }),
  );
  await tick();
  h.calls.at(-1).req.resolve(h.challenge("c2"));
  assert.equal(await badCaptchaSend, false);
  assert.equal(h.state.transaction?.status, "waiting");
  assert.equal(h.state.transaction?.challenge?.version, "c2");
  assert.match(h.state.message, /验证码未通过/);

  // 使用新图成功发送短信
  h.controller.edit("captcha", "9988");
  const okSend = h.controller.sendSms();
  const sendReq = h.calls.at(-1);
  assert.equal(sendReq.label, "sms-send");
  assert.deepEqual(sendReq.body, {
    holderToken: "ht-secret",
    phone: "13800000000",
    captcha: "9988",
    challengeVersion: "c2",
    consentVersion: 1,
  });
  sendReq.req.resolve({
    id: "tx-1",
    status: "waiting",
    expiresAt: "2099-01-01T00:10:00.000Z",
    reason: null,
    challengeVersion: "c2",
    cooldownSeconds: 60,
    resendAvailableAt: new Date(1_700_000_000_000 + 60_000).toISOString(),
  });
  assert.equal(await okSend, true);

  // 冷却期内禁止重复发送
  assert.equal(await h.controller.sendSms(), false);
  assert.match(h.state.message, /60 秒/);

  // 短信码错误（CAMPUS_SMS_CODE_FAILED）：保留 waiting 与已发送状态允许重试
  h.controller.edit("smsCode", "000000");
  const badSmsSubmit = h.controller.submit();
  assert.equal(h.state.smsCode, "", "提交短信后立即清空短信验证码");
  h.calls.at(-1).req.reject(
    new RequestError("http", "bad sms", {
      statusCode: 400,
      code: "CAMPUS_SMS_CODE_FAILED",
    }),
  );
  assert.equal(await badSmsSubmit, false);
  assert.equal(h.state.transaction?.status, "waiting");
  assert.equal(h.state.smsSent, true);
  assert.match(h.state.message, /短信验证码未通过/);

  // 输入正确短信码在 H5 通道登录成功
  h.controller.edit("smsCode", "654321");
  const okSmsSubmit = h.controller.submit();
  const smsSubmitReq = h.calls.at(-1);
  assert.equal(smsSubmitReq.label, "sms-submit");
  assert.equal(smsSubmitReq.channel, "h5");
  assert.deepEqual(smsSubmitReq.body, {
    holderToken: "ht-secret",
    phone: "13800000000",
    smsCode: "654321",
    consentVersion: 1,
  });
  smsSubmitReq.req.resolve({
    id: "tx-1",
    status: "succeeded",
    expiresAt: "2099-01-01T00:10:00.000Z",
    reason: null,
    credential: h.h5Cred("at-sms-h5"),
  });
  assert.equal(await okSmsSubmit, true);
  assert.equal(h.authenticated[0].accessToken, "at-sms-h5");
  h.controller.reset();
});

test("短信发送失败后重置计时，冷却结束可同步状态", async () => {
  const h = makeHarness({ h5: false });
  await h.enterReady();
  await h.controller.switchMethod("sms");
  h.controller.setConsented(true);
  h.controller.edit("phone", "13900000000");
  h.controller.edit("captcha", "1234");
  const pSend = h.controller.sendSms();
  h.calls.at(-1).req.resolve({
    id: "tx-1",
    status: "waiting",
    expiresAt: "2099-01-01T00:10:00.000Z",
    reason: null,
    challengeVersion: "c1",
    cooldownSeconds: 60,
    resendAvailableAt: new Date(1_700_000_000_000 + 60_000).toISOString(),
  });
  await pSend;
  assert.equal(h.state.smsCooldownSeconds, 60);
  h.advanceNow(60_000);
  h.controller.syncSmsCooldown();
  assert.equal(h.state.smsCooldownSeconds, 0);

  // 原生端走 schoolSmsSubmit
  h.controller.edit("smsCode", "123456");
  const pNative = h.controller.submit();
  const reqNative = h.calls.at(-1);
  assert.equal(reqNative.label, "sms-submit");
  assert.equal(reqNative.channel, "native");
  reqNative.req.resolve({
    id: "tx-1",
    status: "succeeded",
    expiresAt: "2099-01-01T00:10:00.000Z",
    reason: null,
    credential: h.nativeCred("at-sms-native"),
  });
  assert.equal(await pNative, true);
  assert.equal(h.authenticated[0].refreshToken, "rt-native-1");
  h.controller.reset();
});
