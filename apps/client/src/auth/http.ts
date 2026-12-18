import type { ApiError } from "@hehuoda/api-types";

export type RequestErrorKind =
  | "http"
  | "invalid-response"
  | "network"
  | "timeout"
  | "cancelled"
  | "config";

export class RequestError extends Error {
  readonly kind: RequestErrorKind;
  readonly requestId: string | null;
  readonly code: string | null;
  readonly statusCode: number | null;
  readonly details?: ApiError["details"];

  constructor(
    kind: RequestErrorKind,
    message: string,
    info: {
      requestId?: string | null;
      code?: string | null;
      statusCode?: number;
      details?: ApiError["details"];
    } = {},
  ) {
    super(message);
    this.name = "RequestError";
    this.kind = kind;
    this.requestId = info.requestId ?? null;
    this.code = info.code ?? null;
    this.statusCode = info.statusCode ?? null;
    this.details = info.details;
  }
}

export interface PendingRequest<T> {
  promise: Promise<T>;
  cancel(): void;
}

export interface HttpClientAuth {
  accessToken(): string | null;
  refresh(failedAccessToken?: string | null): Promise<string>;
  generation?(): number;
}

export type HttpMethod = "GET" | "POST" | "DELETE" | "PATCH";

export interface HttpTransportRequest {
  url: string;
  method: HttpMethod;
  timeout: number;
  headers?: Record<string, string>;
  body?: Record<string, unknown>;
  withCredentials?: boolean;
  signal?: AbortSignal;
}

export interface HttpTransportResponse {
  statusCode: number;
  data: unknown;
  headers?: Record<string, unknown>;
}

export type HttpTransport = (
  options: HttpTransportRequest,
) => Promise<HttpTransportResponse>;

export interface RequestCallOptions {
  withCredentials?: boolean;
  header?: Record<string, string>;
  timeoutMs?: number;
}

export interface ApiRuntimeConfig {
  baseUrl: string;
  timeout: number;
}

const FORBIDDEN_NATIVE_HEADERS = new Set([
  "origin",
  "referer",
  "cookie",
  "x-refresh-csrf",
]);

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function safeText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || value.length > max) return null;
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 32 || code === 127) return null;
  }
  return trimmed;
}

export function responseRequestId(
  data: unknown,
  headers?: Record<string, unknown>,
): string | null {
  const fromBody = safeText(record(data).requestId, 256);
  if (fromBody) return fromBody;
  if (!headers) return null;
  const key = Object.keys(headers).find(
    (name) => name.toLowerCase() === "x-request-id",
  );
  return key ? safeText(headers[key], 256) : null;
}

export function sanitizeNativeHeaders(
  headers?: Record<string, string>,
): Record<string, string> {
  const clean: Record<string, string> = {};
  if (!headers) return clean;
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (
      FORBIDDEN_NATIVE_HEADERS.has(lower) ||
      lower.startsWith("sec-fetch-")
    ) {
      throw new RequestError(
        "config",
        `原生认证请求禁止携带浏览器来源头：${key}`,
      );
    }
    clean[key] = value;
  }
  return clean;
}

export function createH5FetchTransport(): HttpTransport {
  return async (options) => {
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => controller.abort();
    if (options.signal) {
      if (options.signal.aborted) {
        throw new RequestError("cancelled", "请求已取消。");
      }
      options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeout);

    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    let serializedBody: string | undefined;
    if (options.body !== undefined) {
      if (!headers["Content-Type"] && !headers["content-type"]) {
        headers["Content-Type"] = "application/json";
      }
      serializedBody = JSON.stringify(options.body);
    }

    try {
      const response = await fetch(options.url, {
        method: options.method,
        headers,
        body: serializedBody,
        credentials: options.withCredentials ? "include" : "omit",
        redirect: "error",
        signal: controller.signal,
      });
      const responseHeaders: Record<string, unknown> = {};
      response.headers.forEach((v, k) => {
        responseHeaders[k] = v;
      });
      if (response.status === 204) {
        return {
          statusCode: 204,
          data: "",
          headers: responseHeaders,
        };
      }
      const rawText = await response.text();
      let data: unknown = rawText;
      if (rawText.trim().length > 0) {
        try {
          data = JSON.parse(rawText);
        } catch {
          if (response.ok) {
            throw new RequestError(
              "invalid-response",
              "服务响应格式异常，请稍后重试。",
              { requestId: responseRequestId(null, responseHeaders) },
            );
          }
          data = {};
        }
      } else {
        data = {};
      }
      return {
        statusCode: response.status,
        data,
        headers: responseHeaders,
      };
    } catch (error) {
      if (error instanceof RequestError) throw error;
      if (timedOut) {
        throw new RequestError("timeout", "连接超时，请稍后重试。");
      }
      if (options.signal?.aborted) {
        throw new RequestError("cancelled", "请求已取消。");
      }
      throw new RequestError("network", "暂时无法连接服务，请稍后重试。");
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onExternalAbort);
    }
  };
}

