import { defineStore } from "pinia";
import { ref } from "vue";
import type { College, GroupedCompetitionList } from "@hehuoda/api-types";
import {
  parseFilters,
  writeFilters,
  type Filters,
} from "@hehuoda/client-domain/competition-discovery";
import {
  bindRecoveryLifecycle,
  createRecoveryGate,
  fetchColleges,
  fetchGroupedCompetitions,
  isPreviewDisconnected,
  isPublicNetworkFailure,
  PublicRequestError,
  type PublicErrorKind,
} from "./public-api";

function sameFilters(a: Filters, b: Filters): boolean {
  if (a.q !== b.q || a.status !== b.status || a.page !== b.page) return false;
  if (a.hosts === "all" || b.hosts === "all") return a.hosts === b.hosts;
  return (
    a.hosts.length === b.hosts.length &&
    a.hosts.every((id, i) => id === b.hosts[i])
  );
}

export const useCompetitions = defineStore("competitions", () => {
  const filters = ref<Filters>(parseFilters({}));
  const directory = ref<College[]>([]);
  const directoryStatus = ref<"idle" | "loading" | "ready" | "error">("idle");
  const page = ref<GroupedCompetitionList | null>(null);
  const loading = ref(false);
  const failed = ref(false);
  const errorKind = ref<PublicErrorKind | null>(null);
  const errorMessage = ref("");
  const requestId = ref<string | null>(null);
  const disconnected = isPreviewDisconnected();
  const offline = ref(
    typeof navigator !== "undefined" ? navigator.onLine === false : false,
  );

  let generation = 0;
  let controller: AbortController | null = null;
  const recovery = createRecoveryGate();
  let visible = true;

  function abortInFlight() {
    if (controller) {
      controller.abort();
      controller = null;
    }
  }

  function cancel() {
    ++generation;
    abortInFlight();
    loading.value = false;
    if (directoryStatus.value === "loading") directoryStatus.value = "idle";
    recovery.disarm();
  }

  async function load(options: { force?: boolean } = {}) {
    if (disconnected) return;
    if (loading.value && !options.force) {
      abortInFlight();
    }
    const currentGen = ++generation;
    abortInFlight();
    const ac =
      typeof AbortController === "function" ? new AbortController() : null;
    controller = ac;
    loading.value = true;
    failed.value = false;
    errorKind.value = null;
    errorMessage.value = "";
    requestId.value = null;
    recovery.disarm();

    const needDirectory = directoryStatus.value !== "ready";
    if (needDirectory) directoryStatus.value = "loading";

    try {
      const signal = ac?.signal;
      if (needDirectory) {
        const collegesResult = await fetchColleges(signal);
        if (currentGen !== generation) return;
        directory.value = collegesResult;
        directoryStatus.value = "ready";
      }
      const listResult = await fetchGroupedCompetitions(filters.value, signal);
      if (currentGen !== generation) return;
      filters.value = { ...filters.value, page: listResult.page };
      page.value = listResult;
      recovery.disarm();
    } catch (error) {
      if (currentGen !== generation) return;
      if (error instanceof PublicRequestError && error.kind === "cancelled") {
        return;
      }
      if (needDirectory && directoryStatus.value === "loading") {
        directoryStatus.value = "error";
      }
      failed.value = true;
      if (error instanceof PublicRequestError) {
        errorKind.value = error.kind;
        errorMessage.value = error.message;
        requestId.value = error.requestId;
      } else {
        errorKind.value = "network";
        errorMessage.value = "比赛加载失败，请检查网络后重试。";
      }
      if (isPublicNetworkFailure(error) && visible) {
        recovery.arm(currentGen);
      } else {
        recovery.disarm();
      }
    } finally {
      if (currentGen === generation) {
        loading.value = false;
        if (controller === ac) controller = null;
      }
    }
  }

  function updateFilters(patch: Partial<Filters>) {
    filters.value = parseFilters(
      writeFilters({}, { ...filters.value, ...patch, page: 1 }),
    );
    return load({ force: true });
  }

  function applyQueryFilters(
    next: Filters,
    options: { reuseReady?: boolean } = {},
  ) {
    const changed = !sameFilters(filters.value, next);
    filters.value = {
      ...next,
      hosts: next.hosts === "all" ? "all" : [...next.hosts],
    };
    if (
      options.reuseReady &&
      !changed &&
      page.value !== null &&
      !failed.value &&
      !loading.value
    ) {
      return Promise.resolve();
    }
    return load({ force: true });
  }

  function setPage(nextPage: number) {
    const safePage =
      Number.isSafeInteger(nextPage) && nextPage > 0 ? nextPage : 1;
    filters.value = { ...filters.value, page: safePage };
    return load({ force: true });
  }

  function setPageVisible(isVisible: boolean) {
    visible = isVisible;
    if (!isVisible) {
      cancel();
    }
  }

  function bindAutoRecovery(
    onRecover?: () => Promise<void> | void,
  ): () => void {
    const onNet = () => {
      offline.value =
        typeof navigator !== "undefined" ? navigator.onLine === false : false;
    };
    if (typeof window !== "undefined") {
      window.addEventListener("online", onNet);
      window.addEventListener("offline", onNet);
    }
    const stopLifecycle = bindRecoveryLifecycle(() => {
      onNet();
      if (!visible || loading.value || disconnected) return;
      recovery.trigger(generation, () => {
        void (onRecover ? onRecover() : load({ force: true }));
      });
    });
    return () => {
      stopLifecycle();
      if (typeof window !== "undefined") {
        window.removeEventListener("online", onNet);
        window.removeEventListener("offline", onNet);
      }
    };
  }

  return {
    filters,
    directory,
    directoryStatus,
    page,
    loading,
    failed,
    errorKind,
    errorMessage,
    requestId,
    disconnected,
    offline,
    load,
    cancel,
    updateFilters,
    applyQueryFilters,
    setPage,
    setPageVisible,
    bindAutoRecovery,
  };
});
