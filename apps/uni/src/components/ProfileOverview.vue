<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import { onPageHide, onUnload } from "@dcloudio/uni-app";
import {
  campusOptions,
  profileSkills,
  validateProfile,
  type DemoProfile,
} from "@hehuoda/client-domain/profile";
import { colleges } from "@hehuoda/client-domain/colleges";
import { nicknameProblem } from "../auth/auth-session";
import { beijingTime } from "../campus/presentation";
import { useAuthStore } from "../stores/auth";
import { useSessionStore } from "../stores/session";
import { useDraftForm } from "../forms/use-draft-form";
import { openPage } from "../navigation/navigate";
import AppIcon from "./AppIcon.vue";
import FormInput from "./FormInput.vue";
import FormPicker from "./FormPicker.vue";
import FormDialog from "./FormDialog.vue";
import FormButton from "./FormButton.vue";
import {
  countFilledStudentFields,
  maskStudentNumber,
  resolveStudentAuthBadge,
  resolveSupplementaryBadge,
  type OverviewBadge,
} from "./profile-overview-model";

/**
 * 个人中心资料卡与入口列表。
 *
 * 账号级操作（登录、改昵称、退出）都在资料卡内就地完成，不再挂头像下拉；
 * 收藏数量由「我的收藏」行承接，避免同一数字在页面上出现两次。
 */
const auth = useAuthStore();
const session = useSessionStore();
const feedback = ref("");
const focusField = ref("");
const {
  opened,
  draft,
  errors,
  firstError,
  submitting,
  submitError,
  begin,
  cancel,
  submit,
} = useDraftForm<DemoProfile>({
  read: () => session.profile,
  clone: (value) => ({ ...value }),
  validate: validateProfile,
  save: session.saveProfile,
});

const nicknameOpened = ref(false);
const nicknameDraft = ref("");
const nicknameLocalError = ref("");
const nicknameFocus = ref(false);
const settingsOpened = ref(false);
const logoutConfirming = ref(false);

const displayNickname = computed(() =>
  auth.authenticated ? auth.nickname || "禾伙搭用户" : session.profile.nickname,
);
const headingDisplayName = computed(() =>
  auth.restoring ? "正在恢复登录…" : displayNickname.value,
);
const accountStatusBadge = computed<OverviewBadge>(() => {
  if (auth.restoring) {
    return { label: "正在恢复学校登录…", tone: "muted", icon: "loading" };
  }
  if (!auth.authenticated) {
    return {
      label: "游客浏览 · 未登录学校账号",
      tone: "muted",
      icon: "alert",
    };
  }
  if (!auth.campus) {
    return auth.profileError
      ? { label: "认证状态读取失败", tone: "danger", icon: "alert" }
      : { label: "正在读取认证状态…", tone: "muted", icon: "loading" };
  }
  if (auth.campusStatus === "valid") {
    return { label: "校园身份已验证", tone: "brand", icon: "check" };
  }
  if (auth.campusStatus === "expired") {
    return { label: "校园身份已过期", tone: "warning", icon: "clock" };
  }
  if (auth.campusStatus === "revoked") {
    return { label: "校园身份已撤销", tone: "danger", icon: "alert" };
  }
  if (auth.campusStatus === "unverified") {
    return { label: "校园身份未认证", tone: "warning", icon: "alert" };
  }
  return { label: "学校账号已登录", tone: "brand", icon: "check" };
});
const campusValidUntilText = computed(() => {
  if (!auth.authenticated || !auth.campus?.validUntil) return "";
  return beijingTime(auth.campus.validUntil);
});
const campusValidityLine = computed(() => {
  if (!auth.authenticated) return "";
  if (campusValidUntilText.value && campusValidUntilText.value !== "—") {
    return auth.campusStatus === "expired"
      ? `认证有效期：${campusValidUntilText.value}（已过期）`
      : `认证有效期：${campusValidUntilText.value}`;
  }
  if (!auth.campus) {
    return auth.profileError
      ? "认证有效期：暂未获取到"
      : "认证有效期：正在读取…";
  }
  if (auth.campusStatus === "unverified") return "认证有效期：尚未完成校园认证";
  if (auth.campusStatus === "expired") return "认证有效期：已过期，请重新认证";
  if (auth.campusStatus === "revoked") return "认证有效期：已撤销";
  return "认证有效期：暂无";
});

const collegeName = computed(
  () =>
    colleges.find((c) => c.id === session.profile.collegeId)?.name ??
    "学院待选择",
);
const campusChoices = campusOptions.map((value) => ({ value, label: value }));
const collegeChoices = colleges.map((c) => ({ value: c.id, label: c.name }));
const studentCollegeChoices = [
  { value: "", label: "暂不填写（清空）" },
  ...collegeChoices,
];
const studentEditorOpened = ref(false);
const studentDraft = ref({
  collegeId: "",
  major: "",
  className: "",
});
const studentFieldErrors = ref<{ major?: string; className?: string }>({});
const studentFocusField = ref<"" | "collegeId" | "major" | "className">("");

const accountNumberVisible = ref(false);
const campusProfile = computed(
  () => auth.studentProfile?.campusProfile ?? null,
);
const editableStudentProfile = computed(
  () => auth.studentProfile?.editableProfile ?? null,
);
const maskedStudentNumber = computed(() =>
  maskStudentNumber(campusProfile.value?.accountNumber),
);
const canRevealStudentNumber = computed(
  () =>
    auth.authenticated &&
    typeof campusProfile.value?.accountNumber === "string" &&
    campusProfile.value.accountNumber.trim().length > 0,
);
const studentCollegeLabel = computed(() => {
  const id = editableStudentProfile.value?.collegeId;
  if (!id) return "未填写";
  return colleges.find((c) => c.id === id)?.name ?? id;
});
const enrollmentYearLabel = computed(() => {
  const year = campusProfile.value?.enrollmentYear;
  return typeof year === "number" ? `${year} 级` : "未识别";
});
const filledFieldCount = computed(() =>
  countFilledStudentFields(editableStudentProfile.value),
);
const supplementaryCompleted = computed(
  () => Boolean(auth.studentProfile) && filledFieldCount.value >= 3,
);
const supplementaryProgressPercent = computed(
  () => `${Math.round((filledFieldCount.value / 3) * 100)}%`,
);
const studentAuthBadge = computed(() =>
  resolveStudentAuthBadge({
    pending: auth.studentProfilePending,
    hasData: Boolean(auth.studentProfile),
    hasError: Boolean(auth.studentProfileError),
    campusStatus: auth.campusStatus,
    campusUnavailable: Boolean(auth.studentProfile?.campusProfileUnavailable),
  }),
);
const supplementaryBadge = computed(() =>
  resolveSupplementaryBadge({
    pending: auth.studentProfilePending,
    hasData: Boolean(auth.studentProfile),
    hasError: Boolean(auth.studentProfileError),
    filledCount: filledFieldCount.value,
  }),
);
const supplementaryRows = computed<
  {
    key: "collegeId" | "major" | "className";
    label: string;
    value: string;
    filled: boolean;
  }[]
