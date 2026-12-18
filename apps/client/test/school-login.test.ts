import { describe, expect, it, vi } from "vitest";
import { createAuthApi } from "../src/auth/auth-api";
import {
  createAuthHttpClient,
  RequestError,
  type HttpTransport,
  type HttpTransportRequest,
} from "../src/auth/http";
import { resolveReturnTarget } from "../src/auth/return-target";
import {
  createSchoolLoginController,
  initialSchoolLoginState,
  type SchoolLoginApi,
} from "../src/auth/school-login";

const sampleChallenge = (version = "v1") => ({
  id: "tx-1",
  status: "waiting" as const,
  expiresAt: "2099-01-01T00:10:00.000Z",
  reason: null,
  holderToken: "holder-secret",
  challenge: {
    version,
    imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
    expiresAt: "2099-01-01T00:05:00.000Z",
  },
});

const sampleNativeCredential = {
  kind: "active" as const,
  user: { id: "u1", nickname: "禾伙搭用户", status: "active" as const },
  accessToken: "at-1",
  refreshToken: "rt-1",
  accessExpiresAt: "2099-01-01T00:15:00.000Z",
  sessionExpiresAt: "2099-02-01T00:00:00.000Z",
};

const sampleH5Credential = {
  kind: "active" as const,
  user: { id: "u1", nickname: "禾伙搭用户", status: "active" as const },
  accessToken: "at-h5-1",
  accessExpiresAt: "2099-01-01T00:15:00.000Z",
  sessionExpiresAt: "2099-02-01T00:00:00.000Z",
};

function createStubApi(
  overrides: Partial<SchoolLoginApi> = {},
): SchoolLoginApi {
  const pending = <T>(promise: Promise<T>) => ({
    promise,
    cancel: () => {},
  });
  return {
    schoolPolicy: () =>
      pending(Promise.resolve({ version: 2, content: "川农认证说明正文" })),
    schoolCreateChallenge: () => pending(Promise.resolve(sampleChallenge())),
    schoolRefreshChallenge: () =>
      pending(Promise.resolve(sampleChallenge("v2"))),
    schoolSubmit: () =>
      pending(
        Promise.resolve({
          id: "tx-1",
          status: "succeeded",
          expiresAt: "2099-01-01T00:10:00.000Z",
          reason: "verified",
          credential: sampleNativeCredential,
        }),
      ),
    schoolSubmitH5: () =>
      pending(
        Promise.resolve({
          id: "tx-1",
          status: "succeeded",
          expiresAt: "2099-01-01T00:10:00.000Z",
          reason: "verified",
          credential: sampleH5Credential,
        }),
      ),
    schoolSmsSend: () =>
      pending(
        Promise.resolve({
          id: "tx-1",
          status: "waiting",
          expiresAt: "2099-01-01T00:10:00.000Z",
          reason: null,
          challengeVersion: "v1-sms",
          cooldownSeconds: 60,
          resendAvailableAt: "2026-12-16T00:01:00.000Z",
        }),
      ),
    schoolSmsSubmit: () =>
      pending(
        Promise.resolve({
          id: "tx-1",
          status: "succeeded",
          expiresAt: "2099-01-01T00:10:00.000Z",
          reason: "verified",
          credential: sampleNativeCredential,
        }),
      ),
    schoolSmsSubmitH5: () =>
      pending(
        Promise.resolve({
          id: "tx-1",
          status: "succeeded",
          expiresAt: "2099-01-01T00:10:00.000Z",
          reason: "verified",
          credential: sampleH5Credential,
        }),
      ),
    schoolQueryStatus: () =>
      pending(
        Promise.resolve({
          id: "tx-1",
          status: "succeeded",
          expiresAt: "2099-01-01T00:10:00.000Z",
          reason: "verified",
        }),
      ),
    schoolCancel: () =>
      pending(
        Promise.resolve({
          id: "tx-1",
          status: "cancelled",
          expiresAt: "2099-01-01T00:10:00.000Z",
          reason: "cancelled",
        }),
      ),
    ...overrides,
  };
}

