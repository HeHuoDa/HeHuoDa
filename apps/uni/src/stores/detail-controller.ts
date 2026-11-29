import type { CompetitionDetail } from "@hehuoda/api-types";
import {
  RequestError,
  requestErrorMessage,
  type PendingRequest,
} from "../api/http.ts";
import {
  isNetworkFailure,
  type RecoveryGate,
} from "../lifecycle/error-recovery.ts";

export interface DetailState {
  status: "idle" | "loading" | "ready" | "missing" | "error";
  detail: CompetitionDetail | null;
  error: string;
  requestId: string | null;
}
export function initialDetailState(): DetailState {
  return { status: "idle", detail: null, error: "", requestId: null };
}

/**
 * 页面独占请求；代次检查同时保护不支持可靠 abort 的平台及渲染后的异步定位。
 *
 * `recovery` 只对网络失败（连接失败/超时）标记待恢复；404 与服务错误不自动重试。
 */
export function createDetailController(
  state: DetailState,
  api: { detail(id: string): PendingRequest<CompetitionDetail> },
  recovery?: RecoveryGate,
) {
  let generation = 0;
  let request: PendingRequest<CompetitionDetail> | null = null;
  function cancel() {
    ++generation;
    request?.cancel();
    request = null;
    if (state.status === "loading") state.status = "idle";
    recovery?.markRecovered();
  }
  async function load(id: string) {
    cancel();
    const current = generation;
    state.detail = null;
    state.status = "loading";
    state.error = "";
    state.requestId = null;
    try {
      request = api.detail(id);
      const data = await request.promise;
      if (current !== generation) return;
      if (data.id !== id)
        throw new RequestError(
          "invalid-response",
          "比赛详情与请求不一致，请重试。",
        );
      state.detail = data;
      state.status = "ready";
      recovery?.markRecovered();
    } catch (error) {
      if (current !== generation) return;
      state.status =
        error instanceof RequestError && error.statusCode === 404
          ? "missing"
          : "error";
      state.error = requestErrorMessage(
        error,
        "比赛详情加载失败，请检查网络后重试。",
      );
      state.requestId = error instanceof RequestError ? error.requestId : null;
      if (isNetworkFailure(error)) recovery?.markFailed();
      else recovery?.markRecovered();
    } finally {
      if (current === generation) request = null;
    }
  }
  return { load, cancel };
}
