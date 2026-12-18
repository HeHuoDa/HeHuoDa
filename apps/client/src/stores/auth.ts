import type {
  CredentialResponse,
  H5CredentialResponse,
} from "@hehuoda/api-types";
import { defineStore } from "pinia";
import { computed, reactive, ref } from "vue";
import { createClientAuthRuntime } from "../auth/runtime";
import {
  createSessionManager,
  initialSessionState,
  type SessionDiagnosticEvent,
} from "../auth/session-manager";
import { RequestError } from "../auth/http";

export const useAuthStore = defineStore("auth", () => {
  const state = reactive(initialSessionState());
  let sessionRef: ReturnType<typeof createSessionManager> | null = null;

  const runtime = createClientAuthRuntime({
    accessToken: () => sessionRef?.accessToken() ?? null,
    refresh: (failedAccessToken) => {
      if (!sessionRef) {
        return Promise.reject(new RequestError("config", "会话尚未初始化。"));
      }
      return sessionRef.refresh(failedAccessToken);
    },
    generation: () => state.generation,
  });

  const diagnostics = ref<SessionDiagnosticEvent[]>([]);

  const session = createSessionManager(
    state,
    runtime.api,
    runtime.storage,
    Date.now,
    {
      h5: runtime.isH5,
      isOffline: () =>
        typeof navigator !== "undefined" && navigator.onLine === false,
      onDiagnostic(event) {
        const next = diagnostics.value.slice(-49);
        next.push(event);
        diagnostics.value = next;
      },
    },
  );
  sessionRef = session;

  let lifecycleBound = false;

  const primaryState = computed(() => state.primaryState);
  const waitingReason = computed(() => state.waitingReason);
  const guestReason = computed(() => state.guestReason);
  const restoring = computed(() => state.primaryState === "restoring");
  const waiting = computed(() => state.primaryState === "waiting");
  const authenticated = computed(() => state.primaryState === "authenticated");
  const guest = computed(() => state.primaryState === "guest");

  const nickname = computed(() =>
    state.primaryState === "authenticated" ? (state.user?.nickname ?? "") : "",
  );
  const accountStatus = computed(() =>
    state.primaryState === "authenticated"
      ? (state.user?.status ?? null)
      : null,
  );
  const campusStatus = computed(() =>
    state.primaryState === "authenticated"
      ? (state.campus?.status ?? null)
      : null,
  );
  const teamingAvailable = computed(
    () =>
      state.primaryState === "authenticated" &&
      state.availability?.teaming === true,
  );

  async function restore(): Promise<void> {
    if (!runtime.configured) {
      state.primaryState = "guest";
      state.waitingReason = null;
      state.guestReason = "initial";
      return;
    }
    await session.restore();
  }

  async function resumeRestore(): Promise<void> {
    if (!runtime.configured) return;
    if (state.primaryState === "authenticated") {
      session.expireIfNeeded();
      return;
    }
    if (state.primaryState === "waiting") {
      await session.resumePendingRestore();
    }
  }

  function bindLifecycleListeners(): () => void {
    if (lifecycleBound || typeof window === "undefined") {
      return () => {};
    }
    lifecycleBound = true;
    const onOnlineOrVisible = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      void resumeRestore();
    };
    window.addEventListener("online", onOnlineOrVisible);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onOnlineOrVisible);
    }
    return () => {
      lifecycleBound = false;
      window.removeEventListener("online", onOnlineOrVisible);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onOnlineOrVisible);
      }
    };
  }

  async function applySchoolLogin(
    credentials: CredentialResponse | H5CredentialResponse,
  ): Promise<void> {
    await session.applySchoolLogin(credentials);
  }

  async function logout(): Promise<void> {
    if (state.logoutPending) return;
    await session.logout();
  }

  async function retryLogout(): Promise<void> {
    if (state.logoutPending) return;
    await session.retryRemoteLogout();
  }

  return {
    isH5: runtime.isH5,
    apiConfigured: runtime.configured,
    authApi: runtime.api,
    primaryState,
    waitingReason,
    guestReason,
    restoring,
    waiting,
    authenticated,
    guest,
    user: computed(() =>
      state.primaryState === "authenticated" ? state.user : null,
    ),
    campus: computed(() =>
      state.primaryState === "authenticated" ? state.campus : null,
    ),
    availability: computed(() =>
      state.primaryState === "authenticated" ? state.availability : null,
    ),
    sessionExpiresAt: computed(() => state.sessionExpiresAt),
    generation: computed(() => state.generation),
    errorMessage: computed(() => state.errorMessage),
    profileError: computed(() => state.profileError),
    storageDegraded: computed(() => state.storageDegraded),
    storageErrorCode: computed(() => state.storageErrorCode),
    storageDiagnostic: computed(() => state.storageDiagnostic),
    retryAfterSeconds: computed(() => state.retryAfterSeconds),
    retryUntil: computed(() => state.retryUntil),
    logoutPending: computed(() => state.logoutPending),
    logoutNotice: computed(() => state.logoutNotice),
    logoutRemoteUnconfirmed: computed(() => state.logoutRemoteUnconfirmed),
    logoutCleanupUnconfirmed: computed(() => state.logoutCleanupUnconfirmed),
    diagnostics: computed(() => diagnostics.value),
    nickname,
    accountStatus,
    campusStatus,
    teamingAvailable,
    restore,
    resumeRestore,
    bindLifecycleListeners,
    reloadProfile: () => session.reloadProfile(),
    applySchoolLogin,
    logout,
    retryLogout,
    expireIfNeeded: () => session.expireIfNeeded(),
  };
});
