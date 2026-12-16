import type {
  CampusPolicy,
  CredentialResponse,
  H5CredentialResponse,
  ProfileResponse,
  SchoolLoginChallenge,
  SchoolLoginCredential,
  SchoolLoginH5Credential,
  SchoolLoginSmsSend,
  SchoolLoginSmsSendResponse,
  SchoolLoginSmsSubmit,
  SchoolLoginSubmit,
  SchoolLoginTransaction,
  StudentProfileResponse,
  UpdateStudentProfileRequest,
} from "@hehuoda/api-types";
import { createAuthHttpClient, type PendingRequest } from "./http";

type AuthHttpClient = ReturnType<typeof createAuthHttpClient>;

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const isNonEmptyText = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0;
const isNullableText = (v: unknown): v is string | null =>
  v === null || isNonEmptyText(v);
const isIsoDate = (v: unknown): v is string =>
  typeof v === "string" && Number.isFinite(Date.parse(v));

const USER_STATUSES = ["active", "restricted", "closing", "deleted"] as const;
const TRANSACTION_STATUSES = [
  "waiting",
  "processing",
  "succeeded",
  "failed",
  "cancelled",
  "expired",
] as const;

function isUser(v: unknown): boolean {
  return (
    isObject(v) &&
    isNonEmptyText(v.id) &&
    isNonEmptyText(v.nickname) &&
    USER_STATUSES.includes(v.status as (typeof USER_STATUSES)[number])
  );
}

function isChallengeData(v: unknown): boolean {
  return (
    isObject(v) &&
    isNonEmptyText(v.version) &&
    isIsoDate(v.expiresAt) &&
    isNonEmptyText(v.imageDataUrl) &&
    /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/.test(
      v.imageDataUrl,
    ) &&
    v.imageDataUrl.length <= 1_500_000
  );
}

export function isCampusPolicy(v: unknown): v is CampusPolicy {
  return (
    isObject(v) &&
    Number.isInteger(v.version) &&
    Number(v.version) > 0 &&
    isNonEmptyText(v.content)
  );
}

export function isCredentialResponse(v: unknown): v is CredentialResponse {
  return (
    isObject(v) &&
    v.kind === "active" &&
    isUser(v.user) &&
    isNonEmptyText(v.accessToken) &&
    isNonEmptyText(v.refreshToken) &&
    isIsoDate(v.accessExpiresAt) &&
    isIsoDate(v.sessionExpiresAt)
  );
}

export function isH5CredentialResponse(v: unknown): v is H5CredentialResponse {
  return (
    isObject(v) &&
    v.kind === "active" &&
    isUser(v.user) &&
    isNonEmptyText(v.accessToken) &&
    v.refreshToken === undefined &&
    isIsoDate(v.accessExpiresAt) &&
    isIsoDate(v.sessionExpiresAt)
  );
}

export function isSchoolLoginTransaction(
  v: unknown,
): v is SchoolLoginTransaction {
  return (
    isObject(v) &&
    isNonEmptyText(v.id) &&
    TRANSACTION_STATUSES.includes(
      v.status as (typeof TRANSACTION_STATUSES)[number],
    ) &&
    isIsoDate(v.expiresAt) &&
    isNullableText(v.reason)
  );
}

export function isSchoolLoginChallenge(v: unknown): v is SchoolLoginChallenge {
  return (
    isSchoolLoginTransaction(v) &&
    isNonEmptyText((v as Record<string, unknown>).holderToken) &&
    isChallengeData((v as Record<string, unknown>).challenge)
  );
}

export function isSchoolLoginCredential(
  v: unknown,
): v is SchoolLoginCredential {
  if (!isSchoolLoginTransaction(v)) return false;
  const credential = (v as Record<string, unknown>).credential;
  return credential === undefined || isCredentialResponse(credential);
}

