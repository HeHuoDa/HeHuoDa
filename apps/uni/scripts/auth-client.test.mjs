import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createAuthApi,
  isCredentialResponse,
  isH5CredentialResponse,
  isProfileResponse,
  isSchoolLoginCredential,
  isSchoolLoginH5Credential,
  isSchoolLoginSmsSendResponse,
  isSchoolLoginTransaction,
  isStudentProfileResponse,
} from "../src/api/auth-client.ts";
import { createHttpClient, RequestError } from "../src/api/http.ts";

const credential = {
  kind: "active",
  user: { id: "u1", nickname: "禾伙搭用户", status: "active" },
  accessToken: "at",
  refreshToken: "rt",
  accessExpiresAt: "2026-10-25T12:15:00.000Z",
  sessionExpiresAt: "2026-11-24T12:00:00.000Z",
};
const h5Credential = {
  kind: "active",
  user: { id: "u1", nickname: "禾伙搭用户", status: "active" },
  accessToken: "at-h5",
  accessExpiresAt: "2026-10-25T12:15:00.000Z",
  sessionExpiresAt: "2026-11-24T12:00:00.000Z",
};
const profile = {
  user: { id: "u1", nickname: "禾伙搭用户", status: "active" },
  campus: {
    status: "unverified",
    termId: null,
    verifiedAt: null,
    validUntil: null,
  },
  availability: { teaming: false },
};

function makeApi(options = {}) {
  const calls = [];
  const record = (label) => (req) => {
    const call = { label, options: req };
    calls.push(call);
    return { abort() {} };
  };
  const bare = createHttpClient(record("bare"), () => ({
    baseUrl: "/api/v1",
    timeout: 5000,
  }));
  const authed = createHttpClient(
    record("authed"),
    () => ({
      baseUrl: "/api/v1",
      timeout: 5000,
    }),
    {
      accessToken: () => "at-mem",
      refresh: () => Promise.resolve("at-mem"),
    },
  );
  return { calls, api: createAuthApi(bare, authed, options) };
}

test("资料读取和昵称更新接受后端真实校园资格状态", async () => {
  for (const status of ["valid", "expired", "revoked"]) {
    const { calls, api } = makeApi();
    const value = {
      ...profile,
      campus: {
        status,
        termId: "synthetic-term",
        verifiedAt: "2026-10-25T00:00:00Z",
        validUntil: "2027-01-31T16:00:00Z",
      },
    };
    const requests = [api.profile(), api.updateNickname("新昵称")];
    calls.forEach((call) =>
      call.options.success({ statusCode: 200, data: value }),
    );
    for (const request of requests)
      assert.deepEqual(await request.promise, value);
  }
});

test("原生端学校登录走 JSON Token 契约且不带 Cookie/CSRF，刷新与会话通道正确", async () => {
  const { calls, api } = makeApi();
  const txDone = {
    id: "tx-native",
    status: "succeeded",
    expiresAt: "2026-10-25T12:10:00.000Z",
    reason: null,
    credential,
  };
  const pSubmit = api.schoolSubmit("tx-native", {
    holderToken: "ht-1",
    account: "20240001",
    password: "pw",
    captcha: "1234",
    challengeVersion: "v1",
    consentVersion: 2,
  });
  const pending = [api.refresh("rt-1")];
  assert.deepEqual(
    calls.slice(0, 2).map((c) => [c.label, c.options.method, c.options.url]),
    [
      ["bare", "POST", "/api/v1/auth/school/challenges/tx-native/submit"],
      ["bare", "POST", "/api/v1/auth/refresh"],
    ],
  );
  assert.equal(calls[0].options.withCredentials, undefined);
  assert.equal(calls[0].options.header, undefined);
  assert.deepEqual(calls[1].options.data, { refreshToken: "rt-1" });
  calls[0].options.success({ statusCode: 200, data: txDone });
  calls[1].options.success({ statusCode: 200, data: credential });
  assert.deepEqual(await pSubmit.promise, txDone);
  await Promise.all(pending.map((p) => p.promise));

  const sessionCalls = [
    api.logout(),
    api.profile(),
    api.updateNickname("新名"),
  ];
  assert.deepEqual(
    calls.slice(2).map((c) => [c.label, c.options.method, c.options.url]),
    [
      ["authed", "POST", "/api/v1/auth/logout"],
      ["authed", "GET", "/api/v1/auth/me"],
      ["authed", "POST", "/api/v1/auth/me"],
    ],
  );
  assert.deepEqual(calls[4].options.data, { nickname: "新名" });
  calls[2].options.success({ statusCode: 204, data: "" });
  calls[3].options.success({ statusCode: 200, data: profile });
  calls[4].options.success({ statusCode: 200, data: profile });
  await Promise.all(sessionCalls.map((p) => p.promise));
});