describe("川农密码登录与绑定手机号短信登录", () => {
  it("正常密码登录先校验协议同意再提交对应端端点，并清空内存密码", async () => {
    const requests: HttpTransportRequest[] = [];
    const transport: HttpTransport = async (opt) => {
      requests.push(opt);
      if (opt.url.endsWith("/campus-verification/policy")) {
        return {
          statusCode: 200,
          data: { version: 2, content: "说明" },
        };
      }
      if (opt.url.endsWith("/auth/school/challenges")) {
        return { statusCode: 201, data: sampleChallenge() };
      }
      if (opt.url.endsWith("/submit/h5")) {
        return {
          statusCode: 200,
          data: {
            id: "tx-1",
            status: "succeeded",
            expiresAt: "2099-01-01T00:10:00.000Z",
            reason: "verified",
            credential: sampleH5Credential,
          },
        };
      }
      return { statusCode: 404, data: {} };
    };
    const bare = createAuthHttpClient(transport, () => ({
      baseUrl: "/api/v1",
      timeout: 5000,
    }));
    const api = createAuthApi(bare, bare, { h5: true });
    const state = initialSchoolLoginState();
    const onAuthenticated = vi.fn();
    const ctrl = createSchoolLoginController(state, api, {
      h5: true,
      onAuthenticated,
    });

    await ctrl.show();
    ctrl.edit("account", "202401001");
    ctrl.edit("password", "secret-pw");
    ctrl.edit("captcha", "ABCD");

    // 未同意协议不得提交
    expect(await ctrl.submit()).toBe(false);
    expect(state.message).toContain("同意");
    expect(requests.some((r) => r.url.includes("/submit"))).toBe(false);

    ctrl.setConsented(true);
    expect(await ctrl.submit()).toBe(true);
    expect(onAuthenticated).toHaveBeenCalledWith(sampleH5Credential);
    expect(state.password).toBe("");
    expect(state.captcha).toBe("");
    const submitReq = requests.find((r) => r.url.endsWith("/submit/h5"));
    expect(submitReq?.withCredentials).toBe(true);
    expect(submitReq?.headers?.["X-Refresh-CSRF"]).toBe("1");
    expect(submitReq?.body).toMatchObject({
      holderToken: "holder-secret",
      account: "202401001",
      challengeVersion: "v1",
      consentVersion: 2,
    });
  });

  it("重复点击、验证码过期与取消后迟到结果不得建立身份", async () => {
    let resolveSubmit!: (
      v: Awaited<ReturnType<SchoolLoginApi["schoolSubmit"]>["promise"]>,
    ) => void;
    let submitCount = 0;
    let nowMs = Date.parse("2026-12-16T00:00:00.000Z");
    const onAuthenticated = vi.fn();
    const state = initialSchoolLoginState();

    const api = createStubApi({
      schoolSubmit: () => {
        submitCount += 1;
        return {
          promise: new Promise((resolve) => {
            resolveSubmit = resolve;
          }) as ReturnType<SchoolLoginApi["schoolSubmit"]>["promise"],
          cancel: () => {},
        };
      },
    });

    const ctrl = createSchoolLoginController(state, api, {
      h5: false,
      now: () => nowMs,
      onAuthenticated,
    });
    await ctrl.show();
    ctrl.setConsented(true);

    // 验证码过期自动刷新，不发提交
    nowMs = Date.parse("2099-01-01T00:06:00.000Z");
    ctrl.edit("account", "202401001");
    ctrl.edit("password", "pw");
    ctrl.edit("captcha", "ABCD");
    expect(await ctrl.submit()).toBe(false);
    expect(submitCount).toBe(0);
    expect(state.transaction?.challenge?.version).toBe("v2");

    // 正常时间连点只发一次，取消后迟到成功响应必须丢弃
    nowMs = Date.parse("2026-12-16T00:00:00.000Z");
    ctrl.edit("password", "pw");
    ctrl.edit("captcha", "EFGH");
    const p1 = ctrl.submit();
    const p2 = ctrl.submit();
    expect(submitCount).toBe(1);

    await ctrl.cancel();
    resolveSubmit({
      id: "tx-1",
      status: "succeeded",
      expiresAt: "2099-01-01T00:10:00.000Z",
      reason: "verified",
      credential: sampleNativeCredential,
    });
    await Promise.all([p1, p2]);
    expect(onAuthenticated).not.toHaveBeenCalled();
  });

  it("状态查询返回 succeeded 但无 credential 时不得建立登录态", async () => {
    const onAuthenticated = vi.fn();
    const state = initialSchoolLoginState();
    const api = createStubApi({
      schoolSubmit: () => ({
        promise: Promise.reject(
          new RequestError("timeout", "连接超时"),
        ) as ReturnType<SchoolLoginApi["schoolSubmit"]>["promise"],
        cancel: () => {},
      }),
    });
    const ctrl = createSchoolLoginController(state, api, {
      h5: false,
      pollMaxAttempts: 1,
      pollIntervalMs: 0,
      delay: async () => {},
      onAuthenticated,
    });
    await ctrl.show();
    ctrl.setConsented(true);
    ctrl.edit("account", "202401001");
    ctrl.edit("password", "pw");
    ctrl.edit("captcha", "ABCD");

    expect(await ctrl.submit()).toBe(false);
    expect(onAuthenticated).not.toHaveBeenCalled();
    expect(state.transaction?.status).toBe("failed");
    expect(state.message).toContain("未送达");
  });

  it("短信登录冷却、连点、方式切换清理、结果未知禁止自动重发与错误验证码重试", async () => {
    const nowMs = Date.parse("2026-12-16T00:00:00.000Z");
    let sendCalls = 0;
    const onAuthenticated = vi.fn();
    const state = initialSchoolLoginState();

    const api = createStubApi({
      schoolSmsSend: vi.fn(() => {
        sendCalls += 1;
        if (sendCalls === 2) {
          return {
            promise: Promise.reject(new RequestError("timeout", "短信超时")),
            cancel: () => {},
          };
        }
        return {
          promise: Promise.resolve({
            id: "tx-1",
            status: "waiting" as const,
            expiresAt: "2099-01-01T00:10:00.000Z",
            reason: null,
            challengeVersion: "v1-sms",
            cooldownSeconds: 60,
            resendAvailableAt: new Date(nowMs + 60_000).toISOString(),
          }),
          cancel: () => {},
        };
      }),
      schoolSmsSubmit: vi
        .fn()
        .mockImplementationOnce(() => ({
          promise: Promise.reject(
            new RequestError("http", "短信验证码错误", {
              statusCode: 400,
              code: "CAMPUS_SMS_CODE_FAILED",
            }),
          ),
          cancel: () => {},
        }))
        .mockImplementationOnce(() => ({
          promise: Promise.resolve({
            id: "tx-1",
            status: "succeeded" as const,
            expiresAt: "2099-01-01T00:10:00.000Z",
            reason: "verified",
            credential: sampleNativeCredential,
          }),
          cancel: () => {},
        })),
    });

    const ctrl = createSchoolLoginController(state, api, {
      h5: false,
      now: () => nowMs,
      onAuthenticated,
    });
    await ctrl.show();
    ctrl.setConsented(true);
    await ctrl.switchMethod("sms");
    ctrl.edit("phone", "13800138000");
    ctrl.edit("captcha", "ABCD");

    // 1. 发送成功并进入 60s 冷却，冷却期内重复点击不发第二次
    expect(await ctrl.sendSms()).toBe(true);
    expect(state.smsCooldownSeconds).toBe(60);
    expect(await ctrl.sendSms()).toBe(false);
    expect(sendCalls).toBe(1);

    // 2. 切换方式清掉敏感输入，切回短信仍保留冷却
    ctrl.edit("smsCode", "123456");
    await ctrl.switchMethod("password");
    expect(state.smsCode).toBe("");
    await ctrl.switchMethod("sms");

    // 3. 错误短信验证码提示重试且保留等待态，第二次输入正确登录成功
    ctrl.edit("smsCode", "000000");
    expect(await ctrl.submit()).toBe(false);
    expect(state.transaction?.status).toBe("waiting");
    ctrl.edit("smsCode", "654321");
    expect(await ctrl.submit()).toBe(true);
    expect(onAuthenticated).toHaveBeenCalledTimes(1);

    // 4. 新事务发送短信结果未知：禁止自动或手动重复发送
    await ctrl.restart();
    ctrl.setConsented(true);
    await ctrl.switchMethod("sms");
    ctrl.edit("phone", "13800138000");
    ctrl.edit("captcha", "EFGH");
    expect(await ctrl.sendSms()).toBe(false);
    expect(state.smsSendUncertain).toBe(true);
    expect(await ctrl.sendSms()).toBe(false);
    expect(sendCalls).toBe(2);
  });

  it("returnTo 仅放行站内安全页面，拒绝外链与认证死循环", () => {
    expect(resolveReturnTarget("/profile")).toBe("/profile");
    expect(resolveReturnTarget("/home")).toBe("/home");
    expect(resolveReturnTarget("/")).toBe("/");
    expect(resolveReturnTarget("https://evil.example")).toBeNull();
    expect(resolveReturnTarget("//evil.example")).toBeNull();
    expect(resolveReturnTarget("/login")).toBeNull();
    expect(resolveReturnTarget("/campus")).toBeNull();
  });
});
