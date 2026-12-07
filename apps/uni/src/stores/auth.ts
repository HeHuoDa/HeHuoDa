import type {
  CredentialResponse,
  H5CredentialResponse,
  StudentProfileResponse,
  UpdateStudentProfileRequest,
} from "@hehuoda/api-types";
import { defineStore } from "pinia";
import { computed, reactive, ref, watch } from "vue";
import { authApi } from "../api/auth.ts";
import { bindAuthSession } from "../api/client.ts";
import {
  authFailureMessage,
  createAuthSession,
  initialAuthState,
  nicknameProblem,
} from "../auth/auth-session.ts";
import { platformAuthStorage } from "../auth/platform-storage.ts";
import { useNetworkStore } from "./network.ts";
import { useSessionStore } from "./session.ts";

const platformFlags = { h5: false };
// #ifdef H5
platformFlags.h5 = true;
// #endif

function isH5Runtime(): boolean {
  try {
    const name = (
      uni.getSystemInfoSync() as { uniPlatform?: unknown } | undefined
    )?.uniPlatform;
    if (typeof name === "string" && name && name !== "web") return false;
  } catch {
    /* 忽略未注入 uni 的测试环境 */
  }
  return platformFlags.h5;
}

/**
 * 平台认证状态（Pinia 外壳）。
 *
 * 与业务演示会话完全独立：这里只保存真实账号、内存访问凭据与可用能力，
 * 校园密码、验证码、事务持有凭据与演示学籍都不会写入；退出或 401 时不清空临时收藏。
 */