>(() => {
  const collegeId = editableStudentProfile.value?.collegeId?.trim() ?? "";
  const major = editableStudentProfile.value?.major?.trim() ?? "";
  const className = editableStudentProfile.value?.className?.trim() ?? "";
  return [
    {
      key: "collegeId",
      label: "学院",
      value: collegeId ? studentCollegeLabel.value : "未填写",
      filled: Boolean(collegeId),
    },
    {
      key: "major",
      label: "专业",
      value: major || "未填写",
      filled: Boolean(major),
    },
    {
      key: "className",
      label: "班级",
      value: className || "未填写",
      filled: Boolean(className),
    },
  ];
});
const fields: {
  key: "major" | "grade" | "skills";
  label: string;
  max: number;
  hint?: string;
}[] = [
  { key: "major", label: "专业", max: 60 },
  {
    key: "grade",
    label: "入学年级",
    max: 4,
    hint: "四位年份，例如 2024；自填，不代表学籍认证。",
  },
  {
    key: "skills",
    label: "技能（选填）",
    max: 168,
    hint: "用顿号或逗号分隔，最多 8 项，每项 20 字。",
  },
];

/** 常用功能列表：通知当前仅展示「即将开放」占位，不可点击或键盘跳转。 */
const links: {
  key: "favorites" | "notifications" | "about";
  label: string;
  icon: "star" | "bell" | "leaf";
  enabled: boolean;
  value: () => string;
  action?: () => void;
}[] = [
  {
    key: "favorites",
    label: "我的收藏",
    icon: "star",
    enabled: true,
    value: () => `${session.favoriteCount} 项`,
    action: () => openEntry("favorites", "暂时无法打开收藏页，请重试。"),
  },
  {
    key: "notifications",
    label: "站内通知",
    icon: "bell",
    enabled: false,
    value: () => "即将开放",
  },
  {
    key: "about",
    label: "关于我们",
    icon: "leaf",
    enabled: true,
    value: () => "",
    action: () => openEntry("about", "暂时无法打开关于页面，请重试。"),
  },
];

/**
 * 整行入口跳转。失败时把可重试提示写进同一块反馈区，
 * 成功时清掉上一次的失败提示，避免旧文案留在页面上。
 */
function openEntry(
  name: "favorites" | "notifications" | "about",
  failure: string,
) {
  feedback.value = "";
  openPage(
    name,
    undefined,
    () => {
      feedback.value = failure;
    },
    () => {
      feedback.value = "";
    },
  );
}

/**
 * 整行入口的键盘激活：H5 与 App-Plus 都用可聚焦 view 承担按钮角色，
 * Enter 与 Space 走与点击相同的动作，并阻止 Space 滚动页面。
 */
function entryKeydown(
  event: { key: string; repeat?: boolean; preventDefault: () => void },
  action: () => void,
) {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  if (event.repeat) return;
  action();
}

function openLogin() {
  feedback.value = "";
  openPage("login", undefined, () => {
    feedback.value = "暂时无法打开登录页，请重试。";
  });
}

async function openNicknameEditor() {
  if (!auth.authenticated) return;
  feedback.value = "";
  nicknameDraft.value = auth.nickname;
  nicknameLocalError.value = "";
  nicknameOpened.value = true;
  nicknameFocus.value = false;
  await nextTick();
  if (nicknameOpened.value) nicknameFocus.value = true;
}

function closeNicknameEditor() {
  nicknameOpened.value = false;
  nicknameLocalError.value = "";
  nicknameFocus.value = false;
}

async function saveNickname() {
  if (auth.nicknamePending) return;
  const problem = nicknameProblem(nicknameDraft.value);
  if (problem) {
    nicknameLocalError.value = problem;
    return;
  }
  nicknameLocalError.value = "";
  const ok = await auth.updateNickname(nicknameDraft.value);
  if (ok) {
    closeNicknameEditor();
    feedback.value = "账号昵称已更新。";
  }
}

async function edit() {
  feedback.value = "";
  focusField.value = "";
  begin();
  await nextTick();
  if (opened.value) focusField.value = "major";
}

async function save() {
  focusField.value = "";
  if (submit()) {
    feedback.value =
      "示例资料已更新，仅保留在当前会话内；未保存到服务器，刷新恢复初始示例。";
    return;
  }
  await nextTick();
  if (opened.value) focusField.value = firstError.value;
}

function ensureStudentProfileLoaded() {
  if (
    auth.authenticated &&
    !auth.studentProfile &&
    !auth.studentProfilePending
  ) {
    void auth.loadStudentProfile();
  }
}

function toggleAccountNumber() {
  if (!canRevealStudentNumber.value) {
    accountNumberVisible.value = false;
    return;
  }
  accountNumberVisible.value = !accountNumberVisible.value;
}

function resetAccountNumberVisible() {
  accountNumberVisible.value = false;
}

async function openStudentEditor(
  focusTarget: "collegeId" | "major" | "className" = "collegeId",
) {
  if (!auth.authenticated || !auth.studentProfile) return;
  feedback.value = "";
  auth.clearStudentProfileSaveError();
  studentFieldErrors.value = {};
  studentDraft.value = {
    collegeId: editableStudentProfile.value?.collegeId ?? "",
    major: editableStudentProfile.value?.major ?? "",
    className: editableStudentProfile.value?.className ?? "",
  };
  studentEditorOpened.value = true;
  studentFocusField.value = "";
  await nextTick();
  if (studentEditorOpened.value) studentFocusField.value = focusTarget;
}

function closeStudentEditor() {
  studentEditorOpened.value = false;
  studentFieldErrors.value = {};
  studentFocusField.value = "";
  auth.clearStudentProfileSaveError();
}

async function saveStudentProfile() {
  if (auth.studentProfileSavePending) return;
  const major = studentDraft.value.major.trim();
  const className = studentDraft.value.className.trim();
  const nextErrors: { major?: string; className?: string } = {};
  if (major.length > 60) nextErrors.major = "专业名称最多 60 个字";
  if (className.length > 60) nextErrors.className = "班级名称最多 60 个字";
  studentFieldErrors.value = nextErrors;
  if (Object.keys(nextErrors).length > 0) {
    studentFocusField.value = nextErrors.major ? "major" : "className";
    return;
  }
  const ok = await auth.updateStudentProfile({
    collegeId: studentDraft.value.collegeId || null,
    major: major || null,
    className: className || null,
  });
  if (ok) {
    closeStudentEditor();
    feedback.value = "个人资料已更新。";
  }
}