export function createAndroidCapacitorTransport(): HttpTransport {
  return async (options) => {
    if (options.signal?.aborted) {
      throw new RequestError("cancelled", "请求已取消。");
    }
    if (options.withCredentials) {
      throw new RequestError("config", "原生通道禁止启用 Cookie 凭据。");
    }
    const headers = sanitizeNativeHeaders(options.headers);
    if (options.body !== undefined) {
      if (!headers["Content-Type"] && !headers["content-type"]) {
        // CapacitorHttpUrlConnection 仅在存在 Content-Type 时写出请求体
        headers["Content-Type"] = "application/json";
      }
    }
    const { CapacitorHttp } = await import("@capacitor/core");
    try {
      const response = await CapacitorHttp.request({
        url: options.url,
        method: options.method,
        headers,
        ...(options.body !== undefined ? { data: options.body } : {}),
        disableRedirects: true,
        connectTimeout: options.timeout,
        readTimeout: options.timeout,
        responseType: "json",
      });
      if (options.signal?.aborted) {
        throw new RequestError("cancelled", "请求已取消。");
      }
      if (response.status >= 300 && response.status < 400) {
        throw new RequestError(
          "network",
          "请求发生未授权重定向，已阻断。",
          { statusCode: response.status },
        );
      }
      return {
        statusCode: response.status,
        data: response.data,
        headers: response.headers as Record<string, unknown> | undefined,
      };
    } catch (error) {
      if (error instanceof RequestError) throw error;
      if (options.signal?.aborted) {
        throw new RequestError("cancelled", "请求已取消。");
      }
      const errObj = error as { code?: unknown; message?: unknown } | null;
      const code =
        typeof errObj?.code === "string" ? errObj.code.toLowerCase() : "";
      const msg =
        typeof errObj?.message === "string" ? errObj.message.toLowerCase() : "";
      if (
        code.includes("timeout") ||
        msg.includes("timeout") ||
        msg.includes("timed out")
      ) {
        throw new RequestError("timeout", "连接超时，请稍后重试。");
      }
      throw new RequestError("network", "暂时无法连接服务，请稍后重试。");
    }
  };
}