export function isSchoolLoginH5Credential(
  v: unknown,
): v is SchoolLoginH5Credential {
  if (!isSchoolLoginTransaction(v)) return false;
  const credential = (v as Record<string, unknown>).credential;
  return credential === undefined || isH5CredentialResponse(credential);
}

export function isSchoolLoginSmsSendResponse(
  v: unknown,
): v is SchoolLoginSmsSendResponse {
  if (!isSchoolLoginTransaction(v)) return false;
  const r = v as Record<string, unknown>;
  return (
    isNonEmptyText(r.challengeVersion) &&
    typeof r.cooldownSeconds === "number" &&
    Number.isFinite(r.cooldownSeconds) &&
    r.cooldownSeconds >= 0 &&
    isIsoDate(r.resendAvailableAt) &&
    (r.challenge === undefined || isChallengeData(r.challenge))
  );
}

export function isProfileResponse(v: unknown): v is ProfileResponse {
  return (
    isObject(v) &&
    isUser(v.user) &&
    isObject(v.campus) &&
    typeof v.campus.status === "string" &&
    ["unverified", "valid", "expired", "revoked"].includes(v.campus.status) &&
    [v.campus.termId, v.campus.verifiedAt, v.campus.validUntil].every(
      (x) => x === null || typeof x === "string",
    ) &&
    (v.campus.maskedAccountNumber === undefined ||
      (typeof v.campus.maskedAccountNumber === "string" &&
        /^••••\d{2}$/.test(v.campus.maskedAccountNumber))) &&
    isObject(v.availability) &&
    typeof v.availability.teaming === "boolean"
  );
}

export function isStudentProfileResponse(
  v: unknown,
): v is StudentProfileResponse {
  if (!isObject(v) || typeof v.campusProfileUnavailable !== "boolean") {
    return false;
  }
  const campusValid =
    v.campusProfile === null ||
    (isObject(v.campusProfile) &&
      isNonEmptyText(v.campusProfile.name) &&
      isNonEmptyText(v.campusProfile.accountNumber) &&
      (v.campusProfile.enrollmentYear === null ||
        (typeof v.campusProfile.enrollmentYear === "number" &&
          Number.isInteger(v.campusProfile.enrollmentYear))) &&
      isNonEmptyText(v.campusProfile.source) &&
      isIsoDate(v.campusProfile.updatedAt));
  const editableValid =
    isObject(v.editableProfile) &&
    isNullableText(v.editableProfile.collegeId) &&
    isNullableText(v.editableProfile.major) &&
    isNullableText(v.editableProfile.className) &&
    (v.editableProfile.updatedAt === null ||
      isIsoDate(v.editableProfile.updatedAt));
  return campusValid && editableValid;
}

function acceptsNoContent(data: unknown): data is unknown {
  void data;
  return true;
}

const H5_COOKIE_OPTIONS = {
  withCredentials: true,
  header: { "X-Refresh-CSRF": "1" },
} as const;

export interface CreateAuthApiOptions {
  h5?: boolean | (() => boolean);
  refreshTimeoutMs?: number;
}

export interface AuthSessionApi {
  refresh(
    refreshToken?: string,
  ): PendingRequest<CredentialResponse | H5CredentialResponse>;
  logout(accessToken?: string): PendingRequest<unknown>;
  profile(): PendingRequest<ProfileResponse>;
  updateNickname(nickname: string): PendingRequest<ProfileResponse>;
  studentProfile(): PendingRequest<StudentProfileResponse>;
  updateStudentProfile(
    body: UpdateStudentProfileRequest,
  ): PendingRequest<StudentProfileResponse>;
}

