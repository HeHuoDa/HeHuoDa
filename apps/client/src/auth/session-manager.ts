import type {
  Availability,
  CampusStatus,
  CredentialResponse,
  H5CredentialResponse,
  ProfileResponse,
  UserAccount,
} from "@hehuoda/api-types";
import type { AuthSessionApi } from "./auth-api";
import { createH5TabSync, type H5TabSyncEnv } from "./h5-tab-sync";
import { RequestError, type PendingRequest } from "./http";
import type { AsyncAuthStorage, AuthStorageErrorCode } from "./storage-types";

export type SessionPrimaryState =
  | "restoring"
  | "waiting"
  | "authenticated"
  | "guest";

export type SessionWaitingReason =
  | "offline"
  | "storage"
  | "rate_limit"
  | "service";

export type SessionGuestReason =
  | "initial"
  | "logged_out"
  | "expired"
  | "relogin_required"
  | "restricted"
  | "unknown_refresh"
  | "pending_rotation";

export interface SessionDiagnosticEvent {
  stage:
    | "startup"
    | "storage_read"
    | "refresh_start"
    | "refresh_result"
    | "storage_commit"
    | "profile_load"
    | "logout"
    | "view_state";
  durationMs: number;
  outcome: string;
  generation: number;
  requestId?: string | null;
}

export interface SessionState {
  primaryState: SessionPrimaryState;
  waitingReason: SessionWaitingReason | null;
  guestReason: SessionGuestReason | null;
  user: UserAccount | null;
  campus: CampusStatus | null;
  availability: Availability | null;
  sessionExpiresAt: string | null;
  generation: number;
  errorMessage: string | null;
  profileError: string | null;
  storageDegraded: boolean;
  storageErrorCode: AuthStorageErrorCode | null;
  storageDiagnostic: string | null;
  retryUntil: number | null;
  retryAfterSeconds: number | null;
  logoutPending: boolean;
  logoutNotice: string | null;
  logoutRemoteUnconfirmed: boolean;
  logoutCleanupUnconfirmed: boolean;
}

export function initialSessionState(): SessionState {
  return {
    primaryState: "guest",
    waitingReason: null,
    guestReason: "initial",
    user: null,
    campus: null,
    availability: null,
    sessionExpiresAt: null,
    generation: 0,
    errorMessage: null,
    profileError: null,
    storageDegraded: false,
    storageErrorCode: null,
    storageDiagnostic: null,
    retryUntil: null,
    retryAfterSeconds: null,
    logoutPending: false,
    logoutNotice: null,
    logoutRemoteUnconfirmed: false,
    logoutCleanupUnconfirmed: false,
  };
}

export interface LogoutResult {
  remoteRevoked: boolean;
  localCleared: boolean;
  message: string;
}

export interface SessionManagerOptions {
  h5?: boolean;
  tabSyncEnv?: H5TabSyncEnv;
  isOffline?: () => boolean;
  onDiagnostic?: (event: SessionDiagnosticEvent) => void;
}

export const NICKNAME_MAX = 20;
export const RELOGIN_MESSAGE = "登录状态已失效，请重新使用学校账号登录。";
export const STORAGE_RETRY_MESSAGE = "本地安全存储暂时不可用，请稍后重试。";

export function nicknameProblem(raw: string): string | null {
  const nickname = raw.trim();
  if (!nickname) return "请填写昵称。";
  if (Array.from(nickname).length > NICKNAME_MAX) {
    return `昵称最多 ${NICKNAME_MAX} 个字。`;
  }
  return null;
}