export function createAuthHttpClient(
  transport: HttpTransport,
  config: () => ApiRuntimeConfig,
  auth?: HttpClientAuth,
) {
  let inflightRefresh: {
    generation: number | null;
    failedToken: string;
    promise: Promise<string>;
  } | null = null;
  const sharedRefresh = (
    failedToken: string,
    attemptGen: number | null,
  ): Promise<string> | null => {
    if (!auth) return null;
    const latestToken = auth.accessToken();
    const currentGen = auth.generation ? auth.generation() : null;
    if (
      latestToken !== null &&
      latestToken !== failedToken &&
      (attemptGen === null || currentGen === null || currentGen === attemptGen)
    ) {
      return Promise.resolve(latestToken);
    }
    if (
      inflightRefresh &&
      inflightRefresh.generation === attemptGen &&
      inflightRefresh.failedToken === failedToken
    ) {
      return inflightRefresh.promise;
    }
    const promise = auth.refresh(failedToken).finally(() => {
      if (inflightRefresh?.promise === promise) {
        inflightRefresh = null;
      }
    });
    inflightRefresh = {
      generation: attemptGen,
      failedToken,
      promise,
    };
    return promise;
  };

  function request<T>(
    method: HttpMethod,
    path: string,
    validate: (data: unknown) => data is T,
    body?: Record<string, unknown>,
    options?: RequestCallOptions,
  ): PendingRequest<T> {
    const requestBody = body ?? (method === "GET" ? undefined : {});
    const controller = new AbortController();
    let settled = false;
    let rejectOuter: (error: RequestError) => void = () => {};

    const promise = new Promise<T>((resolve, reject) => {
      rejectOuter = reject;
      const fail = (error: RequestError) => {
        if (settled) return;
        settled = true;
        reject(error);
      };

      let settings: ApiRuntimeConfig;
      try {
        settings = config();
        if (!/^\/(?!\/)/.test(path)) {
          throw new Error("请求路径必须以单个 / 开头。");
        }
      } catch (error) {
        fail(
          new RequestError(
            "config",
            error instanceof Error ? error.message : "API 配置无效。",
          ),
        );
        return;
      }

      const attempt = async (
        retry: boolean,
        initialGeneration: number | null,
      ): Promise<void> => {
        if (settled) return;
        const currentGen = auth?.generation ? auth.generation() : null;
        if (
          initialGeneration !== null &&
          currentGen !== null &&
          currentGen !== initialGeneration
        ) {
          fail(new RequestError("cancelled", "登录状态已变化，请重试。"));
          return;
        }
        const genAtAttempt = initialGeneration ?? currentGen;
        const token = auth?.accessToken() ?? null;
        const headers: Record<string, string> = {
          ...(options?.header ?? {}),
          ...(token !== null ? { Authorization: `Bearer ${token}` } : {}),
        };

        let response: HttpTransportResponse;
        try {
          response = await transport({
            url: `${settings.baseUrl}${path}`,
            method,
            timeout: options?.timeoutMs ?? settings.timeout,
            ...(Object.keys(headers).length > 0 ? { headers } : {}),
            ...(requestBody !== undefined ? { body: requestBody } : {}),
            ...(options?.withCredentials ? { withCredentials: true } : {}),
            signal: controller.signal,
          });
        } catch (error) {
          fail(
            error instanceof RequestError
              ? error
              : new RequestError("network", "暂时无法连接服务，请稍后重试。"),
          );
          return;
        }

        if (settled) return;
        const requestId = responseRequestId(response.data, response.headers);
        if (!Number.isInteger(response.statusCode)) {
          fail(
            new RequestError(
              "invalid-response",
              "服务响应格式异常，请稍后重试。",
              { requestId },
            ),
          );
          return;
        }

        const generationChanged = () =>
          genAtAttempt !== null &&
          auth?.generation !== undefined &&
          auth.generation() !== genAtAttempt;

        if (generationChanged()) {
          fail(
            new RequestError("cancelled", "登录状态已变化，已丢弃过期响应。", {
              requestId,
            }),
          );
          return;
        }

        const finishHttpFailure = () => {
          const payload = record(response.data);
          fail(
            new RequestError(
              "http",
              safeText(payload.message, 500) ?? "暂时无法连接服务，请稍后重试。",
              {
                code: safeText(payload.code, 128),
                requestId,
                statusCode: response.statusCode,
                details:
                  payload.details !== null &&
                  typeof payload.details === "object" &&
                  !Array.isArray(payload.details)
                    ? record(payload.details)
                    : undefined,
              },
            ),
          );
        };

        if (
          response.statusCode === 401 &&
          token !== null &&
          auth &&
          !retry
        ) {
          const refreshPromise = sharedRefresh(token, genAtAttempt);
          if (refreshPromise) {
            try {
              await refreshPromise;
            } catch (refreshError) {
              if (settled) return;
              // 绝不用外层原始 401 覆盖刷新得出的真实结论（如 429/503/存储暂障）
              if (refreshError instanceof RequestError) {
                fail(refreshError);
              } else if (generationChanged()) {
                fail(
                  new RequestError("cancelled", "登录状态已变化，已取消重试。", {
                    requestId,
                  }),
                );
              } else {
                finishHttpFailure();
              }
              return;
            }
            if (settled) return;
            if (generationChanged()) {
              fail(
                new RequestError("cancelled", "登录状态已变化，已取消重试。", {
                  requestId,
                }),
              );
              return;
            }
            if (method !== "GET") {
              fail(
                new RequestError(
                  "http",
                  "登录状态已续期，请重新提交当前操作。",
                  {
                    code: "SESSION_REFRESHED_RESUBMIT",
                    statusCode: 401,
                    requestId,
                  },
                ),
              );
              return;
            }
            await attempt(true, genAtAttempt);
            return;
          }
        }

        if (response.statusCode < 200 || response.statusCode >= 300) {
          finishHttpFailure();
          return;
        }
        if (!validate(response.data)) {
          fail(
            new RequestError(
              "invalid-response",
              "服务响应格式异常，请稍后重试。",
              { requestId },
            ),
          );
          return;
        }
        settled = true;
        resolve(response.data);
      };

      void attempt(false, null);
    });

    promise.catch(() => {});
    return {
      promise,
      cancel() {
        if (settled) return;
        settled = true;
        rejectOuter(new RequestError("cancelled", "请求已取消。"));
        controller.abort();
      },
    };
  }

  return {
    get<T>(
      path: string,
      validate: (data: unknown) => data is T,
      options?: RequestCallOptions,
    ): PendingRequest<T> {
      return request("GET", path, validate, undefined, options);
    },
    post<T>(
      path: string,
      body: Record<string, unknown> | undefined,
      validate: (data: unknown) => data is T,
      options?: RequestCallOptions,
    ): PendingRequest<T> {
      return request("POST", path, validate, body, options);
    },
    patch<T>(
      path: string,
      body: Record<string, unknown> | undefined,
      validate: (data: unknown) => data is T,
      options?: RequestCallOptions,
    ): PendingRequest<T> {
      return request("PATCH", path, validate, body, options);
    },
  };
}
