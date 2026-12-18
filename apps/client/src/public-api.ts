import type {
  College,
  CompetitionDetail,
  GroupedCompetitionList,
} from "@hehuoda/api-types";
import { colleges as staticColleges } from "@hehuoda/client-domain/colleges";
import {
  GROUPED_PAGE_SIZE,
  type Filters,
} from "@hehuoda/client-domain/competition-discovery";
import {
  isCollegeDirectory,
  isCompetitionDetail,
  isGroupedCompetitionList,
} from "@hehuoda/client-domain/competition-response";

const REQUEST_TIMEOUT_MS = 5000;

export type PublicErrorKind =
  "config" | "network" | "timeout" | "http" | "invalid-response" | "cancelled";

export class PublicRequestError extends Error {
  readonly kind: PublicErrorKind;
  readonly statusCode: number | null;
  readonly requestId: string | null;

  constructor(
    kind: PublicErrorKind,
    message: string,
    info: { statusCode?: number | null; requestId?: string | null } = {},
  ) {
    super(message);
    this.name = "PublicRequestError";
    this.kind = kind;
    this.statusCode = info.statusCode ?? null;
    this.requestId = info.requestId ?? null;
  }
}

export function isPublicNetworkFailure(error: unknown): boolean {
  return (
    error instanceof PublicRequestError &&
    (error.kind === "network" || error.kind === "timeout")
  );
}

export function isPreviewDisconnected(): boolean {
  return (
    import.meta.env.MODE === "android" && !import.meta.env.VITE_PREVIEW_API_BASE
  );
}

function readRequestId(
  data: unknown,
  headers?: Record<string, unknown> | Headers,
): string | null {
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const bodyId = (data as Record<string, unknown>).requestId;
    if (typeof bodyId === "string" && bodyId.trim()) return bodyId.trim();
  }
  if (!headers) return null;
  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    const val = headers.get("x-request-id");
    return val?.trim() || null;
  }
  const map = headers as Record<string, unknown>;
  const key = Object.keys(map).find((k) => k.toLowerCase() === "x-request-id");
  const raw = key ? map[key] : undefined;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

function classifyHttpError(
  status: number,
  requestId: string | null,
): PublicRequestError {
  if (status === 404) {
    return new PublicRequestError("http", "请求的内容不存在或未公开。", {
      statusCode: status,
      requestId,
    });
  }
  if (status === 429) {
    return new PublicRequestError("http", "请求过于频繁，请稍后重试。", {
      statusCode: status,
      requestId,
    });
  }
  if (status >= 500) {
    return new PublicRequestError("http", "服务暂时不可用，请稍后重试。", {
      statusCode: status,
      requestId,
    });
  }
  return new PublicRequestError("http", "加载失败，请稍后重试。", {
    statusCode: status,
    requestId,
  });
}

/** 匿名只读 GET：H5 禁用凭据，Android 使用 CapacitorHttp 且禁用重定向和认证头。 */
async function publicGet(
  path: string,
  externalSignal?: AbortSignal,
): Promise<unknown> {
  if (import.meta.env.MODE === "android") {
    const base = import.meta.env.VITE_PREVIEW_API_BASE;
    if (!base) {
      throw new PublicRequestError("config", "尚未连接测试服务");
    }
    if (externalSignal?.aborted) {
      throw new PublicRequestError("cancelled", "请求已取消");
    }
    const { CapacitorHttp } = await import("@capacitor/core");
    let response: {
      status: number;
      data: unknown;
      headers?: Record<string, unknown>;
    };
    try {
      response = await CapacitorHttp.get({
        url: base + path,
        disableRedirects: true,
        connectTimeout: REQUEST_TIMEOUT_MS,
        readTimeout: REQUEST_TIMEOUT_MS,
        responseType: "json",
      });
    } catch (error) {
      if (externalSignal?.aborted) {
        throw new PublicRequestError("cancelled", "请求已取消");
      }
      const msg =
        error instanceof Error
          ? error.message.toLowerCase()
          : String(error).toLowerCase();
      if (msg.includes("timeout") || msg.includes("timed out")) {
        throw new PublicRequestError("timeout", "连接超时，请检查网络后重试。");
      }
      throw new PublicRequestError(
        "network",
        "网络连接失败，请检查网络后重试。",
      );
    }
    if (externalSignal?.aborted) {
      throw new PublicRequestError("cancelled", "请求已取消");
    }
    const requestId = readRequestId(response.data, response.headers);
    if (response.status !== 200) {
      throw classifyHttpError(response.status, requestId);
    }
    return response.data;
  }

  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      throw new PublicRequestError("cancelled", "请求已取消");
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch("/api/v1" + path, {
      credentials: "omit",
      redirect: "error",
      signal: controller.signal,
    });
    const requestId = readRequestId(null, response.headers);
    if (response.status !== 200) {
      throw classifyHttpError(response.status, requestId);
    }
    try {
      return await response.json();
    } catch {
      throw new PublicRequestError("invalid-response", "响应数据格式异常。", {
        requestId,
      });
    }
  } catch (error) {
    if (error instanceof PublicRequestError) throw error;
    if (externalSignal?.aborted && !timedOut) {
      throw new PublicRequestError("cancelled", "请求已取消");
    }
    if (timedOut) {
      throw new PublicRequestError("timeout", "连接超时，请检查网络后重试。");
    }
    throw new PublicRequestError("network", "网络连接失败，请检查网络后重试。");
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}