function openSettings() {
  if (!auth.authenticated) return;
  feedback.value = "";
  logoutConfirming.value = false;
  settingsOpened.value = true;
}

function closeSettings() {
  if (auth.logoutPending) return;
  settingsOpened.value = false;
  logoutConfirming.value = false;
}

function requestLogoutConfirm() {
  if (auth.logoutPending) return;
  logoutConfirming.value = true;
}

function cancelLogoutConfirm() {
  if (auth.logoutPending) return;
  logoutConfirming.value = false;
}

async function confirmLogout() {
  if (auth.logoutPending) return;
  await auth.logout();
  if (!auth.authenticated) {
    settingsOpened.value = false;
    logoutConfirming.value = false;
  }
}

const unregister = session.registerReset("profile-editor", () => {
  cancel();
  closeNicknameEditor();
  closeSettings();
  closeStudentEditor();
  resetAccountNumberVisible();
  feedback.value = "会话已重置，示例资料回到初始状态。";
});

watch(
  () => session.profile,
  () => {
    if (!submitting.value) cancel();
  },
);
watch(
  () => [auth.authenticated, auth.generation, auth.user?.id] as const,
  ([authed]) => {
    resetAccountNumberVisible();
    if (!authed) {
      closeNicknameEditor();
      settingsOpened.value = false;
      logoutConfirming.value = false;
      closeStudentEditor();
    } else {
      ensureStudentProfileLoaded();
    }
  },
);
watch(
  () => campusProfile.value?.accountNumber,
  () => {
    resetAccountNumberVisible();
  },
);
onMounted(() => {
  ensureStudentProfileLoaded();
});
onPageHide(resetAccountNumberVisible);
onUnload(resetAccountNumberVisible);
onBeforeUnmount(() => {
  resetAccountNumberVisible();
  unregister();
});
</script>

