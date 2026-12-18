import { ref } from "vue";
import type { CompetitionDetail } from "@hehuoda/api-types";
import {
  bindRecoveryLifecycle,
  createRecoveryGate,
  fetchCompetitionDetail,
  isPreviewDisconnected,
  isPublicNetworkFailure,
  PublicRequestError,
  type PublicErrorKind,
} from "./public-api";

export type DetailLoadStatus =
  | "idle"
  | "loading"
  | "ready"
  | "missing"
  | "error"
  | "disconnected";

export function createDetailLoader() {
  const status = ref<DetailLoadStatus>(
    isPreviewDisconnected() ? "disconnected" : "idle",
  );
  const detail = ref<CompetitionDetail | null>(null);
  const errorKind = ref<PublicErrorKind | null>(null);
  const errorMessage = ref("");
  const requestId = ref<string | null>(null);
  const offline = ref(
    typeof navigator !== "undefined" ? navigator.onLine === false : false,
  );

  let generation = 0;
  let activeId = "";
  let controller: AbortController | null = null;
  let visible = true;
  const recovery = createRecoveryGate();

  function abortInFlight() {
    if (controller) {
      controller.abort();
      controller = null;
    }
  }

  function cancel() {
    ++generation;
    abortInFlight();
    if (status.value === "loading") status.value = "idle";
    recovery.disarm();
  }

  async function load(id: string) {
    if (isPreviewDisconnected()) {
      status.value = "disconnected";
      return;
    }
    const currentGen = ++generation;
    activeId = id;
    abortInFlight();
    const ac =
      typeof AbortController === "function" ? new AbortController() : null;
    controller = ac;
    status.value = "loading";
    detail.value = null;
    errorKind.value = null;
    errorMessage.value = "";
    requestId.value = null;
    recovery.disarm();

    try {
      const result = await fetchCompetitionDetail(id, ac?.signal);
      if (currentGen !== generation) return;
      detail.value = result;
      status.value = "ready";
      recovery.disarm();
    } catch (error) {
      if (currentGen !== generation) return;
      if (error instanceof PublicRequestError && error.kind === "cancelled") {
        return;
      }
      if (error instanceof PublicRequestError && error.statusCode === 404) {
        status.value = "missing";
        errorKind.value = error.kind;
        errorMessage.value = "未找到这项比赛，比赛可能未公开或链接已失效。";
        requestId.value = error.requestId;
        recovery.disarm();
        return;
      }
      status.value = "error";
      if (error instanceof PublicRequestError) {
        errorKind.value = error.kind;
        errorMessage.value = error.message;
        requestId.value = error.requestId;
      } else {
        errorKind.value = "network";
        errorMessage.value = "比赛详情加载失败，请检查网络后重试。";
      }
      if (isPublicNetworkFailure(error) && visible) {
        recovery.arm(currentGen);
      } else {
        recovery.disarm();
      }
    } finally {
      if (currentGen === generation && controller === ac) {
        controller = null;
      }
    }
  }

  function setVisible(isVisible: boolean) {
    visible = isVisible;
    if (!isVisible) cancel();
  }

  function bindAutoRecovery(onRecover?: () => Promise<void> | void): () => void {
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
      if (!visible || status.value === "loading" || !activeId) return;
      recovery.trigger(generation, () => {
        void (onRecover ? onRecover() : load(activeId));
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
    status,
    detail,
    errorKind,
    errorMessage,
    requestId,
    offline,
    load,
    cancel,
    setVisible,
    bindAutoRecovery,
  };
}
