<script setup lang="ts">
import { computed, useTemplateRef, watch } from "vue";
import { useRouter } from "vue-router";
import { RefreshCw, ShieldAlert, ShieldCheck, UserRound } from "@lucide/vue";
import { closeModalDialog, openModalDialog } from "../auth/ui-helpers";
import { useAuthStore } from "../stores/auth";

const router = useRouter();
const auth = useAuthStore();

const logoutDialog = useTemplateRef<HTMLDialogElement>("logoutDialog");

const campusBadge = computed(() => {
  if (auth.campusStatus === "valid") {
    return { label: "校园身份已验证", tone: "brand" };
  }
  if (auth.campusStatus === "expired") {
    return { label: "校园身份已过期", tone: "warning" };
  }
  if (auth.campusStatus === "revoked") {
    return { label: "校园身份已撤销", tone: "danger" };
  }
  if (auth.campusStatus === "unverified") {
    return { label: "校园身份未认证", tone: "warning" };
  }
  return { label: "学校账号已登录", tone: "brand" };
});

const waitingInfo = computed(() => {
  switch (auth.waitingReason) {
    case "offline":
      return {
        badge: "离线待恢复",
        title: "当前处于离线状态",
        desc: "已安全保留本地登录凭据，恢复联网后将自动或手动恢复登录；仍可正常浏览公开比赛。",
      };
    case "storage":
      return {
        badge: "安全存储暂障",
        title: "本地安全存储暂时不可用",
        desc: "原加密凭据已保留，未清除；请稍后重试恢复，或重新使用学校账号登录。",
      };
    case "rate_limit":
      return {
        badge: "请求限流等待中",
        title: "登录刷新请求过于频繁",
        desc:
          auth.retryAfterSeconds !== null
            ? `请 ${auth.retryAfterSeconds} 秒后再重试恢复；期间仍可正常浏览公开比赛。`
            : "请稍后再重试恢复；期间仍可正常浏览公开比赛。",
      };
    default:
      return {
        badge: "服务暂不可用",
        title: "登录服务暂时不可用",
        desc: "已保留本地登录凭据，服务恢复后可点击重试恢复。",
      };
  }
});

const guestInfo = computed(() => {
  switch (auth.guestReason) {
    case "logged_out":
      return {
        badge: "已退出登录",
        title: "游客浏览",
        desc: "你已退出学校账号；可随时重新使用四川农业大学统一身份认证登录。",
      };
    case "expired":
    case "relogin_required":
    case "restricted":
    case "unknown_refresh":
    case "pending_rotation":
      return {
        badge: "需要重新登录",
        title: "登录状态需要重新验证",
        desc: auth.errorMessage || "请重新使用四川农业大学统一身份认证登录。",
      };
    default:
      return {
        badge: "游客浏览 · 未登录",
        title: "欢迎来到禾伙搭",
        desc: "无需登录即可浏览公开比赛；使用川农统一身份认证登录后可确认校园身份与账号状态。",
      };
  }
});

function openLogoutConfirm() {
  openModalDialog(logoutDialog.value);
}

function closeLogoutConfirm() {
  if (auth.logoutPending) return;
  closeModalDialog(logoutDialog.value);
}

async function confirmLogout() {
  if (auth.logoutPending) return;
  await auth.logout();
  closeModalDialog(logoutDialog.value);
}

watch(
  () => [auth.authenticated, auth.generation] as const,
  ([authed]) => {
    if (!authed) {
      closeModalDialog(logoutDialog.value);
    }
  },
  { immediate: true },
);
</script>

