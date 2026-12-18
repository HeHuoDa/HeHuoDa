import { createAuthApi } from "./auth-api";
import {
  createAndroidCapacitorTransport,
  createAuthHttpClient,
  createH5FetchTransport,
  type ApiRuntimeConfig,
  type HttpClientAuth,
} from "./http";
import {
  createAndroidAsyncAuthStorage,
  emptyAsyncAuthStorage,
} from "./secure-storage";
import type { AsyncAuthStorage } from "./storage-types";

export function isAndroidRuntime(): boolean {
  return import.meta.env.MODE === "android";
}

export function resolvePreviewApiBase(): string {
  if (isAndroidRuntime()) {
    return (import.meta.env.VITE_PREVIEW_API_BASE ?? "").trim();
  }
  return "/api/v1";
}

export function resolveRefreshTimeoutMs(): number {
  const raw = (import.meta.env.VITE_AUTH_REFRESH_TIMEOUT_MS ?? "").trim();
  if (!raw) return 5000;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 1000 && parsed <= 30000
    ? parsed
    : 5000;
}

export function createClientAuthRuntime(authBridge: HttpClientAuth) {
  const android = isAndroidRuntime();
  const baseUrl = resolvePreviewApiBase();
  const configured = !android || baseUrl.length > 0;
  const timeout = 5000;
  const refreshTimeoutMs = android ? resolveRefreshTimeoutMs() : timeout;

  const getConfig = (): ApiRuntimeConfig => {
    if (!baseUrl) {
      throw new Error("当前预览版未配置测试服务地址。");
    }
    return { baseUrl, timeout };
  };

  const transport = android
    ? createAndroidCapacitorTransport()
    : createH5FetchTransport();

  const bare = createAuthHttpClient(transport, getConfig);
  const authed = createAuthHttpClient(transport, getConfig, authBridge);
  const api = createAuthApi(bare, authed, {
    h5: !android,
    refreshTimeoutMs,
  });
  const storage: AsyncAuthStorage = android
    ? createAndroidAsyncAuthStorage()
    : emptyAsyncAuthStorage();

  return {
    isH5: !android,
    configured,
    api,
    storage,
  };
}