test("动态端别函数按当前运行端切换 refresh / logout / updateNickname 通道", async () => {
  let h5 = false;
  const { calls, api } = makeApi({ h5: () => h5 });
  api.updateNickname("安卓名");
  h5 = true;
  api.updateNickname("网页名");
  assert.deepEqual(
    calls.map((c) => [c.options.method, c.options.url]),
    [
      ["POST", "/api/v1/auth/me"],
      ["PATCH", "/api/v1/auth/me"],
    ],
  );
});

test("H5 模式：刷新、登出与 submit/h5 携带 withCredentials 与 X-Refresh-CSRF 且不注 Bearer；昵称走 PATCH /auth/me", async () => {
  const { calls, api } = makeApi({ h5: true });
  const tx = {
    id: "tx-1",
    status: "waiting",
    expiresAt: "2026-10-25T12:10:00.000Z",
    reason: null,
    holderToken: "ht-1",
    challenge: {
      version: "v1",
      imageDataUrl: "data:image/png;base64,AA==",
      expiresAt: "2026-10-25T12:05:00.000Z",
    },
  };
  const txDone = {
    id: "tx-1",
    status: "succeeded",
    expiresAt: "2026-10-25T12:10:00.000Z",
    reason: null,
    credential: h5Credential,
  };

  const pPolicy = api.schoolPolicy();
  const pCreate = api.schoolCreateChallenge();
  const pRefreshCap = api.schoolRefreshChallenge("tx-1", "ht-1");
  const pSubmit = api.schoolSubmitH5("tx-1", {
    holderToken: "ht-1",
    account: "20240001",
    password: "pw",
    captcha: "1234",
    challengeVersion: "v1",
    consentVersion: 2,
  });
  const pStatus = api.schoolQueryStatus("tx-1", "ht-1");
  const pCancel = api.schoolCancel("tx-1", "ht-1");
  const pRefresh = api.refresh();
  const pLogout = api.logout();
  const pPatch = api.updateNickname("新昵称");

  assert.deepEqual(
    calls.map((c) => [c.label, c.options.method, c.options.url]),
    [
      ["bare", "GET", "/api/v1/campus-verification/policy"],
      ["bare", "POST", "/api/v1/auth/school/challenges"],
      ["bare", "POST", "/api/v1/auth/school/challenges/tx-1/captcha"],
      ["bare", "POST", "/api/v1/auth/school/challenges/tx-1/submit/h5"],
      ["bare", "POST", "/api/v1/auth/school/challenges/tx-1/status"],
      ["bare", "POST", "/api/v1/auth/school/challenges/tx-1/cancel"],
      ["bare", "POST", "/api/v1/auth/refresh"],
      ["bare", "POST", "/api/v1/auth/logout"],
      ["authed", "PATCH", "/api/v1/auth/me"],
    ],
  );

  // 三个 Cookie+CSRF 端点必须设 withCredentials=true 和 X-Refresh-CSRF=1，且不注 Bearer
  for (const idx of [3, 6, 7]) {
    assert.equal(calls[idx].options.withCredentials, true);
    assert.equal(calls[idx].options.header["X-Refresh-CSRF"], "1");
    assert.equal(calls[idx].options.header.Authorization, undefined);
  }
  assert.deepEqual(calls[6].options.data, {});
  assert.deepEqual(calls[7].options.data, {});
  assert.equal(calls[8].options.header.Authorization, "Bearer at-mem");
  assert.deepEqual(calls[8].options.data, { nickname: "新昵称" });

  calls[0].options.success({
    statusCode: 200,
    data: { version: 2, content: "说明" },
  });
  calls[1].options.success({ statusCode: 201, data: tx });
  calls[2].options.success({ statusCode: 200, data: tx });
  calls[3].options.success({ statusCode: 200, data: txDone });
  calls[4].options.success({
    statusCode: 200,
    data: { ...tx, challenge: undefined },
  });
  calls[5].options.success({
    statusCode: 200,
    data: {
      id: "tx-1",
      status: "cancelled",
      expiresAt: "2026-10-25T12:10:00.000Z",
      reason: null,
    },
  });
  calls[6].options.success({ statusCode: 200, data: h5Credential });
  calls[7].options.success({ statusCode: 204, data: "" });
  calls[8].options.success({ statusCode: 200, data: profile });

  await Promise.all([
    pPolicy.promise,
    pCreate.promise,
    pRefreshCap.promise,
    pSubmit.promise,
    pStatus.promise,
    pCancel.promise,
    pRefresh.promise,
    pLogout.promise,
    pPatch.promise,
  ]);
});

