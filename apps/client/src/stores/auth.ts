import type {
  CredentialResponse,
  H5CredentialResponse,
  StudentProfileResponse,
  UpdateStudentProfileRequest,
} from "@hehuoda/api-types";
import { defineStore } from "pinia";
import { computed, reactive, ref, watch } from "vue";
import { createClientAuthRuntime } from "../auth/runtime";
import {
  authFailureMessage,
  createSessionManager,
  initialSessionState,
  nicknameProblem,
} from "../auth/session-manager";
import { RequestError } from "../auth/http";

export const useAuthStore = defineStore("auth", () => {
  const state = reactive(initialSessionState());
  let sessionRef: ReturnType<typeof createSessionManager> | null = null;

  const runtime = createClientAuthRuntime({
    accessToken: () => sessionRef?.accessToken() ?? null,
    refresh: () => {
      if (!sessionRef) {
        return Promise.reject(new RequestError("config", "会话尚未初始化。"));
      }
      return sessionRef.refresh();
    },
    generation: () => state.generation,
  });

  const session = createSessionManager(
    state,
    runtime.api,
    runtime.storage,
    Date.now,
    {
      h5: runtime.isH5,
      isOffline: () =>
        typeof navigator !== "undefined" && navigator.onLine === false,
    },
  );
  sessionRef = session;

  const nicknamePending = ref(false);
  const nicknameError = ref("");
  const studentProfile = ref<StudentProfileResponse | null>(null);
  const studentProfilePending = ref(false);
  const studentProfileError = ref("");
  const studentProfileSavePending = ref(false);
  const studentProfileSaveError = ref("");
  let studentProfileSeq = 0;
  let lifecycleBound = false;

  function resetStudentProfileState() {
    studentProfileSeq += 1;
    studentProfile.value = null;
    studentProfilePending.value = false;
    studentProfileError.value = "";
    studentProfileSavePending.value = false;
    studentProfileSaveError.value = "";
  }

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
    state.primaryState === "authenticated" ? (state.user?.status ?? null) : null,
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

  watch(
    () => [state.primaryState, state.generation] as const,
    ([nextState]) => {
      if (nextState !== "authenticated") {
        resetStudentProfileState();
      }
    },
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
    nicknameError.value = "";
    resetStudentProfileState();
    await session.applySchoolLogin(credentials);
  }

  async function logout(): Promise<void> {
    if (state.logoutPending) return;
    nicknameError.value = "";
    resetStudentProfileState();
    await session.logout();
  }

  async function retryLogout(): Promise<void> {
    if (state.logoutPending) return;
    await session.retryRemoteLogout();
  }

  async function updateNickname(raw: string): Promise<boolean> {
    if (nicknamePending.value) return false;
    nicknameError.value = "";
    const problem = nicknameProblem(raw);
    if (problem) {
      nicknameError.value = problem;
      return false;
    }
    nicknamePending.value = true;
    try {
      await session.updateNickname(raw);
      return true;
    } catch (error) {
      nicknameError.value = authFailureMessage(
        error,
        "昵称未更新，请稍后重试。",
      );
      return false;
    } finally {
      nicknamePending.value = false;
    }
  }

  function clearNicknameError(): void {
    nicknameError.value = "";
  }

  async function loadStudentProfile(): Promise<StudentProfileResponse | null> {
    if (state.primaryState !== "authenticated") return null;
    const seq = ++studentProfileSeq;
    const gen = state.generation;
    studentProfilePending.value = true;
    studentProfileError.value = "";
    try {
      const data = await runtime.api.studentProfile().promise;
      if (
        seq !== studentProfileSeq ||
        gen !== state.generation ||
        state.primaryState !== "authenticated"
      ) {
        return null;
      }
      studentProfile.value = data;
      return data;
    } catch (error) {
      if (
        seq === studentProfileSeq &&
        gen === state.generation &&
        state.primaryState === "authenticated"
      ) {
        studentProfileError.value = authFailureMessage(
          error,
          "学生资料暂时无法读取，请稍后重试。",
        );
      }
      return null;
    } finally {
      if (seq === studentProfileSeq) {
        studentProfilePending.value = false;
      }
    }
  }

  async function updateStudentProfile(
    body: UpdateStudentProfileRequest,
  ): Promise<boolean> {
    if (
      state.primaryState !== "authenticated" ||
      studentProfileSavePending.value
    ) {
      return false;
    }
    const seq = ++studentProfileSeq;
    const gen = state.generation;
    studentProfileSavePending.value = true;
    studentProfileSaveError.value = "";
    try {
      const updated = await runtime.api.updateStudentProfile(body).promise;
      if (
        seq !== studentProfileSeq ||
        gen !== state.generation ||
        state.primaryState !== "authenticated"
      ) {
        return false;
      }
      studentProfile.value = updated;
      studentProfileError.value = "";
      return true;
    } catch (error) {
      if (
        seq === studentProfileSeq &&
        gen === state.generation &&
        state.primaryState === "authenticated"
      ) {
        studentProfileSaveError.value = authFailureMessage(
          error,
          "个人资料保存失败，请稍后重试。",
        );
      }
      return false;
    } finally {
      if (seq === studentProfileSeq) {
        studentProfileSavePending.value = false;
      }
    }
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
    nickname,
    accountStatus,
    campusStatus,
    teamingAvailable,
    nicknamePending,
    nicknameError,
    studentProfile,
    studentProfilePending,
    studentProfileError,
    studentProfileSavePending,
    studentProfileSaveError,
    restore,
    resumeRestore,
    bindLifecycleListeners,
    reloadProfile: () => session.reloadProfile(),
    applySchoolLogin,
    logout,
    retryLogout,
    updateNickname,
    clearNicknameError,
    loadStudentProfile,
    updateStudentProfile,
    expireIfNeeded: () => session.expireIfNeeded(),
  };
});