<template>
  <main class="hhr-profile-shell">
    <div
      v-if="auth.logoutNotice"
      class="hhr-feedback"
      :class="{
        'hhr-feedback--error': auth.logoutCleanupUnconfirmed,
        'hhr-feedback--warning':
          !auth.logoutCleanupUnconfirmed && auth.logoutRemoteUnconfirmed,
      }"
      :role="
        auth.logoutCleanupUnconfirmed || auth.logoutRemoteUnconfirmed
          ? 'alert'
          : 'status'
      "
    >
      <span>{{ auth.logoutNotice }}</span>
      <button
        v-if="auth.isH5 && auth.logoutRemoteUnconfirmed"
        type="button"
        class="hhr-btn hhr-btn--soft hhr-btn--compact"
        :disabled="auth.logoutPending"
        @click="auth.retryLogout()"
      >
        重试撤销远端会话
      </button>
    </div>

    <!-- 状态 1：restoring（绝不显示游客说明或旧账号信息） -->
    <section
      v-if="auth.restoring"
      class="hhr-profile-card"
      aria-label="正在恢复登录状态"
      role="status"
      aria-live="polite"
    >
      <div class="hhr-profile-identity">
        <div class="hhr-profile-avatar" aria-hidden="true">
          <RefreshCw :size="22" />
        </div>
        <div class="hhr-profile-identity__body">
          <h1 class="hhr-profile-name">正在恢复学校登录…</h1>
          <span class="hhr-status-pill">正在核验本地与服务端会话</span>
          <p class="hhr-card-intro">
            请稍候，正在确认当前登录状态；你也可以先返回首页浏览公开比赛。
          </p>
        </div>
      </div>
      <RouterLink to="/" class="hhr-btn hhr-btn--soft hhr-btn--full">
        继续浏览公开比赛
      </RouterLink>
    </section>

    <!-- 状态 2：waiting（离线 / 存储暂障 / 限流 / 服务不可用） -->
    <section
      v-else-if="auth.waiting"
      class="hhr-profile-card"
      aria-label="暂时无法恢复登录"
    >
      <div class="hhr-profile-identity">
        <div class="hhr-profile-avatar" aria-hidden="true">
          <ShieldAlert :size="22" />
        </div>
        <div class="hhr-profile-identity__body">
          <span class="hhr-status-pill hhr-status-pill--warning">{{
            waitingInfo.badge
          }}</span>
          <h1 class="hhr-profile-name">{{ waitingInfo.title }}</h1>
          <p class="hhr-card-intro">{{ waitingInfo.desc }}</p>
        </div>
      </div>

      <div class="hhr-actions-row">
        <button
          type="button"
          class="hhr-btn hhr-btn--primary"
          @click="auth.resumeRestore()"
        >
          重试恢复登录
        </button>
        <RouterLink to="/login" class="hhr-btn hhr-btn--secondary">
          重新登录
        </RouterLink>
        <button
          type="button"
          class="hhr-btn hhr-btn--soft"
          :disabled="auth.logoutPending"
          @click="auth.logout()"
        >
          清除本地状态
        </button>
      </div>
    </section>

    <!-- 状态 3：authenticated（服务端已确认身份） -->
    <template v-else-if="auth.authenticated">
      <section class="hhr-profile-card" aria-label="学校账号资料">
        <div class="hhr-profile-identity">
          <div class="hhr-profile-avatar" aria-hidden="true">
            <ShieldCheck :size="22" />
          </div>
          <div class="hhr-profile-identity__body">
            <h1 class="hhr-profile-name">
              {{ auth.nickname || "禾伙搭用户" }}
            </h1>
            <span
              class="hhr-status-pill"
              :class="`hhr-status-pill--${campusBadge.tone}`"
              >{{ campusBadge.label }}</span
            >
            <span
              v-if="auth.campus?.maskedAccountNumber"
              class="hhr-card-intro"
            >
              校园账号 {{ auth.campus.maskedAccountNumber }}
            </span>
          </div>
        </div>

        <div
          v-if="auth.storageDegraded"
          class="hhr-feedback hhr-feedback--warning"
          role="status"
          aria-live="polite"
        >
          <span>
            当前设备安全存储不可用（{{
              auth.storageErrorCode ?? "STORAGE_IO_FAILED"
            }}），本次登录仅在内存保留；重启应用后需要重新登录。
          </span>
        </div>

        <div
          v-if="auth.profileError"
          class="hhr-feedback hhr-feedback--error"
          role="alert"
        >
          <span>{{ auth.profileError }}</span>
          <button
            type="button"
            class="hhr-btn hhr-btn--soft hhr-btn--compact"
            @click="auth.reloadProfile()"
          >
            重新读取账号资料
          </button>
        </div>

        <div class="hhr-meta-grid">
          <div class="hhr-meta-row">
            <span class="hhr-meta-row__label">认证状态</span>
            <span class="hhr-meta-row__value">{{ campusBadge.label }}</span>
          </div>
          <div v-if="auth.campus?.validUntil" class="hhr-meta-row">
            <span class="hhr-meta-row__label">认证有效期至</span>
            <span class="hhr-meta-row__value">{{
              auth.campus.validUntil.slice(0, 10)
            }}</span>
          </div>
        </div>

        <div class="hhr-actions-row">
          <button
            type="button"
            class="hhr-btn hhr-btn--danger"
            :disabled="auth.logoutPending"
            @click="openLogoutConfirm"
          >
            退出登录
          </button>
        </div>
      </section>
    </template>

    <!-- 状态 4：guest（区分首次游客与需重登） -->
    <section v-else class="hhr-profile-card" aria-label="游客浏览与登录入口">
      <div class="hhr-profile-identity">
        <div class="hhr-profile-avatar" aria-hidden="true">
          <UserRound :size="22" />
        </div>
        <div class="hhr-profile-identity__body">
          <span
            class="hhr-status-pill"
            :class="
              auth.guestReason !== 'initial' &&
              auth.guestReason !== 'logged_out'
                ? 'hhr-status-pill--danger'
                : ''
            "
            >{{ guestInfo.badge }}</span
          >
          <h1 class="hhr-profile-name">{{ guestInfo.title }}</h1>
          <p class="hhr-card-intro">{{ guestInfo.desc }}</p>
        </div>
      </div>

      <div class="hhr-actions-row">
        <button
          type="button"
          class="hhr-btn hhr-btn--primary"
          @click="router.push('/login')"
        >
          使用学校账号登录
        </button>
        <RouterLink to="/campus" class="hhr-btn hhr-btn--secondary">
          统一身份认证入口
        </RouterLink>
      </div>
    </section>

    <dialog
      ref="logoutDialog"
      class="hhr-dialog"
      aria-labelledby="logout-dialog-title"
    >
      <div class="hhr-dialog__head">
        <h2 id="logout-dialog-title" class="hhr-dialog__title">确认退出登录</h2>
      </div>
      <p class="hhr-card-intro">
        退出后将立即清除本地登录凭据并请求撤销当前服务端会话。
      </p>
      <div class="hhr-actions-row hhr-actions-row--spaced">
        <button
          type="button"
          class="hhr-btn hhr-btn--soft"
          autofocus
          :disabled="auth.logoutPending"
          @click="closeLogoutConfirm"
        >
          取消
        </button>
        <button
          type="button"
          class="hhr-btn hhr-btn--danger"
          :disabled="auth.logoutPending"
          @click="confirmLogout"
        >
          {{ auth.logoutPending ? "正在退出…" : "确认退出" }}
        </button>
      </div>
    </dialog>
  </main>
</template>