export function createAuthApi(
  bare: AuthHttpClient,
  authed: AuthHttpClient,
  options: CreateAuthApiOptions = {},
) {
  const isH5 = () =>
    typeof options.h5 === "function" ? options.h5() : options.h5 === true;
  const schoolPath = (id: string) =>
    `/auth/school/challenges/${encodeURIComponent(id)}`;
  const refreshTimeoutOpt =
    options.refreshTimeoutMs !== undefined
      ? { timeoutMs: options.refreshTimeoutMs }
      : {};

  return {
    schoolPolicy() {
      return bare.get("/campus-verification/policy", isCampusPolicy);
    },
    schoolCreateChallenge() {
      return bare.post("/auth/school/challenges", {}, isSchoolLoginChallenge);
    },
    schoolRefreshChallenge(id: string, holderToken: string) {
      return bare.post(
        `${schoolPath(id)}/captcha`,
        { holderToken },
        isSchoolLoginChallenge,
      );
    },
    schoolSubmit(id: string, body: SchoolLoginSubmit) {
      return bare.post(
        `${schoolPath(id)}/submit`,
        { ...body },
        isSchoolLoginCredential,
      );
    },
    schoolSubmitH5(id: string, body: SchoolLoginSubmit) {
      return bare.post(
        `${schoolPath(id)}/submit/h5`,
        { ...body },
        isSchoolLoginH5Credential,
        H5_COOKIE_OPTIONS,
      );
    },
    schoolSmsSend(id: string, body: SchoolLoginSmsSend) {
      return bare.post(
        `${schoolPath(id)}/sms/send`,
        { ...body },
        isSchoolLoginSmsSendResponse,
      );
    },
    schoolSmsSubmit(id: string, body: SchoolLoginSmsSubmit) {
      return bare.post(
        `${schoolPath(id)}/sms/submit`,
        { ...body },
        isSchoolLoginCredential,
      );
    },
    schoolSmsSubmitH5(id: string, body: SchoolLoginSmsSubmit) {
      return bare.post(
        `${schoolPath(id)}/sms/submit/h5`,
        { ...body },
        isSchoolLoginH5Credential,
        H5_COOKIE_OPTIONS,
      );
    },
    schoolQueryStatus(id: string, holderToken: string) {
      return bare.post(
        `${schoolPath(id)}/status`,
        { holderToken },
        isSchoolLoginTransaction,
      );
    },
    schoolCancel(id: string, holderToken: string) {
      return bare.post(
        `${schoolPath(id)}/cancel`,
        { holderToken },
        isSchoolLoginTransaction,
      );
    },
    refresh(refreshToken?: string) {
      if (isH5()) {
        return bare.post(
          "/auth/refresh",
          {},
          isH5CredentialResponse,
          { ...H5_COOKIE_OPTIONS, ...refreshTimeoutOpt },
        );
      }
      return bare.post(
        "/auth/refresh",
        { refreshToken },
        isCredentialResponse,
        refreshTimeoutOpt,
      );
    },
    logout(accessToken?: string) {
      if (isH5()) {
        return bare.post(
          "/auth/logout",
          {},
          acceptsNoContent,
          H5_COOKIE_OPTIONS,
        );
      }
      if (accessToken) {
        return bare.post("/auth/logout", undefined, acceptsNoContent, {
          header: { Authorization: `Bearer ${accessToken}` },
        });
      }
      return authed.post("/auth/logout", undefined, acceptsNoContent);
    },
    profile() {
      return authed.get("/auth/me", isProfileResponse);
    },
    updateNickname(nickname: string) {
      if (isH5()) {
        return authed.patch("/auth/me", { nickname }, isProfileResponse);
      }
      return authed.post("/auth/me", { nickname }, isProfileResponse);
    },
    studentProfile() {
      return authed.get("/auth/student-profile", isStudentProfileResponse);
    },
    updateStudentProfile(body: UpdateStudentProfileRequest) {
      if (isH5()) {
        return authed.patch(
          "/auth/student-profile",
          { ...body },
          isStudentProfileResponse,
        );
      }
      return authed.post(
        "/auth/student-profile",
        { ...body },
        isStudentProfileResponse,
      );
    },
  };
}