<template>
  <view class="profile-page">
    <view class="profile-heading">
      <text class="profile-eyebrow">A LITTLE SPACE FOR YOU</text>
      <text class="profile-title" role="heading" aria-level="1"
        >你好，欢迎回来</text
      >
      <text class="profile-subtitle">发现比赛，遇见志同道合的伙伴</text>
    </view>

    <view v-if="feedback" role="status" class="hhr-notice mb-3">{{
      feedback
    }}</view>

    <view
      v-if="auth.logoutNotice || auth.errorMessage"
      :role="
        auth.logoutRemoteUnconfirmed || auth.errorMessage ? 'alert' : 'status'
      "
      class="hhr-notice mb-3 profile-auth-banner"
    >
      <text class="block">{{ auth.logoutNotice || auth.errorMessage }}</text>
      <FormButton
        v-if="auth.logoutRemoteUnconfirmed"
        class="profile-banner-action"
        variant="secondary"
        :loading="auth.logoutPending"
        :disabled="auth.logoutPending"
        @click="auth.retryLogout()"
        >重试撤销远端会话</FormButton
      >
    </view>

    <view
      class="profile-panel"
      role="region"
      :aria-label="auth.authenticated ? '学校账号资料' : '游客示例资料'"
    >
      <view class="profile-identity">
        <view class="profile-avatar" aria-hidden="true">禾</view>
        <view class="profile-identity-text">
          <text class="profile-name">{{ headingDisplayName }}</text>
          <view class="profile-status-row">
            <view
              class="profile-account-badge"
              :class="`profile-account-badge--${accountStatusBadge.tone}`"
            >
              <view
                v-if="accountStatusBadge.icon === 'loading'"
                class="profile-mini-spinner"
                aria-hidden="true"
              />
              <view
                v-else
                :class="`profile-status-icon profile-status-icon--${accountStatusBadge.icon}`"
                aria-hidden="true"
              />
              <text>{{ accountStatusBadge.label }}</text>
            </view>
          </view>
          <text
            v-if="auth.authenticated && auth.campus?.maskedAccountNumber"
            class="profile-campus-number"
            >校园账号 {{ auth.campus.maskedAccountNumber }}</text
          >
          <template v-if="!auth.authenticated && !auth.restoring">
            <text class="block mt-2 text-xs text-muted"
              >会话示例：四川农业大学 · {{ session.profile.campus }} ·
              {{ collegeName }} · {{ session.profile.grade }} 级</text
            >
            <text class="block mt-1 text-xs text-muted">{{
              session.profile.major
            }}</text>
            <view class="mt-2 flex flex-wrap gap-2">
              <text
                v-for="skill in profileSkills(session.profile.skills)"
                :key="skill"
                class="rounded-badge bg-brand-soft px-2 py-1 text-xs text-brand"
                >{{ skill }}</text
              >
              <text class="rounded-badge bg-accent-soft px-2 py-1 text-xs"
                >愿意一起学习</text
              >
            </view>
          </template>
        </view>
      </view>

      <view v-if="auth.authenticated" class="profile-validity-row">
        <view class="profile-icon-calendar" aria-hidden="true" />
        <text class="profile-validity-text">{{ campusValidityLine }}</text>
      </view>

      <view
        v-if="auth.authenticated && auth.storageDegraded"
        class="profile-sub-alert"
        role="status"
        aria-live="polite"
      >
        <text class="text-xs"
          >当前设备安全存储不可用，本次登录仅在内存保留；重启应用后需要重新登录。</text
        >
      </view>

      <view
        v-if="auth.authenticated && auth.profileError"
        class="profile-sub-alert"
        role="alert"
      >
        <text class="text-xs">{{ auth.profileError }}</text>
        <FormButton variant="soft" @click="auth.reloadProfile()"
          >重新读取账号资料</FormButton
        >
      </view>

      <view class="profile-account-actions">
        <template v-if="auth.authenticated">
          <FormButton variant="secondary" @click="openNicknameEditor">
            <AppIcon name="pencil" :size="15" />
            <text>修改昵称</text>
          </FormButton>
          <FormButton variant="soft" @click="openSettings">
            <view class="profile-icon-gear" aria-hidden="true" />
            <text>账号设置</text>
          </FormButton>
        </template>
        <template v-else>
          <FormButton :disabled="auth.restoring" @click="openLogin">{{
            auth.restoring ? "正在恢复登录…" : "使用学校账号登录"
          }}</FormButton>
          <FormButton
            variant="secondary"
            :disabled="auth.restoring"
            @click="edit"
            >编辑示例资料</FormButton
          >
        </template>
      </view>

      <text
        v-if="!auth.authenticated && !auth.restoring"
        class="profile-session-hint"
        >示例资料仅保留在本次会话，刷新或重置后恢复初始示例。</text
      >

      <text
        v-if="!auth.authenticated && !auth.restoring"
        class="block mt-3 whitespace-pre-wrap text-sm text-muted"
        >{{
          session.profile.bio || "还没有填写简介，期待和伙伴一起成长。"
        }}</text
      >
    </view>

    <view v-if="auth.authenticated" class="student-sections">
      <view class="student-card" role="region" aria-label="校园认证信息">
        <view class="student-card__head">
          <text class="student-card__title">校园认证信息</text>
          <view
            class="profile-account-badge"
            :class="`profile-account-badge--${studentAuthBadge.tone}`"
          >
            <view
              v-if="studentAuthBadge.icon === 'loading'"
              class="profile-mini-spinner"
              aria-hidden="true"
            />
            <view
              v-else
              :class="`profile-status-icon profile-status-icon--${studentAuthBadge.icon}`"
              aria-hidden="true"
            />
            <text>{{ studentAuthBadge.label }}</text>
          </view>
        </view>

        <text
          v-if="auth.studentProfilePending && !auth.studentProfile"
          role="status"
          aria-live="polite"
          class="student-state-copy"
          >正在读取学校认证资料…</text
        >
        <view
          v-else-if="auth.studentProfileError && !auth.studentProfile"
          class="profile-sub-alert"
          role="alert"
        >
          <text class="text-xs">{{ auth.studentProfileError }}</text>
          <FormButton variant="soft" @click="auth.loadStudentProfile()"
            >重新读取学生资料</FormButton
          >
        </view>
        <view v-else class="student-meta-list">
          <view class="student-meta-row">
            <view class="student-meta-key">
              <view class="student-row-icon" aria-hidden="true">
                <AppIcon name="user" :size="15" />
              </view>
              <text class="student-meta-label">姓名</text>
            </view>
            <text class="student-meta-value">{{
              campusProfile?.name || "暂无（重新认证后同步）"
            }}</text>
          </view>
          <view class="student-meta-row student-meta-row--id">
            <view class="student-meta-key">
              <view class="student-row-icon" aria-hidden="true">
                <view class="profile-icon-idcard" />
              </view>
              <text class="student-meta-label">学号</text>
            </view>
            <view class="student-id-value-group">
              <text class="student-meta-value student-meta-value--num">{{
                accountNumberVisible && canRevealStudentNumber
                  ? campusProfile?.accountNumber
                  : maskedStudentNumber
              }}</text>
              <view
                v-if="canRevealStudentNumber"
                class="student-id-toggle"
                role="button"
                tabindex="0"
                :aria-label="
                  accountNumberVisible ? '隐藏完整学号' : '查看完整学号'
                "
                :aria-pressed="accountNumberVisible"
                @click="toggleAccountNumber"
                @keydown="entryKeydown($event, toggleAccountNumber)"
              >
                <view
                  class="profile-eye"
                  :class="{ 'is-visible': accountNumberVisible }"
                  aria-hidden="true"
                >
                  <view class="profile-eye__pupil" />
                  <view class="profile-eye__slash" />
                </view>
              </view>
            </view>
          </view>
          <view class="student-meta-row">
            <view class="student-meta-key">
              <view class="student-row-icon" aria-hidden="true">
                <view class="profile-icon-cap" />
              </view>
              <text class="student-meta-label">入学年份</text>
            </view>
            <text class="student-meta-value student-meta-value--num">{{
              enrollmentYearLabel
            }}</text>
          </view>
        </view>

        <text
          v-if="auth.studentProfile?.campusProfileUnavailable"
          class="student-card__hint"
          >历史登录账号暂未记录学校身份资料，重新完成一次学校认证后将自动同步。</text
        >
        <view class="student-disclaimer-box">
          <view class="profile-icon-info" aria-hidden="true" />
          <text class="student-card__disclaimer"
            >以上信息来自四川农业大学统一身份认证，仅本人可见，不作为在读证明。</text
          >
        </view>
      </view>

      <view class="student-card" role="region" aria-label="个人补充资料">
        <view class="student-card__head">
          <text class="student-card__title">个人补充资料</text>
          <view
            class="profile-account-badge"
            :class="`profile-account-badge--${supplementaryBadge.tone}`"
          >
            <view
              v-if="supplementaryBadge.icon === 'loading'"
              class="profile-mini-spinner"
              aria-hidden="true"
            />
            <view
              v-else
              :class="`profile-status-icon profile-status-icon--${supplementaryBadge.icon}`"
              aria-hidden="true"
            />
            <text>{{ supplementaryBadge.label }}</text>
          </view>
        </view>

        <template v-if="auth.studentProfilePending && !auth.studentProfile">
          <text role="status" aria-live="polite" class="student-state-copy"
            >正在读取个人补充资料…</text
          >
          <view class="student-card__actions">
            <FormButton variant="secondary" disabled
              >待资料读取完成后可编辑</FormButton
            >
          </view>
        </template>

        <template v-else-if="auth.studentProfileError && !auth.studentProfile">
          <view class="profile-sub-alert" role="alert">
            <text class="text-xs">{{ auth.studentProfileError }}</text>
            <FormButton variant="soft" @click="auth.loadStudentProfile()"
              >重新读取学生资料</FormButton
            >
          </view>
          <view class="student-card__actions">
            <FormButton variant="secondary" disabled
              >待资料读取完成后可编辑</FormButton
            >
          </view>
        </template>

        <template v-else>
          <template v-if="!supplementaryCompleted">
            <text class="student-card__sub"
              >补充学院、专业与班级信息；与学校认证资料独立保存，下次学校认证不会覆盖。</text
            >
            <view class="student-progress">
              <view class="student-progress__head">
                <text class="student-progress__label">资料完善度</text>
                <text class="student-progress__count"
                  >{{ filledFieldCount }} / 3</text
                >
              </view>
              <view
                class="student-progress__track"
                role="progressbar"
                :aria-valuenow="filledFieldCount"
                aria-valuemin="0"
                aria-valuemax="3"
                aria-label="个人补充资料完善度"
              >
                <view
                  class="student-progress__fill"
                  :style="{ width: supplementaryProgressPercent }"
                />
              </view>
            </view>
          </template>

          <view class="student-meta-list">
            <view
              v-for="row in supplementaryRows"
              :key="row.key"
              class="student-meta-row student-meta-row--editable"
              role="button"
              tabindex="0"
              :aria-label="`编辑${row.label}，当前为${row.value}`"
              @click="openStudentEditor(row.key)"
              @keydown="entryKeydown($event, () => openStudentEditor(row.key))"
            >
              <view class="student-meta-key">
                <view class="student-row-icon" aria-hidden="true">
                  <view
                    v-if="row.key === 'collegeId'"
                    class="profile-icon-college"
                  />
                  <AppIcon
                    v-else-if="row.key === 'major'"
                    name="book"
                    :size="15"
                  />
                  <AppIcon v-else name="users" :size="15" />
                </view>
                <text class="student-meta-label">{{ row.label }}</text>
              </view>
              <view class="student-meta-editable-right">
                <text
                  class="student-meta-value"
                  :class="{ 'is-empty': !row.filled }"
                  >{{ row.value }}</text
                >
                <view class="profile-chevron" aria-hidden="true" />
              </view>
            </view>
          </view>

          <template v-if="!supplementaryCompleted">
            <view class="student-card__actions">
              <FormButton
                class="student-cta-btn"
                @click="openStudentEditor('collegeId')"
              >
                <AppIcon name="pencil" :size="15" />
                <text>完善个人资料</text>
              </FormButton>
            </view>
            <view class="student-lock-hint">
              <view class="profile-icon-lock" aria-hidden="true" />
              <text>自主填写 · 仅本人可见</text>
            </view>
          </template>
          <view v-else class="student-card__actions">
            <FormButton
              variant="secondary"
              @click="openStudentEditor('collegeId')"
              >编辑个人资料</FormButton
            >
          </view>
        </template>
      </view>
    </view>

    <view class="profile-links" role="region" aria-label="常用功能">
      <view class="profile-links__head">
        <text class="profile-links__title">常用功能</text>
      </view>
      <view
        v-for="link in links"
        :key="link.key"
        class="profile-link"
        :class="{ 'is-static': !link.enabled }"
        :role="link.enabled ? 'button' : undefined"
        :tabindex="link.enabled ? 0 : undefined"
        :aria-label="
          link.enabled
            ? link.value()
              ? `${link.label}，${link.value()}`
              : link.label
            : undefined
        "
        @click="link.enabled && link.action?.()"
        @keydown="
          link.enabled && link.action && entryKeydown($event, link.action)
        "
      >
        <view class="profile-link-icon" aria-hidden="true"
          ><AppIcon :name="link.icon" :size="18"
        /></view>
        <text class="profile-link-label">{{ link.label }}</text>
        <text
          v-if="link.value()"
          class="profile-link-value"
          :class="{ 'profile-link-badge': !link.enabled }"
          >{{ link.value() }}</text
        >
        <text v-if="link.enabled" class="profile-link-arrow" aria-hidden="true"
          >›</text
        >
      </view>
    </view>

    <view class="profile-privacy-note">
      <text v-if="auth.authenticated"
        >账号昵称、学校认证资料与个人补充资料保存于服务端且仅本人可见；临时收藏仅保存在当前运行内存中，退出或重新登录不会清除，刷新、冷启动或进程结束后清空。</text
      >
      <text v-else
        >当前为游客浏览，示例资料与临时收藏仅保存在当前运行内存中，退出或登录后不会清除临时收藏，刷新、冷启动或进程结束后清空。</text
      >
    </view>

    <FormDialog
      id="account-settings"
      :open="settingsOpened"
      title="账号设置"
      cancel-label="关闭"
      hide-save
      :saving="auth.logoutPending"
      @cancel="closeSettings"
    >
      <view class="settings-summary">
        <view class="settings-summary-row">
          <text class="settings-summary-label">当前账号</text>
          <text class="settings-summary-value">{{ displayNickname }}</text>
        </view>
        <view class="settings-summary-row">
          <text class="settings-summary-label">校园认证</text>
          <text class="settings-summary-value">{{
            accountStatusBadge.label
          }}</text>
        </view>
        <view
          v-if="auth.campus?.maskedAccountNumber"
          class="settings-summary-row"
        >
          <text class="settings-summary-label">校园账号</text>
          <text class="settings-summary-value">{{
            auth.campus.maskedAccountNumber
          }}</text>
        </view>
        <view v-if="campusValidityLine" class="settings-summary-row">
          <text class="settings-summary-label">有效期</text>
          <text class="settings-summary-value">{{
            campusValidityLine.replace(/^认证有效期：/, "")
          }}</text>
        </view>
      </view>
      <text class="settings-note"
        >退出登录将清除当前登录状态与本地认证凭据；当前运行内存中的临时收藏（{{
          session.favoriteCount
        }}
        项）不会因退出或重新登录而被清除。</text
      >
      <view class="settings-logout-zone">
        <FormButton
          v-if="!logoutConfirming"
          variant="danger"
          :disabled="auth.logoutPending"
          @click="requestLogoutConfirm"
          >退出登录</FormButton
        >
        <view
          v-else
          class="settings-confirm-box"
          role="region"
          aria-label="退出登录确认"
        >
          <text role="status" aria-live="polite" class="settings-confirm-text"
            >确认退出当前学校账号吗？退出后需要重新通过统一身份认证登录。</text
          >
          <view class="settings-confirm-actions">
            <FormButton
              variant="secondary"
              :disabled="auth.logoutPending"
              @click="cancelLogoutConfirm"
              >取消</FormButton
            >
            <FormButton
              variant="danger"
              :loading="auth.logoutPending"
              :disabled="auth.logoutPending"
              @click="confirmLogout"
              >确认退出登录</FormButton
            >
          </view>
        </view>
      </view>
    </FormDialog>

    <FormDialog
      id="nickname-editor"
      :open="nicknameOpened"
      title="修改昵称"
      save-label="保存昵称"
      :saving="auth.nicknamePending"
      :error-target="
        nicknameLocalError || auth.nicknameError ? 'account-nickname-field' : ''
      "
      @save="saveNickname"
      @cancel="closeNicknameEditor"
    >
      <text class="block mb-3 text-xs text-muted"
        >昵称须为 1–20 个字，保存后将同步到服务端账号并在各页面生效。</text
      >
      <FormInput
        id="account-nickname"
        v-model="nicknameDraft"
        label="账号昵称"
        placeholder="请输入 1–20 个字的新昵称"
        :maxlength="20"
        :error="nicknameLocalError || auth.nicknameError"
        :focus="nicknameFocus"
        :disabled="auth.nicknamePending"
        autocomplete="off"
        @input="
          nicknameLocalError = '';
          auth.clearNicknameError();
        "
        @confirm="saveNickname"
      />
    </FormDialog>

    <FormDialog
      id="profile-editor"
      :open="opened"
      title="编辑示例资料"
      save-label="保存资料"
      :saving="submitting"
      :error-target="firstError ? `profile-${firstError}-field` : ''"
      @save="save"
      @cancel="cancel"
    >
      <text class="block mb-4 text-xs text-muted"
        >以下为示例资料，请勿填写真实联系方式。校区为示例选项，学院复用本地业务目录稳定
        ID。</text
      >
      <FormInput
        id="profile-nickname"
        :model-value="displayNickname"
        label="昵称"
        disabled
        :hint="
          auth.authenticated
            ? '修改真实账号昵称请使用「修改昵称」按钮。'
            : '登录学校账号后可修改真实昵称。'
        "
      />
      <view class="profile-form">
        <FormInput
          v-for="field in fields"
          :id="`profile-${field.key}`"
          :key="field.key"
          v-model="draft[field.key]"
          :label="field.label"
          :maxlength="field.max"
          :hint="field.hint"
          :error="errors[field.key]"
          :focus="focusField === field.key"
        />
        <FormPicker
          id="profile-campus"
          v-model="draft.campus"
          label="校区（自填示例）"
          :options="campusChoices"
          :error="errors.campus"
          :focus="focusField === 'campus'"
        />
        <FormPicker
          id="profile-collegeId"
          v-model="draft.collegeId"
          label="学院（本地业务目录）"
          :options="collegeChoices"
          :error="errors.collegeId"
          :focus="focusField === 'collegeId'"
        />
      </view>
      <FormInput
        id="profile-bio"
        v-model="draft.bio"
        label="简介（选填，最多 200 字）"
        multiline
        :maxlength="200"
        :error="errors.bio"
        :focus="focusField === 'bio'"
      />
      <text v-if="submitError" role="alert" class="block text-sm text-danger">{{
        submitError
      }}</text>
      <text class="block my-4 text-xs text-muted"
        >保存仅更新当前会话内的示例资料，不表示服务器保存；刷新后恢复初始示例。</text
      >
    </FormDialog>

    <FormDialog
      id="student-profile-editor"
      :open="studentEditorOpened"
      title="编辑个人资料"
      save-label="保存资料"
      :saving="auth.studentProfileSavePending"
      :error-target="
        studentFieldErrors.major
          ? 'student-major-field'
          : studentFieldErrors.className
            ? 'student-className-field'
            : ''
      "
      @save="saveStudentProfile"
      @cancel="closeStudentEditor"
    >
      <text class="block mb-4 text-xs text-muted"
        >学院、专业、班级均为选填且仅本人可见；留空或选“暂不填写（清空）”保存即可清空。与学校认证资料独立保存，下次学校认证不会覆盖。</text
      >
      <view class="student-edit-fields">
        <FormPicker
          id="student-collegeId"
          v-model="studentDraft.collegeId"
          label="学院（选填）"
          :options="studentCollegeChoices"
          :disabled="auth.studentProfileSavePending"
          :focus="studentFocusField === 'collegeId'"
        />
        <FormInput
          id="student-major"
          v-model="studentDraft.major"
          label="专业（选填）"
          placeholder="请输入专业名称，留空即清空"
          :maxlength="60"
          hint="最多 60 个字；留空保存即可清空。"
          :error="studentFieldErrors.major"
          :disabled="auth.studentProfileSavePending"
          :focus="studentFocusField === 'major'"
          autocomplete="off"
          confirm-type="next"
          @input="
            studentFieldErrors.major = '';
            auth.clearStudentProfileSaveError();
          "
        />
        <FormInput
          id="student-className"
          v-model="studentDraft.className"
          label="班级（选填）"
          placeholder="请输入班级，留空即清空"
          :maxlength="60"
          hint="最多 60 个字；留空保存即可清空。"
          :error="studentFieldErrors.className"
          :disabled="auth.studentProfileSavePending"
          :focus="studentFocusField === 'className'"
          autocomplete="off"
          confirm-type="done"
          @input="
            studentFieldErrors.className = '';
            auth.clearStudentProfileSaveError();
          "
          @confirm="saveStudentProfile"
        />
      </view>
      <text
        v-if="auth.studentProfileSaveError"
        role="alert"
        class="block mt-3 text-sm text-danger"
        >{{ auth.studentProfileSaveError }}</text
      >
    </FormDialog>
  </view>