export const useAuthStore = defineStore("platform-auth", () => {
  const h5 = isH5Runtime();
  const state = reactive(initialAuthState());
  const storage = platformAuthStorage();
  const network = useNetworkStore();
  const session = createAuthSession(state, authApi, storage, Date.now, {
    h5,
    // 只有明确无网才跳过冷启动刷新；未知网络按在线处理。
    isOffline: () => network.status === "offline",
  });
  // 认证客户端只读取这里的能力：页面与演示 store 都不直接拼接凭据。
  bindAuthSession({
    accessToken: session.accessToken,
    refresh: session.refresh,
    generation: () => state.generation,
  });

  const logoutPending = ref(false);
  const logoutNotice = ref("");
  const logoutRemoteUnconfirmed = ref(false);
  const nicknamePending = ref(false);
  const nicknameError = ref("");
  const studentProfile = ref<StudentProfileResponse | null>(null);
  const studentProfilePending = ref(false);
  const studentProfileError = ref("");
  const studentProfileSavePending = ref(false);
  const studentProfileSaveError = ref("");
  let studentProfileSeq = 0;

  function resetStudentProfileState() {
    studentProfileSeq += 1;
    studentProfile.value = null;
    studentProfilePending.value = false;
    studentProfileError.value = "";
    studentProfileSavePending.value = false;
    studentProfileSaveError.value = "";
  }

  const authenticated = computed(() => state.phase === "authenticated");
  const restoring = computed(() => state.phase === "authenticating");
  const nickname = computed(() => state.user?.nickname ?? "");
  const accountStatus = computed(() => state.user?.status ?? null);
  const campusStatus = computed(() => state.campus?.status ?? null);
  const teamingAvailable = computed(() => state.availability?.teaming === true);

  // 真实昵称同步给业务会话：不触碰临时收藏。
  const business = useSessionStore();
  watch(
    () => state.user?.nickname ?? null,
    (value) => business.setAccountNickname(value),
    { immediate: true },
  );
  watch(
    () => [state.phase, state.generation] as const,
    ([phase]) => {
      if (phase !== "authenticated") {
        resetStudentProfileState();
      }
    },
  );

  async function applySchoolLogin(
    credentials: CredentialResponse | H5CredentialResponse,
  ): Promise<void> {
    logoutNotice.value = "";
    logoutRemoteUnconfirmed.value = false;
    nicknameError.value = "";
    resetStudentProfileState();
    await session.applySchoolLogin(credentials);
  }

  /**
   * 冷启动恢复：H5 经多标签协调尝试静默 Cookie 恢复；失败平滑回到游客，不清空收藏。
   *
   * 非 H5 分支先等首次网络探测结算，避免 `uni.getNetworkType` 还在回调途中
   * 就把「明确断网」当成「未知 → 在线」，从而发出必然失败的刷新请求并清掉
   * Keystore 里仍然有效的刷新凭据。H5 的凭据在服务端 Cookie 里，不受影响。
   */
  async function restore(): Promise<void> {
    if (!h5) await network.ensureReady();
    await session.restore();
    if (state.phase === "authenticated") {
      logoutNotice.value = "";
      logoutRemoteUnconfirmed.value = false;
    }
  }

  /**
   * 补做被离线跳过的冷启动恢复。
   *
   * 由 `App.vue` 在联网恢复与回前台时调用；只在“明确离线跳过且仍未登录”时生效，
   * 因此不会重复刷新已就绪的会话。
   */
  async function resumeRestore(): Promise<void> {
    if (!state.pendingRestore) return;
    await session.resumePendingRestore();
    if (state.phase === "authenticated") {
      logoutNotice.value = "";
      logoutRemoteUnconfirmed.value = false;
    }
  }

  async function logout(): Promise<void> {
    if (logoutPending.value) return;
    const wasAuthenticated = state.phase === "authenticated";
    logoutPending.value = true;
    logoutNotice.value = "";
    logoutRemoteUnconfirmed.value = false;
    nicknameError.value = "";
    resetStudentProfileState();
    try {
      const result = await session.logout();
      logoutNotice.value = result.message;
      logoutRemoteUnconfirmed.value =
        h5 && wasAuthenticated && !result.remoteRevoked;
    } finally {
      logoutPending.value = false;
    }
  }

  async function retryLogout(): Promise<void> {
    if (logoutPending.value) return;
    logoutPending.value = true;
    try {
      const result = await session.retryRemoteLogout();
      logoutNotice.value = result.message;
      logoutRemoteUnconfirmed.value = h5 && !result.remoteRevoked;
    } finally {
      logoutPending.value = false;
    }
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
    if (state.phase !== "authenticated") return null;
    const seq = ++studentProfileSeq;
    const gen = state.generation;
    studentProfilePending.value = true;
    studentProfileError.value = "";
    try {
      const data = await authApi.studentProfile().promise;
      if (
        seq !== studentProfileSeq ||
        gen !== state.generation ||
        state.phase !== "authenticated"
      ) {
        return null;
      }
      studentProfile.value = data;
      return data;
    } catch (error) {
      if (
        seq === studentProfileSeq &&
        gen === state.generation &&
        state.phase === "authenticated"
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
    if (state.phase !== "authenticated" || studentProfileSavePending.value) {
      return false;
    }
    const seq = ++studentProfileSeq;
    const gen = state.generation;
    studentProfileSavePending.value = true;
    studentProfileSaveError.value = "";
    try {
      const updated = await authApi.updateStudentProfile(body).promise;
      if (
        seq !== studentProfileSeq ||
        gen !== state.generation ||
        state.phase !== "authenticated"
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
        state.phase === "authenticated"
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

  function clearStudentProfileSaveError(): void {
    studentProfileSaveError.value = "";
  }

  /** 回到前台或冷启动后检查本地会话绝对到期时间。 */
  function expireIfNeeded(): boolean {
    return session.expireIfNeeded();
  }

  return {
    phase: computed(() => state.phase),
    user: computed(() => state.user),
    campus: computed(() => state.campus),
    availability: computed(() => state.availability),
    sessionExpiresAt: computed(() => state.sessionExpiresAt),
    generation: computed(() => state.generation),
    errorMessage: computed(() => state.errorMessage),
    profileError: computed(() => state.profileError),
    /** 安全存储不可用：本次仍可登录，但重启后需要重新登录。 */
    storageDegraded: computed(() => state.storageDegraded),
    storageErrorCode: computed(() => state.storageErrorCode),
    /** 冷启动明确离线，凭据已保留待恢复。 */
    pendingRestore: computed(() => state.pendingRestore),
    authenticated,
    restoring,
    nickname,
    accountStatus,
    campusStatus,
    teamingAvailable,
    logoutPending,
    logoutNotice,
    logoutRemoteUnconfirmed,
    nicknamePending,
    nicknameError,
    studentProfile,
    studentProfilePending,
    studentProfileError,
    studentProfileSavePending,
    studentProfileSaveError,
    applySchoolLogin,
    restore,
    resumeRestore,
    reloadProfile: session.reloadProfile,
    loadStudentProfile,
    updateStudentProfile,
    clearStudentProfileSaveError,
    logout,
    retryLogout,
    updateNickname,
    clearNicknameError,
    expireIfNeeded,
    hasStoredSession: () => session.hasStoredSession(),
  };
});