test("凭据与资料守卫拒绝畸形响应及 H5 响应含 refreshToken", async () => {
  const { calls, api } = makeApi();
  const bad = [
    { ...credential, kind: "legacy" },
    { ...credential, user: { ...credential.user, status: "unknown" } },
    { ...credential, accessExpiresAt: "不是时间" },
  ];
  for (const [index, data] of bad.entries()) {
    assert.equal(isCredentialResponse(data), false, `credential case ${index}`);
  }
  assert.equal(isCredentialResponse(credential), true);
  assert.equal(isH5CredentialResponse(h5Credential), true);
  assert.equal(
    isH5CredentialResponse({ ...h5Credential, refreshToken: "rt" }),
    false,
  );
  assert.equal(
    isSchoolLoginTransaction({
      id: "tx-1",
      status: "waiting",
      expiresAt: "2026-10-25T12:10:00.000Z",
      reason: null,
    }),
    true,
  );
  assert.equal(
    isSchoolLoginCredential({
      id: "tx-1",
      status: "succeeded",
      expiresAt: "2026-10-25T12:10:00.000Z",
      reason: null,
      credential,
    }),
    true,
  );
  assert.equal(
    isSchoolLoginCredential({
      id: "tx-1",
      status: "succeeded",
      expiresAt: "2026-10-25T12:10:00.000Z",
      reason: null,
      credential: h5Credential,
    }),
    false,
  );
  assert.equal(
    isSchoolLoginH5Credential({
      id: "tx-1",
      status: "succeeded",
      expiresAt: "2026-10-25T12:10:00.000Z",
      reason: null,
      credential: { ...h5Credential, refreshToken: "leak" },
    }),
    false,
  );
  assert.equal(
    isProfileResponse({
      ...profile,
      campus: { ...profile.campus, status: "verified" },
    }),
    false,
  );
  assert.equal(isProfileResponse(profile), true);

  const pending = api.refresh("rt-1");
  calls[0].options.success({ statusCode: 200, data: bad[0] });
  await assert.rejects(
    pending.promise,
    (error) =>
      error instanceof RequestError && error.kind === "invalid-response",
  );
});