</template>

<style scoped>
.profile-page {
  min-width: 0;
  overflow-wrap: anywhere;
}
.profile-page .text-sm {
  font-size: 14px;
}
.profile-page .text-xs {
  font-size: 12px;
}
.profile-heading {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 14px;
}
.profile-eyebrow {
  color: var(--hhr-color-brand);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.16em;
  line-height: 1.4;
}
.profile-title {
  color: var(--hhr-color-brand);
  font-size: 25px;
  font-weight: 700;
  line-height: 1.25;
  overflow-wrap: break-word;
}
.profile-subtitle {
  color: var(--hhr-color-muted);
  font-size: 13px;
  line-height: 1.5;
}
.profile-name {
  display: block;
  color: var(--hhr-color-ink);
  font-size: 19px;
  font-weight: 600;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.profile-status-row {
  display: flex;
  flex-wrap: wrap;
  margin-top: 6px;
}
.profile-account-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
}
.profile-account-badge--warning {
  background: var(--hhr-color-accent-soft);
  color: var(--hhr-color-status-amber);
}
.profile-account-badge--danger {
  background: var(--hhr-color-danger-soft);
  color: var(--hhr-color-danger);
}
.profile-account-badge--muted {
  background: var(--hhr-color-page);
  color: var(--hhr-color-muted);
}
.profile-campus-number {
  display: block;
  margin-top: 5px;
  color: var(--hhr-color-muted);
  font-size: 12.5px;
  line-height: 1.45;
  font-variant-numeric: tabular-nums;
}
.profile-validity-row {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--hhr-color-line);
}
.profile-validity-text {
  min-width: 0;
  color: var(--hhr-color-muted);
  font-size: 12.5px;
  line-height: 1.45;
  font-variant-numeric: tabular-nums;
}
.profile-mini-spinner {
  box-sizing: border-box;
  flex-shrink: 0;
  width: 12px;
  height: 12px;
  border: 1.6px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  animation: profile-spin 720ms linear infinite;
}
.profile-status-icon {
  position: relative;
  box-sizing: border-box;
  flex-shrink: 0;
  width: 13px;
  height: 13px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
}
.profile-status-icon--check::after {
  content: "";
  position: absolute;
  top: 2.5px;
  left: 2.5px;
  width: 5px;
  height: 3px;
  border-left: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
}
.profile-status-icon--alert::before {
  content: "";
  position: absolute;
  top: 2px;
  left: 50%;
  width: 1.5px;
  height: 4px;
  margin-left: -0.75px;
  background: currentColor;
}
.profile-status-icon--alert::after {
  content: "";
  position: absolute;
  bottom: 2px;
  left: 50%;
  width: 1.6px;
  height: 1.6px;
  margin-left: -0.8px;
  border-radius: 50%;
  background: currentColor;
}
.profile-status-icon--clock::before {
  content: "";
  position: absolute;
  top: 2.2px;
  left: 4.5px;
  width: 3px;
  height: 3.5px;
  border-left: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
}
.profile-icon-calendar {
  position: relative;
  box-sizing: border-box;
  flex-shrink: 0;
  width: 14px;
  height: 13px;
  border: 1.5px solid var(--hhr-color-muted);
  border-radius: 3px;
}
.profile-icon-calendar::before {
  content: "";
  position: absolute;
  top: -3px;
  left: 2px;
  width: 1.5px;
  height: 3px;
  background: var(--hhr-color-muted);
  box-shadow: 6px 0 0 var(--hhr-color-muted);
}
.profile-icon-calendar::after {
  content: "";
  position: absolute;
  top: 3px;
  left: 0;
  right: 0;
  height: 1.2px;
  background: var(--hhr-color-muted);
}
.profile-icon-gear {
  position: relative;
  box-sizing: border-box;
  flex-shrink: 0;
  width: 11px;
  height: 11px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
}
.profile-icon-gear::before,
.profile-icon-gear::after {
  content: "";
  position: absolute;
  top: 50%;
  left: 50%;
  width: 15px;
  height: 2px;
  margin: -1px 0 0 -7.5px;
  border-left: 2.2px solid currentColor;
  border-right: 2.2px solid currentColor;
  box-sizing: border-box;
}
.profile-icon-gear::after {
  transform: rotate(90deg);
}
.profile-auth-banner {
  display: grid;
  gap: 10px;
}
.profile-banner-action {
  width: auto;
}
.profile-sub-alert {
  display: grid;
  gap: 8px;
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: var(--hhr-radius-control);
  background: var(--hhr-color-accent-soft);
  color: var(--hhr-color-status-amber);
}
.profile-account-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-top: 14px;
}
.profile-account-actions :deep(.hhr-button) {
  width: 100%;
  min-width: 0;
  padding: 9px 10px;
  border-radius: 11px;
  font-size: 13.5px;
}
/* 游客态的会话边界紧邻操作按钮，避免与底部说明重复阅读。 */
.profile-session-hint {
  display: block;
  margin-top: 8px;
  color: var(--hhr-color-muted);
  font-size: 12px;
  line-height: 1.55;
}
.profile-panel {
  background: var(--hhr-color-surface);
  border: 1px solid var(--hhr-color-line);
  border-radius: 18px;
  box-shadow: 0 2px 10px rgb(36 61 50 / 4%);
  padding: 16px;
  min-width: 0;
}
.profile-identity {
  display: flex;
  align-items: center;
  gap: 14px;
}
.profile-identity-text {
  min-width: 0;
  flex: 1;
}
.profile-avatar {
  display: grid;
  place-items: center;
  width: 60px;
  height: 60px;
  flex-shrink: 0;
  border-radius: 16px;
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
  font-family: var(--hhr-font-display);
  font-size: 28px;
  font-weight: 600;
}
.settings-summary {
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--hhr-color-line);
  border-radius: 12px;
  background: var(--hhr-color-page);
}
.settings-summary-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}
.settings-summary-label {
  flex-shrink: 0;
  color: var(--hhr-color-muted);
  font-size: 13px;
}
.settings-summary-value {
  min-width: 0;
  color: var(--hhr-color-ink);
  font-size: 13.5px;
  font-weight: 500;
  text-align: right;
  overflow-wrap: anywhere;
}
.settings-note {
  display: block;
  margin-top: 14px;
  color: var(--hhr-color-muted);
  font-size: 12.5px;
  line-height: 1.6;
}
.settings-logout-zone {
  margin-top: 16px;
}
.settings-confirm-box {
  display: grid;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--hhr-color-danger-soft);
  border-radius: 12px;
  background: var(--hhr-color-danger-soft);
}
.settings-confirm-text {
  color: var(--hhr-color-danger);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.55;
}
.settings-confirm-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
@keyframes profile-spin {
  to {
    transform: rotate(360deg);
  }
}
/*
 * 入口列表：白底整行，行间细线分隔。
 * 触控高度写 px 保底 44px；焦点环用 inset，随 overflow 裁切后仍完整可见。
 */