function detailNumber(error: RequestError, key: string): number | null {
  const value = error.details?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function authFailureMessage(
  error: unknown,
  fallback = "操作未完成，请稍后重试。",
): string {
  if (!(error instanceof RequestError)) {
    return error instanceof Error && error.message ? error.message : fallback;
  }
  if (error.kind === "cancelled") return "操作已取消。";
  if (error.kind === "timeout") return "网络超时，结果未确认，请稍后重试。";
  if (error.kind === "network") return "暂时无法连接服务，请稍后重试。";
  if (error.kind === "invalid-response") return "服务响应异常，请稍后重试。";
  switch (error.code) {
    case "CONSENT_VERSION_MISMATCH":
      return "平台协议已更新，请重新确认后登录。";
    case "ACCOUNT_RESTRICTED":
      return "账号当前受限，无法继续操作。";
    case "FORBIDDEN":
      return "当前访问来源未获授权，请检查访问地址后重试。";
    case "NICKNAME_INVALID":
      return `昵称须为 1–${NICKNAME_MAX} 个字。`;
    case "REFRESH_TOKEN_REPLAY":
    case "INVALID_REFRESH_TOKEN":
      return RELOGIN_MESSAGE;
    case "KEYSTORE_UNAVAILABLE":
    case "STORAGE_IO_FAILED":
    case "BRIDGE_MISMATCH":
      return STORAGE_RETRY_MESSAGE;
    case "SESSION_REFRESHED_RESUBMIT":
      return "登录状态已续期，请重新提交当前操作。";
    case "TOO_MANY_REQUESTS": {
      const seconds = detailNumber(error, "retryAfterSeconds");
      return seconds === null
        ? "请求过于频繁，请稍后重试。"
        : `请求过于频繁，请 ${seconds} 秒后再试。`;
    }
  }
  if (error.statusCode === 401) return RELOGIN_MESSAGE;
  if (error.statusCode === 429) return "请求过于频繁，请稍后重试。";
  if (error.statusCode === 403) return "当前请求未获授权，请稍后重试。";
  if (error.statusCode !== null && error.statusCode >= 500) {
    return "服务暂时不可用，请稍后重试。";
  }
  return fallback;
}

function createRoundId(): string {
  const randomUuid = globalThis.crypto?.randomUUID?.bind(globalThis.crypto);
  if (typeof randomUuid === "function") return randomUuid();
  return `round-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createSessionManager(
  state: SessionState,
  api: AuthSessionApi,
  storage: AsyncAuthStorage,
  now: () => number = Date.now,
  options: SessionManagerOptions = {},
) {
  const isH5 = options.h5 === true;
  let accessToken: string | null = null;
  let inflightRefresh: Promise<string> | null = null;
  let inflightRestore: Promise<void> | null = null;
  let inflightProfile: PendingRequest<ProfileResponse> | null = null;

  function emitDiagnostic(
    stage: SessionDiagnosticEvent["stage"],
    startedAt: number,
    outcome: string,
    generation: number,
    requestId?: string | null,
  ) {
    options.onDiagnostic?.({
      stage,
      durationMs: Math.max(0, now() - startedAt),
      outcome,
      generation,
      requestId,
    });
  }

  function clearlyOffline(): boolean {
    try {
      return options.isOffline?.() === true;
    } catch {
      return false;
    }
  }

  function advance(): number {
    state.generation += 1;
    inflightRefresh = null;
    inflightProfile?.cancel();
    inflightProfile = null;
    void storage.invalidateGeneration(state.generation);
    return state.generation;
  }

  function clearMemoryIdentity() {
    accessToken = null;
    state.user = null;
    state.campus = null;
    state.availability = null;
    state.sessionExpiresAt = null;
  }

  function enterGuest(
    reason: SessionGuestReason,
    message: string | null,
  ): number {
    const nextGen = advance();
    clearMemoryIdentity();
    state.primaryState = "guest";
    state.waitingReason = null;
    state.guestReason = reason;
    state.retryUntil = null;
    state.retryAfterSeconds = null;
    state.errorMessage = message;
    state.profileError = null;
    emitDiagnostic("view_state", now(), `guest:${reason}`, nextGen);
    return nextGen;
  }

  function enterWaiting(
    reason: SessionWaitingReason,
    message: string,
    extra: {
      retryUntil?: number | null;
      retryAfterSeconds?: number | null;
      storageErrorCode?: AuthStorageErrorCode | null;
      storageDiagnostic?: string | null;
    } = {},
  ): number {
    const nextGen = advance();
    clearMemoryIdentity();
    state.primaryState = "waiting";
    state.waitingReason = reason;
    state.guestReason = null;
    state.retryUntil = extra.retryUntil ?? null;
    state.retryAfterSeconds = extra.retryAfterSeconds ?? null;
    state.errorMessage = message;
    state.profileError = null;
    if (reason === "storage") {
      state.storageDegraded = true;
      state.storageErrorCode = extra.storageErrorCode ?? "STORAGE_IO_FAILED";
      state.storageDiagnostic = extra.storageDiagnostic ?? null;
    }
    emitDiagnostic("view_state", now(), `waiting:${reason}`, nextGen);
    return nextGen;
  }

  function applyCredentialsInMemory(
    credentials: CredentialResponse | H5CredentialResponse,
  ) {
    accessToken = credentials.accessToken;
    state.user = credentials.user;
    state.sessionExpiresAt = credentials.sessionExpiresAt;
    state.primaryState = "authenticated";
    state.waitingReason = null;
    state.guestReason = null;
    state.retryUntil = null;
    state.retryAfterSeconds = null;
    state.errorMessage = null;
    emitDiagnostic("view_state", now(), "authenticated", state.generation);
  }

  function applyProfile(profile: ProfileResponse) {
    state.user = profile.user;
    state.campus = profile.campus;
    state.availability = profile.availability;
  }

  function currentAccessToken(): string | null {
    return state.primaryState === "authenticated" ? accessToken : null;
  }

  async function loadProfile(at: number): Promise<"ok" | "stale" | "failed"> {
    if (at !== state.generation) return "stale";
    const startedAt = now();
    const pending = api.profile();
    inflightProfile = pending;
    try {
      const profile = await pending.promise;
      if (at !== state.generation) return "stale";
      applyProfile(profile);
      state.profileError = null;
      emitDiagnostic("profile_load", startedAt, "ok", at);
      return "ok";
    } catch (error) {
      if (at !== state.generation) return "stale";
      emitDiagnostic(
        "profile_load",
        startedAt,
        error instanceof RequestError ? error.kind : "error",
        at,
        error instanceof RequestError ? error.requestId : null,
      );
      if (error instanceof RequestError && error.kind === "http") {
        if (error.statusCode === 403 && error.code === "ACCOUNT_RESTRICTED") {
          const nextGen = enterGuest(
            "restricted",
            "账号当前受限，无法继续操作。",
          );
          void clearConfirmedSession(nextGen);
          return "failed";
        }
        if (error.statusCode === 401) {
          const nextGen = enterGuest("relogin_required", RELOGIN_MESSAGE);
          void clearConfirmedSession(nextGen);
          return "failed";
        }
      }
      // 资料超时、网络错误或 5xx 绝不清掉已认证会话
      state.profileError = authFailureMessage(error, "账号资料读取失败。");
      return "failed";
    } finally {
      if (inflightProfile === pending) inflightProfile = null;
    }
  }

  async function clearConfirmedSession(targetGen: number): Promise<void> {
    if (!isH5 && storage.persistent && targetGen === state.generation) {
      const beginRes = await storage.beginLogout(targetGen);
      if (beginRes.stale || targetGen !== state.generation) return;
      await storage.completeLogout(targetGen);
    }
  }

  const tabSync = isH5
    ? createH5TabSync(
        {
          currentAccessToken,
          onRemoteRefresh(credential) {
            if (
              state.primaryState === "authenticated" ||
              state.primaryState === "restoring"
            ) {
              applyCredentialsInMemory(credential);
            }
          },
          onRemoteLogin(credential) {
            const at = advance();
            clearMemoryIdentity();
            state.logoutNotice = null;
            state.logoutRemoteUnconfirmed = false;
            state.logoutCleanupUnconfirmed = false;
            applyCredentialsInMemory(credential);
            void loadProfile(at);
          },
          onRemoteLogout() {
            enterGuest("logged_out", "已在其他标签页退出登录。");
          },
          onRemoteInvalidated(outcome, errorCode) {
            if (
              state.primaryState === "authenticated" ||
              state.primaryState === "restoring"
            ) {
              enterGuest(
                outcome === "restricted" || errorCode === "ACCOUNT_RESTRICTED"
                  ? "restricted"
                  : "relogin_required",
                outcome === "restricted" || errorCode === "ACCOUNT_RESTRICTED"
                  ? "账号当前受限，无法继续操作。"
                  : RELOGIN_MESSAGE,
              );
            }
          },
        },
        options.tabSyncEnv,
      )
    : null;

  async function runH5Refresh(
    at: number,
    failedToken: string | null = accessToken,
  ): Promise<string> {
    if (!tabSync) {
      enterGuest("relogin_required", RELOGIN_MESSAGE);
      throw new RequestError("http", RELOGIN_MESSAGE, {
        statusCode: 401,
        code: "INVALID_REFRESH_TOKEN",
      });
    }
    const result = await tabSync.coordinateRefresh(
      () => api.refresh().promise as Promise<H5CredentialResponse>,
      { reason: "retry", failedAccessToken: failedToken },
    );
    if (at !== state.generation) {
      throw new RequestError("cancelled", "登录状态已变化，已丢弃过期结果。");
    }
    if (result.kind === "refreshed" || result.kind === "adopted") {
      if (result.credential) applyCredentialsInMemory(result.credential);
      const nextToken = currentAccessToken();
      if (!nextToken) {
        throw new RequestError("http", RELOGIN_MESSAGE, {
          statusCode: 401,
          code: "INVALID_REFRESH_TOKEN",
        });
      }
      return nextToken;
    }
    if (result.kind === "unsupported") {
      enterGuest(
        "relogin_required",
        "当前浏览器环境不支持多标签安全续期，请重新使用学校账号登录。",
      );
      throw new RequestError("http", RELOGIN_MESSAGE, {
        statusCode: 401,
        code: "INVALID_REFRESH_TOKEN",
      });
    }
    if (result.kind === "logged-out") {
      enterGuest("logged_out", null);
      throw new RequestError("cancelled", "已退出登录。");
    }
    if (result.kind === "restricted") {
      enterGuest("restricted", "账号当前受限，无法继续操作。");
      throw (
        (result.error as RequestError | undefined) ??
        new RequestError("http", "账号当前受限，无法继续操作。", {
          statusCode: 403,
          code: "ACCOUNT_RESTRICTED",
        })
      );
    }
    if (result.kind === "rate-limited") {
      const retryUntil = result.retryUntil ?? now() + 30_000;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((retryUntil - now()) / 1000),
      );
      enterWaiting(
        "rate_limit",
        `请求过于频繁，请 ${retryAfterSeconds} 秒后再试。`,
        { retryUntil, retryAfterSeconds },
      );
      throw (
        (result.error as RequestError | undefined) ??
        new RequestError("http", "请求过于频繁，请稍后重试。", {
          statusCode: 429,
          code: "TOO_MANY_REQUESTS",
          details: { retryAfterSeconds },
        })
      );
    }
    if (result.kind === "service-unavailable") {
      enterWaiting("service", "登录服务暂时不可用，请稍后重试。");
      throw (
        (result.error as RequestError | undefined) ??
        new RequestError("http", "登录服务暂时不可用，请稍后重试。", {
          statusCode: 503,
          code: "WECHAT_LOGIN_UNAVAILABLE",
        })
      );
    }
    if (result.kind === "unknown") {
      enterGuest(
        "unknown_refresh",
        "登录刷新结果未确认，请重新使用学校账号登录。",
      );
      throw (
        (result.error as RequestError | undefined) ??
        new RequestError("http", RELOGIN_MESSAGE, {
          statusCode: 401,
          code: "INVALID_REFRESH_TOKEN",
        })
      );
    }
    const msg = authFailureMessage(result.error, RELOGIN_MESSAGE);
    enterGuest("relogin_required", msg);
    throw (
      (result.error as RequestError | undefined) ??
      new RequestError("http", msg, {
        statusCode: 401,
        code: "INVALID_REFRESH_TOKEN",
      })
    );
  }

  async function runNativeRefresh(
    at: number,
    prefetchedToken?: string,
  ): Promise<string> {
    let refreshToken = prefetchedToken ?? "";
    if (!prefetchedToken) {
      const readStartedAt = now();
      const readRes = await storage.read(at);
      emitDiagnostic("storage_read", readStartedAt, readRes.status, at);
      if (at !== state.generation || readRes.status === "stale") {
        throw new RequestError("cancelled", "登录状态已变化，已取消刷新。");
      }
      if (readRes.status === "unavailable") {
        // A: 存储暂障保留密文，不发刷新，进入 waiting(storage)
        enterWaiting("storage", STORAGE_RETRY_MESSAGE, {
          storageErrorCode: readRes.errorCode,
          storageDiagnostic: readRes.diagnostic,
        });
        throw new RequestError("config", STORAGE_RETRY_MESSAGE, {
          code: readRes.errorCode,
        });
      }
      if (readRes.status === "invalidated") {
        const isInterrupted =
          readRes.errorCode === "PENDING_ROTATION_INTERRUPTED";
        state.storageDegraded = readRes.errorCode === "DECRYPT_FAILED";
        state.storageErrorCode =
          readRes.errorCode === "DECRYPT_FAILED" ? "DECRYPT_FAILED" : null;
        state.storageDiagnostic = readRes.diagnostic;
        enterGuest(
          isInterrupted ? "pending_rotation" : "relogin_required",
          isInterrupted
            ? "上次刷新过程中应用意外中断，为防止凭据重放，请重新登录。"
            : RELOGIN_MESSAGE,
        );
        throw new RequestError("http", RELOGIN_MESSAGE, {
          statusCode: 401,
          code: "INVALID_REFRESH_TOKEN",
        });
      }
      if (readRes.status === "empty") {
        enterGuest(
          readRes.hadPendingLogout ? "logged_out" : "initial",
          readRes.hadPendingLogout ? null : RELOGIN_MESSAGE,
        );
        throw new RequestError("http", RELOGIN_MESSAGE, {
          statusCode: 401,
          code: "INVALID_REFRESH_TOKEN",
        });
      }
      refreshToken = readRes.token;
    }

    if (clearlyOffline()) {
      // A: 发起前明确离线，保留密文，进入 waiting(offline)
      enterWaiting("offline", "当前处于离线状态，恢复联网后将重试恢复登录。");
      throw new RequestError("network", "暂时无法连接服务，请稍后重试。");
    }

    const roundId = createRoundId();
    const beginRes = await storage.beginRefresh(roundId, at);
    if (at !== state.generation || beginRes.stale) {
      throw new RequestError("cancelled", "登录状态已变化，已取消刷新。");
    }
    if (!beginRes.ok) {
      // 未确认落盘绝不提交刷新请求
      enterWaiting("storage", STORAGE_RETRY_MESSAGE, {
        storageErrorCode: beginRes.errorCode ?? "STORAGE_IO_FAILED",
        storageDiagnostic: beginRes.diagnostic,
      });
      throw new RequestError("config", STORAGE_RETRY_MESSAGE, {
        code: beginRes.errorCode ?? "STORAGE_IO_FAILED",
      });
    }

    const refreshStartedAt = now();
    emitDiagnostic("refresh_start", refreshStartedAt, "native", at);
    let credentials: CredentialResponse;
    try {
      credentials = (await api.refresh(refreshToken).promise) as CredentialResponse;
    } catch (error) {
      if (at !== state.generation) {
        throw new RequestError("cancelled", "登录状态已变化，已丢弃过期结果。");
      }
      const reqId = error instanceof RequestError ? error.requestId : null;
      const errCode = error instanceof RequestError ? error.code : null;
      emitDiagnostic(
        "refresh_result",
        refreshStartedAt,
        errCode ?? (error instanceof RequestError ? error.kind : "error"),
        at,
        reqId,
      );

      // B. 本方刷新接口明确未消费：429 + TOO_MANY_REQUESTS 或 轮换前 503 + WECHAT_LOGIN_UNAVAILABLE
      if (error instanceof RequestError && error.kind === "http") {
        if (error.statusCode === 429 && error.code === "TOO_MANY_REQUESTS") {
          const abortRes = await storage.abortRefresh(roundId, false, at);
          if (at !== state.generation || abortRes.stale) {
            throw new RequestError("cancelled", "登录状态已变化。");
          }
          if (!abortRes.ok) {
            enterWaiting("storage", STORAGE_RETRY_MESSAGE, {
              storageErrorCode: abortRes.errorCode ?? "STORAGE_IO_FAILED",
              storageDiagnostic: abortRes.diagnostic,
            });
            throw new RequestError("config", STORAGE_RETRY_MESSAGE, {
              code: abortRes.errorCode ?? "STORAGE_IO_FAILED",
            });
          }
          const seconds = detailNumber(error, "retryAfterSeconds") ?? 30;
          enterWaiting(
            "rate_limit",
            `请求过于频繁，请 ${seconds} 秒后再试。`,
            {
              retryUntil: now() + seconds * 1000,
              retryAfterSeconds: seconds,
            },
          );
          throw error;
        }
        if (
          error.statusCode === 503 &&
          error.code === "WECHAT_LOGIN_UNAVAILABLE"
        ) {
          const abortRes = await storage.abortRefresh(roundId, false, at);
          if (at !== state.generation || abortRes.stale) {
            throw new RequestError("cancelled", "登录状态已变化。");
          }
          if (!abortRes.ok) {
            enterWaiting("storage", STORAGE_RETRY_MESSAGE, {
              storageErrorCode: abortRes.errorCode ?? "STORAGE_IO_FAILED",
              storageDiagnostic: abortRes.diagnostic,
            });
            throw new RequestError("config", STORAGE_RETRY_MESSAGE, {
              code: abortRes.errorCode ?? "STORAGE_IO_FAILED",
            });
          }
          enterWaiting("service", "登录服务暂时不可用，请稍后重试。");
          throw error;
        }
        // D. 明确失效
        if (
          error.code === "INVALID_REFRESH_TOKEN" ||
          error.code === "REFRESH_TOKEN_REPLAY" ||
          error.code === "ACCOUNT_RESTRICTED"
        ) {
          await storage.abortRefresh(roundId, true, at);
          if (at !== state.generation) {
            throw new RequestError("cancelled", "登录状态已变化。");
          }
          enterGuest(
            error.code === "ACCOUNT_RESTRICTED"
              ? "restricted"
              : "relogin_required",
            authFailureMessage(error),
          );
          throw error;
        }
      }

      // C. 结果未知：发送后超时、网络中断、通用 403、未知 5xx、响应损坏等
      await storage.abortRefresh(roundId, true, at);
      if (at !== state.generation) {
        throw new RequestError("cancelled", "登录状态已变化。");
      }
      const isForbidden =
        error instanceof RequestError &&
        error.kind === "http" &&
        error.statusCode === 403;
      enterGuest(
        "unknown_refresh",
        isForbidden
          ? "当前访问通道或来源未获授权，请检查配置后重新登录。"
          : "登录刷新结果未确认，为防止凭据重放，请重新使用学校账号登录。",
      );
      throw error;
    }

    if (at !== state.generation) {
      throw new RequestError("cancelled", "登录状态已变化，已丢弃过期结果。");
    }
    emitDiagnostic("refresh_result", refreshStartedAt, "ok", at);

    const commitStartedAt = now();
    const commitRes = await storage.commitRefresh(
      credentials.refreshToken,
      roundId,
      at,
    );
    emitDiagnostic("storage_commit", commitStartedAt, commitRes.status, at);
    if (at !== state.generation || commitRes.stale) {
      throw new RequestError("cancelled", "登录状态已变化，已丢弃过期结果。");
    }

    // E. 无论写回成功与否，服务端已返回新身份：保留当次已确认的内存身份
    applyCredentialsInMemory(credentials);
    if (!commitRes.ok) {
      state.storageDegraded = true;
      state.storageErrorCode = commitRes.errorCode ?? "STORAGE_IO_FAILED";
      state.storageDiagnostic = commitRes.diagnostic;
    } else {
      state.storageDegraded = false;
      state.storageErrorCode = null;
      state.storageDiagnostic = null;
    }
    return credentials.accessToken;
  }

  /**
   * 同步建立单飞刷新占位（位于第一次异步读取之前），按代次合并并发 401 与恢复请求。
   */
  function refresh(
    failedAccessToken?: string | null,
    prefetchedToken?: string,
  ): Promise<string> {
    const activeToken = currentAccessToken();
    if (
      failedAccessToken &&
      activeToken !== null &&
      activeToken !== failedAccessToken
    ) {
      return Promise.resolve(activeToken);
    }
    if (inflightRefresh) return inflightRefresh;
    const at = state.generation;
    const snapshotToken = failedAccessToken ?? accessToken;
    const task = (async () => {
      // 推迟到微任务执行，确保 inflightRefresh 在第一次 await 之前就对所有同步/并发调用可见
      await Promise.resolve();
      if (at !== state.generation) {
        throw new RequestError("cancelled", "登录状态已变化，已取消刷新。");
      }
      return isH5
        ? runH5Refresh(at, snapshotToken)
        : runNativeRefresh(at, prefetchedToken);
    })();
    const tracked = task.finally(() => {
      if (inflightRefresh === tracked) {
        inflightRefresh = null;
      }
    });
    inflightRefresh = tracked;
    return tracked;
  }

  async function applySchoolLogin(
    credentials: CredentialResponse | H5CredentialResponse,
  ): Promise<void> {
    const at = advance();
    clearMemoryIdentity();
    state.primaryState = "restoring";
    state.waitingReason = null;
    state.guestReason = null;
    state.errorMessage = null;
    state.profileError = null;
    state.logoutNotice = null;
    state.logoutRemoteUnconfirmed = false;
    state.logoutCleanupUnconfirmed = false;

    if (!isH5 && "refreshToken" in credentials && credentials.refreshToken) {
      const writeRes = await storage.write(credentials.refreshToken, at);
      if (at !== state.generation || writeRes.stale) {
        throw new RequestError("cancelled", "登录状态已变化，已丢弃过期结果。");
      }
      if (!writeRes.ok) {
        state.storageDegraded = true;
        state.storageErrorCode = writeRes.errorCode ?? "STORAGE_IO_FAILED";
        state.storageDiagnostic = writeRes.diagnostic;
      } else {
        state.storageDegraded = false;
        state.storageErrorCode = null;
        state.storageDiagnostic = null;
      }
    }

    applyCredentialsInMemory(credentials);
    if (isH5 && tabSync && !("refreshToken" in credentials)) {
      tabSync.notifyLogin(credentials);
    }

    const outcome = await loadProfile(at);
    if (outcome === "stale") {
      throw new RequestError("cancelled", "登录状态已变化，已丢弃过期结果。");
    }
  }

  async function performRestore(): Promise<void> {
    if (state.primaryState === "authenticated") return;
    const startedAt = now();
    const at = advance();
    clearMemoryIdentity();
    state.primaryState = "restoring";
    state.waitingReason = null;
    state.guestReason = null;
    state.errorMessage = null;
    state.profileError = null;

    if (isH5) {
      if (!tabSync || !tabSync.isSupported()) {
        enterGuest("initial", null);
        emitDiagnostic("startup", startedAt, "h5-unsupported", at);
        return;
      }
      try {
        const result = await tabSync.coordinateRefresh(
          () => api.refresh().promise as Promise<H5CredentialResponse>,
          { reason: "restore" },
        );
        if (at !== state.generation) return;
        if (result.kind === "refreshed" || result.kind === "adopted") {
          if (result.credential) applyCredentialsInMemory(result.credential);
          if (currentAccessToken() !== null) {
            await loadProfile(at);
          } else {
            enterGuest("initial", null);
          }
          emitDiagnostic("startup", startedAt, "h5-authenticated", at);
          return;
        }
        if (result.kind === "rate-limited") {
          const retryUntil = result.retryUntil ?? now() + 30_000;
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil((retryUntil - now()) / 1000),
          );
          enterWaiting(
            "rate_limit",
            `请求过于频繁，请 ${retryAfterSeconds} 秒后再试。`,
            { retryUntil, retryAfterSeconds },
          );
          return;
        }
        if (result.kind === "restricted") {
          enterGuest("restricted", "账号当前受限，无法继续操作。");
          return;
        }
        if (result.kind === "logged-out") {
          enterGuest("logged_out", null);
          return;
        }
        if (result.kind === "service-unavailable") {
          enterWaiting("service", "登录服务暂时不可用，请稍后重试。");
          return;
        }
        if (result.kind === "unknown") {
          enterGuest("unknown_refresh", "登录刷新结果未确认，请重新登录。");
          return;
        }
        enterGuest("initial", null);
      } catch {
        if (at === state.generation) {
          enterGuest("initial", null);
        }
      }
      return;
    }

    // 先检查未决退出/未决轮换及安全存储可用性，再决定是否发刷新
    const readStartedAt = now();
    const readRes = await storage.read(at);
    emitDiagnostic("storage_read", readStartedAt, readRes.status, at);
    if (at !== state.generation || readRes.status === "stale") return;

    if (readRes.status === "empty") {
      enterGuest(readRes.hadPendingLogout ? "logged_out" : "initial", null);
      emitDiagnostic("startup", startedAt, "empty", at);
      return;
    }
    if (readRes.status === "unavailable") {
      enterWaiting("storage", STORAGE_RETRY_MESSAGE, {
        storageErrorCode: readRes.errorCode,
        storageDiagnostic: readRes.diagnostic,
      });
      emitDiagnostic("startup", startedAt, "waiting-storage", at);
      return;
    }
    if (readRes.status === "invalidated") {
      const isInterrupted =
        readRes.errorCode === "PENDING_ROTATION_INTERRUPTED";
      state.storageDegraded = readRes.errorCode === "DECRYPT_FAILED";
      state.storageErrorCode =
        readRes.errorCode === "DECRYPT_FAILED" ? "DECRYPT_FAILED" : null;
      state.storageDiagnostic = readRes.diagnostic;
      enterGuest(
        isInterrupted ? "pending_rotation" : "relogin_required",
        isInterrupted
          ? "上次刷新过程中应用意外中断，为防止凭据重放，请重新登录。"
          : RELOGIN_MESSAGE,
      );
      emitDiagnostic("startup", startedAt, readRes.errorCode, at);
      return;
    }

    if (clearlyOffline()) {
      enterWaiting("offline", "当前处于离线状态，恢复联网后将重试恢复登录。");
      emitDiagnostic("startup", startedAt, "waiting-offline", at);
      return;
    }

    try {
      await refresh(undefined, readRes.token);
      if (at === state.generation && currentAccessToken() !== null) {
        await loadProfile(at);
      }
    } catch {
      // refresh 内部已按证据进入 waiting 或 guest
    }
  }

  function restore(): Promise<void> {
    if (inflightRestore) return inflightRestore;
    const p = performRestore().finally(() => {
      if (inflightRestore === p) {
        inflightRestore = null;
      }
    });
    inflightRestore = p;
    return p;
  }

  async function resumePendingRestore(): Promise<void> {
    if (inflightRestore) return inflightRestore;
    if (state.primaryState !== "waiting") return;
    if (state.waitingReason === "offline" && clearlyOffline()) return;
    if (
      state.waitingReason === "rate_limit" &&
      state.retryUntil !== null &&
      now() < state.retryUntil
    ) {
      const remaining = Math.max(
        1,
        Math.ceil((state.retryUntil - now()) / 1000),
      );
      state.retryAfterSeconds = remaining;
      state.errorMessage = `请求过于频繁，请 ${remaining} 秒后再试。`;
      return;
    }
    await restore();
  }

  async function executeH5RemoteLogout(): Promise<{
    remoteRevoked: boolean;
  }> {
    if (tabSync) {
      try {
        await tabSync.coordinateLogout(() => api.logout().promise);
        return { remoteRevoked: true };
      } catch {
        return { remoteRevoked: false };
      }
    }
    try {
      await api.logout().promise;
      return { remoteRevoked: true };
    } catch {
      return { remoteRevoked: false };
    }
  }

  async function logout(): Promise<LogoutResult> {
    const startedAt = now();
    const hadSession =
      state.primaryState === "authenticated" ||
      state.primaryState === "waiting" ||
      state.primaryState === "restoring";
    const bearerToken = accessToken;

    // 1. 立即隔离旧请求与私密动作
    const nextGen = advance();
    clearMemoryIdentity();
    state.primaryState = "guest";
    state.waitingReason = null;
    state.guestReason = "logged_out";
    state.retryUntil = null;
    state.retryAfterSeconds = null;
    state.errorMessage = null;
    state.profileError = null;
    state.logoutPending = true;

    try {
      if (isH5) {
        const { remoteRevoked } = hadSession
          ? await executeH5RemoteLogout()
          : { remoteRevoked: false };
        const message = !hadSession
          ? "当前未登录，无需退出。"
          : remoteRevoked
            ? "已退出登录，本地凭据已清除。"
            : "已清除本地会话，但远端会话未能确认撤销；请点击重试或稍后再次退出。";
        state.logoutRemoteUnconfirmed = hadSession && !remoteRevoked;
        state.logoutCleanupUnconfirmed = false;
        state.logoutNotice = message;
        emitDiagnostic("logout", startedAt, remoteRevoked ? "h5-ok" : "h5-remote-unconfirmed", nextGen);
        return { remoteRevoked, localCleared: true, message };
      }

      // 2. 先持久化退出意图
      const beginRes = await storage.beginLogout(nextGen);

      // 3. 发起服务端撤销（仅当有 Bearer 时）与本地密文/密钥清理
      const remotePromise = bearerToken
        ? api.logout(bearerToken).promise.then(
            () => true,
            () => false,
          )
        : Promise.resolve(false);

      const [remoteRevoked, localRes] = await Promise.all([
        remotePromise,
        storage.completeLogout(nextGen),
      ]);

      const localCleared = localRes.ok;
      const hadBearer = Boolean(bearerToken);
      state.logoutRemoteUnconfirmed = hadBearer && !remoteRevoked;
      state.logoutCleanupUnconfirmed = !localCleared;

      let message: string;
      if (!localCleared) {
        state.storageDegraded = true;
        state.storageErrorCode = localRes.errorCode ?? "STORAGE_IO_FAILED";
        state.storageDiagnostic = localRes.diagnostic;
        if (!beginRes.ok && (!hadBearer || !remoteRevoked)) {
          message =
            "退出清理未确认：本地退出保护标记与凭据清理均失败，且远端会话未确认撤销，请勿认为已安全退出。";
        } else if (hadBearer && !remoteRevoked) {
          message =
            "本地凭据清理未确认且远端会话未确认撤销；已保留退出保护，下次启动将优先补清理。";
        } else {
          message =
            "远端会话已处理，但本地安全存储清理未确认；已保留退出保护，下次启动将优先补清理。";
        }
      } else {
        state.storageDegraded = false;
        state.storageErrorCode = null;
        state.storageDiagnostic = null;
        if (!hadSession) {
          message = "当前未登录，无需退出。";
        } else if (hadBearer && !remoteRevoked) {
          message =
            "已清除本地凭据，但远端会话未能确认撤销；如需彻底撤销，请稍后重新登录后再退出。";
        } else {
          message = "已退出登录，本地凭据已清除。";
        }
      }
      state.logoutNotice = message;
      emitDiagnostic(
        "logout",
        startedAt,
        localCleared ? "cleared" : "cleanup-unconfirmed",
        nextGen,
      );
      return { remoteRevoked, localCleared, message };
    } finally {
      state.logoutPending = false;
    }
  }

  async function retryRemoteLogout(): Promise<LogoutResult> {
    if (!isH5) {
      return {
        remoteRevoked: false,
        localCleared: !state.logoutCleanupUnconfirmed,
        message: "当前端不支持免令牌重试，请重新登录后再退出。",
      };
    }
    state.logoutPending = true;
    try {
      const { remoteRevoked } = await executeH5RemoteLogout();
      state.logoutRemoteUnconfirmed = !remoteRevoked;
      const message = remoteRevoked
        ? "远端会话已撤销，本地凭据已清除。"
        : "远端会话仍未能确认撤销，请稍后重试。";
      state.logoutNotice = message;
      return { remoteRevoked, localCleared: true, message };
    } finally {
      state.logoutPending = false;
    }
  }

  async function updateNickname(raw: string): Promise<void> {
    const problem = nicknameProblem(raw);
    if (problem) throw new Error(problem);
    const at = state.generation;
    try {
      const profile = await api.updateNickname(raw.trim()).promise;
      if (at !== state.generation) {
        throw new RequestError("cancelled", "登录状态已变化，昵称未更新。");
      }
      applyProfile(profile);
    } catch (error) {
      if (at !== state.generation) {
        // 若由 401 刷新阶段推进了代次（如进入 waiting），绝不覆盖刷新结果
        throw error instanceof RequestError
          ? error
          : new RequestError("cancelled", "登录状态已变化，昵称未更新。");
      }
      if (error instanceof RequestError && error.kind === "http") {
        if (error.statusCode === 403 && error.code === "ACCOUNT_RESTRICTED") {
          const nextGen = enterGuest(
            "restricted",
            "账号当前受限，无法继续操作。",
          );
          void clearConfirmedSession(nextGen);
        } else if (
          error.statusCode === 401 &&
          error.code !== "SESSION_REFRESHED_RESUBMIT"
        ) {
          const nextGen = enterGuest(
            "relogin_required",
            authFailureMessage(error),
          );
          void clearConfirmedSession(nextGen);
        }
      }
      throw error;
    }
  }

  function expireIfNeeded(current: number = now()): boolean {
    if (state.primaryState !== "authenticated" || !state.sessionExpiresAt) {
      return false;
    }
    const expires = Date.parse(state.sessionExpiresAt);
    if (!Number.isFinite(expires) || expires > current) return false;
    const nextGen = enterGuest("expired", "登录已过期，请重新使用学校账号登录。");
    void clearConfirmedSession(nextGen);
    return true;
  }

  return {
    accessToken: currentAccessToken,
    reloadProfile: () =>
      state.primaryState === "authenticated"
        ? loadProfile(state.generation)
        : Promise.resolve("failed" as const),
    refresh,
    applySchoolLogin,
    restore,
    resumePendingRestore,
    logout,
    retryRemoteLogout,
    updateNickname,
    expireIfNeeded,
    isAuthenticated: () => state.primaryState === "authenticated",
    dispose: () => tabSync?.dispose(),
  };
}
