import type { College, GroupedCompetitionList } from "@hehuoda/api-types";
import { colleges } from "@hehuoda/client-domain/colleges";
import {
  parseFilters,
  writeFilters,
  type Filters,
} from "@hehuoda/client-domain/competition-discovery";
import type { PendingRequest } from "../api/http.ts";
import { RequestError, requestErrorMessage } from "../api/http.ts";
import {
  isNetworkFailure,
  type RecoveryGate,
} from "../lifecycle/error-recovery.ts";

export interface DiscoveryState {
  filters: Filters;
  directoryStatus: "idle" | "loading" | "ready" | "error";
  status: "idle" | "loading" | "ready" | "error";
  response: GroupedCompetitionList | null;
  directory: College[];
  error: string;
  requestId: string | null;
}
export function initialDiscoveryState(): DiscoveryState {
  return {
    filters: parseFilters({}),
    directoryStatus: "idle",
    status: "idle",
    response: null,
    directory: [],
    error: "",
    requestId: null,
  };
}
interface DiscoveryApi {
  colleges(): PendingRequest<College[]>;
  listGrouped(filters: Filters): PendingRequest<GroupedCompetitionList>;
}
/**
 * 页面实例拥有状态和目录；隐藏时中断请求，恢复时保留筛选及服务端纠正后的页码。
 *
 * `recovery` 只在网络类失败时标记待恢复，供联网/回前台事件静默重拉一次；
 * 4xx/5xx 等服务错误不自动重试，仍由页面上的「重试加载」按钮处理。
 */
export function createDiscoveryController(
  state: DiscoveryState,
  api: DiscoveryApi,
  recovery?: RecoveryGate,
) {
  let generation = 0;
  let directoryRequest: PendingRequest<College[]> | null = null;
  let listRequest: PendingRequest<GroupedCompetitionList> | null = null;
  function cancel() {
    ++generation;
    directoryRequest?.cancel();
    listRequest?.cancel();
    directoryRequest = null;
    listRequest = null;
    if (state.directoryStatus === "loading") state.directoryStatus = "idle";
    if (state.status === "loading") state.status = "idle";
    // 取消（页面隐藏、切换筛选）不算网络错误态，恢复事件不应重拉。
    recovery?.markRecovered();
  }
  async function load() {
    cancel();
    const current = generation;
    state.status = "loading";
    state.response = null;
    state.error = "";
    state.requestId = null;
    try {
      if (state.directoryStatus !== "ready") {
        state.directoryStatus = "loading";
        directoryRequest = api.colleges();
        const directory = await directoryRequest.promise;
        if (current !== generation) return;
        if (
          directory.length !== colleges.length ||
          directory.some(
            (c, i) =>
              c.id !== colleges[i]?.id ||
              c.name !== colleges[i]?.name ||
              c.order !== i,
          )
        )
          throw new Error("学院目录与页面资源不一致，请重试或联系维护人员。");
        state.directory = directory;
        state.directoryStatus = "ready";
        directoryRequest = null;
      }
      listRequest = api.listGrouped(state.filters);
      const response = await listRequest.promise;
      if (current !== generation) return;
      state.filters = { ...state.filters, page: response.page };
      state.response = response;
      state.status = "ready";
      recovery?.markRecovered();
    } catch (error) {
      if (current !== generation) return;
      if (state.directoryStatus === "loading") state.directoryStatus = "error";
      state.status = "error";
      const directoryFailure = state.directoryStatus === "error";
      state.error =
        error instanceof RequestError
          ? `${directoryFailure ? "学院目录" : "比赛"}加载失败：${requestErrorMessage(error)}`
          : error instanceof Error
            ? error.message
            : "加载失败，请稍后重试。";
      state.requestId = error instanceof RequestError ? error.requestId : null;
      if (isNetworkFailure(error)) recovery?.markFailed();
      else recovery?.markRecovered();
    } finally {
      if (current === generation) {
        directoryRequest = null;
        listRequest = null;
      }
    }
  }
  return {
    load,
    cancel,
    update(patch: Partial<Filters>) {
      state.filters = parseFilters(
        writeFilters({}, { ...state.filters, ...patch, page: 1 }),
      );
      return load();
    },
    page(page: number) {
      state.filters = {
        ...state.filters,
        page: Number.isSafeInteger(page) && page > 0 ? page : 1,
      };
      return load();
    },
    // 返回保留筛选条件的页面时重新查公开状态，学院目录仍在页面内复用。
    resume: load,
  };
}