export function buildGroupedPath(filters: Filters): string {
  const params = new URLSearchParams();
  if (filters.hosts !== "all") {
    params.set("hosts", filters.hosts.join(","));
  }
  if (filters.q) params.set("q", filters.q);
  if (filters.status) params.set("status", filters.status);
  params.set("page", String(filters.page));
  params.set("pageSize", String(GROUPED_PAGE_SIZE));
  return `/competitions/grouped?${params.toString()}`;
}

export async function fetchColleges(signal?: AbortSignal): Promise<College[]> {
  const data = await publicGet("/colleges", signal);
  if (
    !isCollegeDirectory(data) ||
    data.length !== staticColleges.length ||
    data.some(
      (c, i) =>
        c.id !== staticColleges[i]?.id ||
        c.name !== staticColleges[i]?.name ||
        c.order !== i,
    )
  ) {
    throw new PublicRequestError("invalid-response", "学院目录数据异常。");
  }
  return data;
}

export async function fetchGroupedCompetitions(
  filters: Filters,
  signal?: AbortSignal,
): Promise<GroupedCompetitionList> {
  const data = await publicGet(buildGroupedPath(filters), signal);
  if (!isGroupedCompetitionList(data)) {
    throw new PublicRequestError("invalid-response", "比赛数据异常");
  }
  return data;
}

export async function fetchCompetitionDetail(
  id: string,
  signal?: AbortSignal,
): Promise<CompetitionDetail> {
  const data = await publicGet(
    `/competitions/${encodeURIComponent(id)}`,
    signal,
  );
  if (!isCompetitionDetail(data) || data.id !== id) {
    throw new PublicRequestError("invalid-response", "比赛详情数据异常");
  }
  return data;
}

export interface RecoveryGate {
  arm(generation: number): void;
  disarm(): void;
  isArmed(): boolean;
  trigger(currentGeneration: number, run: () => void): boolean;
}

/** 弱网恢复闸门：仅在原查询未变且确因网络失败时合并触发一次恢复。 */
export function createRecoveryGate(): RecoveryGate {
  let armedGeneration: number | null = null;
  return {
    arm(generation: number) {
      armedGeneration = generation;
    },
    disarm() {
      armedGeneration = null;
    },
    isArmed() {
      return armedGeneration !== null;
    },
    trigger(currentGeneration: number, run: () => void) {
      if (armedGeneration === null || armedGeneration !== currentGeneration) {
        return false;
      }
      armedGeneration = null;
      run();
      return true;
    },
  };
}

export function bindRecoveryLifecycle(onAttempt: () => void): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }
  const maybeTrigger = () => {
    if (document.visibilityState === "hidden") return;
    if (navigator.onLine === false) return;
    onAttempt();
  };
  window.addEventListener("online", maybeTrigger);
  document.addEventListener("visibilitychange", maybeTrigger);
  return () => {
    window.removeEventListener("online", maybeTrigger);
    document.removeEventListener("visibilitychange", maybeTrigger);
  };
}