test("短信发送、短信提交（含 H5 Cookie/CSRF 通道）与学生资料读写（含端别 PATCH/POST）", async () => {
  const smsSent = {
    id: "tx-sms",
    status: "waiting",
    expiresAt: "2026-10-25T12:10:00.000Z",
    reason: null,
    challengeVersion: "v1",
    cooldownSeconds: 60,
    resendAvailableAt: "2026-10-25T12:01:00.000Z",
  };
  const studentProfile = {
    campusProfile: {
      name: "学生示例",
      accountNumber: "202400001",
      enrollmentYear: 2024,
      source: "sicau_cas",
      updatedAt: "2026-10-25T12:00:00.000Z",
    },
    campusProfileUnavailable: false,
    editableProfile: {
      collegeId: "cs",
      major: "计算机科学与技术",
      className: "计科2401",
      updatedAt: "2026-10-25T12:02:00.000Z",
    },
  };

  assert.equal(isSchoolLoginSmsSendResponse(smsSent), true);
  assert.equal(
    isSchoolLoginSmsSendResponse({ ...smsSent, cooldownSeconds: -1 }),
    false,
  );
  assert.equal(isStudentProfileResponse(studentProfile), true);
  assert.equal(
    isStudentProfileResponse({
      campusProfile: null,
      campusProfileUnavailable: true,
      editableProfile: {
        collegeId: null,
        major: null,
        className: null,
        updatedAt: null,
      },
    }),
    true,
  );
  assert.equal(
    isStudentProfileResponse({
      ...studentProfile,
      campusProfile: {
        ...studentProfile.campusProfile,
        enrollmentYear: "2024",
      },
    }),
    false,
  );

  const nativeMock = makeApi({ h5: false });
  const pSend = nativeMock.api.schoolSmsSend("tx-sms", {
    holderToken: "ht-1",
    phone: "13800000000",
    captcha: "1234",
    challengeVersion: "v1",
    consentVersion: 2,
  });
  const pNativeSubmit = nativeMock.api.schoolSmsSubmit("tx-sms", {
    holderToken: "ht-1",
    phone: "13800000000",
    smsCode: "654321",
    consentVersion: 2,
  });
  const pGetStudent = nativeMock.api.studentProfile();
  const pNativeUpdateStudent = nativeMock.api.updateStudentProfile({
    collegeId: null,
    major: null,
    className: "",
  });
  assert.deepEqual(
    nativeMock.calls.map((c) => [c.label, c.options.method, c.options.url]),
    [
      ["bare", "POST", "/api/v1/auth/school/challenges/tx-sms/sms/send"],
      ["bare", "POST", "/api/v1/auth/school/challenges/tx-sms/sms/submit"],
      ["authed", "GET", "/api/v1/auth/student-profile"],
      ["authed", "POST", "/api/v1/auth/student-profile"],
    ],
  );
  assert.equal(nativeMock.calls[1].options.withCredentials, undefined);
  nativeMock.calls[0].options.success({ statusCode: 200, data: smsSent });
  nativeMock.calls[1].options.success({
    statusCode: 200,
    data: {
      id: "tx-sms",
      status: "succeeded",
      expiresAt: "2026-10-25T12:10:00.000Z",
      reason: null,
      credential,
    },
  });
  nativeMock.calls[2].options.success({
    statusCode: 200,
    data: studentProfile,
  });
  nativeMock.calls[3].options.success({
    statusCode: 200,
    data: studentProfile,
  });
  await Promise.all([
    pSend.promise,
    pNativeSubmit.promise,
    pGetStudent.promise,
    pNativeUpdateStudent.promise,
  ]);

  const h5Mock = makeApi({ h5: true });
  const pH5Submit = h5Mock.api.schoolSmsSubmitH5("tx-sms", {
    holderToken: "ht-1",
    phone: "13800000000",
    smsCode: "654321",
    consentVersion: 2,
  });
  const pH5UpdateStudent = h5Mock.api.updateStudentProfile({
    collegeId: "cs",
  });
  assert.deepEqual(
    h5Mock.calls.map((c) => [c.label, c.options.method, c.options.url]),
    [
      ["bare", "POST", "/api/v1/auth/school/challenges/tx-sms/sms/submit/h5"],
      ["authed", "PATCH", "/api/v1/auth/student-profile"],
    ],
  );
  assert.equal(h5Mock.calls[0].options.withCredentials, true);
  assert.equal(h5Mock.calls[0].options.header["X-Refresh-CSRF"], "1");
  assert.equal(h5Mock.calls[0].options.header.Authorization, undefined);
  h5Mock.calls[0].options.success({
    statusCode: 200,
    data: {
      id: "tx-sms",
      status: "succeeded",
      expiresAt: "2026-10-25T12:10:00.000Z",
      reason: null,
      credential: h5Credential,
    },
  });
  h5Mock.calls[1].options.success({ statusCode: 200, data: studentProfile });
  await Promise.all([pH5Submit.promise, pH5UpdateStudent.promise]);
});