.profile-links {
  margin-top: 14px;
  border: 1px solid var(--hhr-color-line);
  border-radius: var(--hhr-radius-panel);
  background: var(--hhr-color-surface);
  box-shadow: 0 2px 10px rgb(36 61 50 / 4%);
  overflow: hidden;
}
.profile-links__head {
  padding: 16px 16px 6px;
}
.profile-links__title {
  color: var(--hhr-color-ink);
  font-size: 17px;
  font-weight: 600;
  line-height: 1.35;
}
.profile-link {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 44px;
  padding: 12px 16px;
  color: var(--hhr-color-ink);
  cursor: pointer;
}
.profile-link.is-static {
  cursor: default;
}
.profile-link + .profile-link {
  border-top: 1px solid var(--hhr-color-line);
}
.profile-link:focus-visible,
.profile-link:focus-within {
  outline: 3px solid var(--hhr-color-focus);
  outline-offset: -3px;
}
.profile-link-icon {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
}
.profile-link-label {
  flex: 1;
  min-width: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.profile-link-value {
  flex-shrink: 0;
  color: var(--hhr-color-muted);
  font-size: 12.5px;
  line-height: 1.45;
  text-align: right;
  overflow-wrap: anywhere;
}
.profile-link-badge {
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--hhr-color-page);
  color: var(--hhr-color-muted);
  font-size: 12px;
}
.profile-link-arrow {
  flex-shrink: 0;
  color: var(--hhr-color-muted);
  font-size: 18px;
  line-height: 1;
}
@media (hover: hover) {
  .profile-link:not(.is-static):hover {
    background: var(--hhr-color-brand-soft);
  }
}
.profile-privacy-note {
  margin-top: 14px;
  padding: 0 2px;
  color: var(--hhr-color-muted);
  font-size: 12px;
  line-height: 1.55;
}
.profile-form {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.student-sections {
  display: grid;
  gap: 14px;
  margin-top: 14px;
}
.student-card {
  background: var(--hhr-color-surface);
  border: 1px solid var(--hhr-color-line);
  border-radius: 18px;
  box-shadow: 0 2px 10px rgb(36 61 50 / 4%);
  padding: 16px;
  min-width: 0;
}
.student-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.student-card__title {
  color: var(--hhr-color-ink);
  font-size: 17px;
  font-weight: 600;
  line-height: 1.35;
}
.student-card__sub {
  display: block;
  margin-top: 8px;
  color: var(--hhr-color-muted);
  font-size: 12.5px;
  line-height: 1.55;
}
.student-state-copy {
  display: block;
  margin-top: 12px;
  color: var(--hhr-color-muted);
  font-size: 13px;
  line-height: 1.55;
}
.student-progress {
  margin-top: 12px;
}
.student-progress__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.student-progress__label {
  color: var(--hhr-color-muted);
  font-size: 12.5px;
  line-height: 1.4;
}
.student-progress__count {
  color: var(--hhr-color-ink);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}
.student-progress__track {
  width: 100%;
  height: 6px;
  border-radius: 999px;
  background: var(--hhr-color-line);
  overflow: hidden;
}
.student-progress__fill {
  height: 100%;
  border-radius: 999px;
  background: var(--hhr-color-brand);
  transition: width var(--hhr-duration);
}
.student-meta-list {
  display: grid;
  gap: 6px;
  margin-top: 10px;
}
.student-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
  min-height: 36px;
}
.student-meta-row--id {
  min-height: 44px;
}
.student-meta-row--editable {
  min-height: 44px;
  margin-inline: -6px;
  padding: 4px 6px;
  border-radius: 10px;
  cursor: pointer;
}
.student-meta-row--editable:focus-visible {
  outline: 3px solid var(--hhr-color-focus);
  outline-offset: -2px;
}
@media (hover: hover) {
  .student-meta-row--editable:hover {
    background: var(--hhr-color-page);
  }
}
.student-meta-key {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.student-row-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  color: var(--hhr-color-muted);
}
.student-meta-label {
  color: var(--hhr-color-muted);
  font-size: 14px;
  line-height: 1.5;
}
.student-meta-value {
  min-width: 0;
  color: var(--hhr-color-ink);
  font-size: 14px;
  font-weight: 500;
  line-height: 1.5;
  text-align: right;
  overflow-wrap: anywhere;
}
.student-meta-value.is-empty {
  color: var(--hhr-color-muted);
  font-weight: 400;
}
.student-meta-value--num {
  font-variant-numeric: tabular-nums;
}
.student-id-value-group {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  min-width: 0;
}
.student-id-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  min-width: 44px;
  min-height: 44px;
  margin-right: -10px;
  border-radius: 10px;
  color: var(--hhr-color-muted);
  cursor: pointer;
}
.student-id-toggle:focus-visible {
  outline: 3px solid var(--hhr-color-focus);
  outline-offset: -3px;
}
.student-meta-editable-right {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  min-width: 0;
}
.student-card__hint {
  display: block;
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: var(--hhr-radius-control);
  background: var(--hhr-color-accent-soft);
  color: var(--hhr-color-status-amber);
  font-size: 12px;
  line-height: 1.55;
}
.student-disclaimer-box {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--hhr-color-page);
}
.student-card__disclaimer {
  min-width: 0;
  color: var(--hhr-color-muted);
  font-size: 12px;
  line-height: 1.55;
}
.student-card__actions {
  margin-top: 12px;
}
.student-card__actions :deep(.hhr-button) {
  border-radius: 11px;
}
.student-lock-hint {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin-top: 10px;
  color: var(--hhr-color-muted);
  font-size: 12px;
  line-height: 1.5;
}
.student-edit-fields {
  display: grid;
  gap: 14px;
}
/* 统一 1.5px 线性图标：H5 与 Android WebView 一致渲染，不依赖网络字体或新增图标资源 */
.profile-icon-idcard {
  position: relative;
  box-sizing: border-box;
  width: 15px;
  height: 11px;
  border: 1.5px solid currentColor;
  border-radius: 2.5px;
}
.profile-icon-idcard::before {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 3px;
  height: 4px;
  border: 1.2px solid currentColor;
  border-radius: 1px;
  box-sizing: border-box;
}
.profile-icon-idcard::after {
  content: "";
  position: absolute;
  top: 2.5px;
  right: 2px;
  width: 5px;
  height: 1.3px;
  background: currentColor;
  box-shadow: 0 2.8px 0 currentColor;
}
.profile-icon-cap {
  position: relative;
  box-sizing: border-box;
  width: 14px;
  height: 10px;
}
.profile-icon-cap::before {
  content: "";
  position: absolute;
  top: 1px;
  left: 1px;
  width: 11px;
  height: 5px;
  border: 1.4px solid currentColor;
  border-radius: 1.5px;
  transform: skewX(-24deg);
  box-sizing: border-box;
}
.profile-icon-cap::after {
  content: "";
  position: absolute;
  bottom: 0;
  left: 3.5px;
  width: 7px;
  height: 3.5px;
  border-left: 1.4px solid currentColor;
  border-right: 1.4px solid currentColor;
  border-bottom: 1.4px solid currentColor;
  border-bottom-left-radius: 3px;
  border-bottom-right-radius: 3px;
  box-sizing: border-box;
}
.profile-icon-college {
  position: relative;
  box-sizing: border-box;
  width: 14px;
  height: 13px;
  border-bottom: 1.5px solid currentColor;
}
.profile-icon-college::before {
  content: "";
  position: absolute;
  top: 0;
  left: 1px;
  width: 12px;
  height: 4px;
  border: 1.4px solid currentColor;
  border-radius: 1px;
  box-sizing: border-box;
}
.profile-icon-college::after {
  content: "";
  position: absolute;
  top: 5px;
  left: 2.5px;
  width: 1.5px;
  height: 6px;
  background: currentColor;
  box-shadow:
    3.8px 0 0 currentColor,
    7.6px 0 0 currentColor;
}
.profile-icon-lock {
  position: relative;
  box-sizing: border-box;
  width: 11px;
  height: 9px;
  margin-top: 3px;
  border: 1.4px solid currentColor;
  border-radius: 2px;
}
.profile-icon-lock::before {
  content: "";
  position: absolute;
  top: -5px;
  left: 1.5px;
  width: 5px;
  height: 4.5px;
  border: 1.4px solid currentColor;
  border-bottom: 0;
  border-radius: 3px 3px 0 0;
  box-sizing: border-box;
}
.profile-icon-info {
  position: relative;
  box-sizing: border-box;
  flex-shrink: 0;
  width: 14px;
  height: 14px;
  margin-top: 2px;
  border: 1.4px solid var(--hhr-color-muted);
  border-radius: 50%;
}
.profile-icon-info::before {
  content: "";
  position: absolute;
  top: 2.6px;
  left: 50%;
  width: 1.6px;
  height: 1.6px;
  margin-left: -0.8px;
  border-radius: 50%;
  background: var(--hhr-color-muted);
}
.profile-icon-info::after {
  content: "";
  position: absolute;
  top: 5.5px;
  left: 50%;
  width: 1.5px;
  height: 4.2px;
  margin-left: -0.75px;
  background: var(--hhr-color-muted);
}
.profile-eye {
  position: relative;
  display: block;
  box-sizing: border-box;
  width: 18px;
  height: 12px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
}
.profile-eye__pupil {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 4.5px;
  height: 4.5px;
  margin: -2.25px 0 0 -2.25px;
  border-radius: 50%;
  background: currentColor;
}
.profile-eye__slash {
  position: absolute;
  top: 50%;
  left: -2px;
  width: 20px;
  height: 1.5px;
  margin-top: -0.75px;
  background: currentColor;
  transform: rotate(-45deg);
}
.profile-eye.is-visible .profile-eye__slash {
  display: none;
}
.profile-chevron {
  flex-shrink: 0;
  width: 7px;
  height: 7px;
  border-top: 1.5px solid var(--hhr-color-muted);
  border-right: 1.5px solid var(--hhr-color-muted);
  transform: rotate(45deg);
}
@media (max-width: 600px) {
  .profile-form {
    grid-template-columns: 1fr;
  }
}
</style>
