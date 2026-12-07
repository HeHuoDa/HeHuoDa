<script setup lang="ts">
import {
  computed,
  inject,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue";
import { onPageHide, onUnload } from "@dcloudio/uni-app";
import { authApi } from "../api/auth";
import {
  createSchoolLoginController,
  initialSchoolLoginState,
  type SchoolLoginField,
  type SchoolLoginMethod,
} from "../auth/school-login";
import { dialogStack } from "../navigation/dialog-stack";
import { backOrHome, openTab, replacePage } from "../navigation/navigate";
import { resolveReturnTarget } from "../navigation/return-target";
import { useAuthStore } from "../stores/auth";
// #ifdef H5
import { attachH5Dialog } from "../forms/dialog-h5";
// #endif
import FormButton from "./FormButton.vue";
import FormInput from "./FormInput.vue";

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

const props = withDefaults(
  defineProps<{
    returnTo?: string;
    entry?: "login" | "register" | "campus";
  }>(),
  {
    returnTo: "",
    entry: "login",
  },
);

const setAuthPageTitle = inject<((title: string) => void) | undefined>(
  "hhr-auth-page-title",
  undefined,
);
watch(
  () => props.entry,
  (entry) => {
    const title =
      entry === "register"
        ? "注册"
        : entry === "campus"
          ? "统一身份认证"
          : "登录";
    setAuthPageTitle?.(title);
  },
  { immediate: true },
);

const auth = useAuthStore();
const state = reactive(initialSchoolLoginState());
const focusField = ref<SchoolLoginField | "">("");
const controller = createSchoolLoginController(state, authApi, {
  h5: isH5Runtime,
  generation: () => auth.generation,
  onAuthenticated: async (credential) => {
    await auth.applySchoolLogin(credential);
  },
});

const copy = computed(() => {
  if (props.entry === "register") {
    return {
      eyebrow: "SICAU SIGN IN",
      heading: "统一身份认证登录",
      intro:
        "暂不开放单独注册；首次通过四川农业大学统一身份认证登录时将自动创建禾伙搭账号，昵称默认为「禾伙搭用户」。",
    };
  }
  if (props.entry === "campus") {
    return {
      eyebrow: "SICAU UNIFIED AUTH",
      heading: "统一身份认证",
      intro:
        "通过四川农业大学统一身份认证完成账号登录与校园身份核验；密码、验证码与认证凭据仅驻留当次内存请求，不在本地保存。",
    };
  }
  return {
    eyebrow: "SICAU SIGN IN",
    heading: "学校统一身份认证登录",
    intro: "用户可使用四川农业大学统一身份认证登录，首次登录自动创建账号。",
  };
});

const busy = computed(() => !!state.pending);
const identityDisabled = computed(
  () => busy.value && !["creating", "refreshing"].includes(state.pending),
);
const challenge = computed(() => state.transaction?.challenge);
const processing = computed(
  () => state.transaction?.status === "processing" || state.uncertain,
);
const waiting = computed(
  () =>
    state.transaction?.status === "waiting" &&
    !state.uncertain &&
    (!!challenge.value || (state.method === "sms" && state.smsSent)),
);
const ended = computed(() =>
  ["failed", "cancelled", "expired"].includes(state.transaction?.status ?? ""),
);
const needRestart = computed(
  () =>
    !state.policyFailed &&
    !busy.value &&
    (!state.transaction ||
      (state.transaction.status === "waiting" &&
        !challenge.value &&
        !(state.method === "sms" && state.smsSent) &&
        !state.uncertain)),
);
const canSendSms = computed(
  () =>
    !busy.value &&
    state.smsCooldownSeconds === 0 &&
    waiting.value &&
    !(challenge.value && state.imageFailed),
);
const canSubmit = computed(() => {
  if (
    !state.policy ||
    state.policyFailed ||
    !state.consented ||
    !waiting.value ||
    busy.value
  ) {
    return false;
  }
  if (state.method === "sms") {
    const phone = state.phone.trim();
    return (
      /^1[3-9]\d{9}$/.test(phone) &&
      !!state.smsCode.trim() &&
      state.smsSent &&
      state.smsSentPhone === phone
    );
  }
  return (
    !!challenge.value &&
    !state.imageFailed &&
    !!state.account.trim() &&
    !!state.password &&
    !!state.captcha.trim()
  );
});

const campusSummary = computed(() => {
  if (auth.campusStatus === "valid") return "校园身份已验证";
  if (auth.campusStatus === "expired") return "校园身份已过期";
  if (auth.campusStatus === "revoked") return "校园身份已撤销";
  return "学校账号已登录";
});

const isErrorFeedback = computed(
  () =>
    state.policyFailed ||
    state.creationFailed ||
    state.imageFailed ||
    state.uncertain ||
    state.transaction?.status === "failed" ||
    state.transaction?.status === "expired",
);

const policyModalOpen = ref(false);
type MethodTab = { focus?: () => void; $el?: { focus?: () => void } };
const passwordTab = ref<MethodTab>();
const smsTab = ref<MethodTab>();
const policyDialogRoot = ref();
const policyDialogHeight = ref<number>();
const policyDialogTop = ref(0);
let disposePolicyDialog = () => {};
let unregisterPolicyDialog = () => {};
let policyDialogGeneration = 0;

function stopPolicyDialog() {
  policyDialogGeneration += 1;
  disposePolicyDialog();
  disposePolicyDialog = () => {};
  unregisterPolicyDialog();
  unregisterPolicyDialog = () => {};
}

function openPolicyModal() {
  if (!state.policy) return;
  policyModalOpen.value = true;
}

function closePolicyModal() {
  policyModalOpen.value = false;
}

function onPolicyKeydown(event: {
  key: string;
  repeat?: boolean;
  preventDefault: () => void;
}) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    if (!event.repeat) openPolicyModal();
  }
}

watch(policyModalOpen, async (open) => {
  stopPolicyDialog();
  if (!open) return;
  const current = policyDialogGeneration;
  await nextTick();
  if (policyDialogGeneration !== current || !policyModalOpen.value) return;
  unregisterPolicyDialog = dialogStack.register({
    id: "school-policy-dialog",
    close: closePolicyModal,
    saving: () => false,
  });
  // #ifdef H5
  disposePolicyDialog = attachH5Dialog(
    policyDialogRoot.value,
    closePolicyModal,
    (value, offset) => {
      policyDialogHeight.value = value;
      policyDialogTop.value = offset;
    },
  );
  // #endif
  // #ifdef APP-PLUS
  const update = () => {
    if (policyDialogGeneration !== current) return;
    const info = uni.getWindowInfo();
    policyDialogHeight.value = Math.max(0, info.windowHeight);
    policyDialogTop.value = 0;
  };
  uni.onWindowResize(update);
  update();
  disposePolicyDialog = () => {
    uni.offWindowResize(update);
  };
  // #endif
});

function goBack() {
  const target = resolveReturnTarget(props.returnTo);
  if (target) {
    replacePage(target);
    return;
  }
  if (props.entry === "campus") {
    openTab("profile");
    return;
  }
  backOrHome();
}

function toggleConsent() {
  if (busy.value) return;
  controller.setConsented(!state.consented);
}

function refreshCaptcha() {
  if (busy.value || state.transaction?.status !== "waiting") return;
  void controller.refresh();
}

function switchMethod(method: SchoolLoginMethod) {
  if (busy.value) return;
  focusField.value = "";
  void controller.switchMethod(method);
}

async function onMethodTabKeydown(
  method: SchoolLoginMethod,
  event: {
    key: string;
    repeat?: boolean;
    preventDefault: () => void;
  },
) {
  let target: SchoolLoginMethod;
  switch (event.key) {
    case "ArrowLeft":
    case "ArrowRight":
      target = method === "password" ? "sms" : "password";
      break;
    case "Home":
      target = "password";
      break;
    case "End":
      target = "sms";
      break;
    case "Enter":
    case " ":
      target = method;
      break;
    default:
      return;
  }
  event.preventDefault();
  if (event.repeat || busy.value) return;
  switchMethod(target);
  // #ifdef H5
  await nextTick();
  const tab = (target === "password" ? passwordTab : smsTab).value;
  (tab?.$el ?? tab)?.focus?.();
  // #endif
}

async function moveFocus(field: SchoolLoginField) {
  focusField.value = "";
  await nextTick();
  focusField.value = field;
}

const PASSWORD_FIELD_ORDER: readonly SchoolLoginField[] = [
  "account",
  "password",
  "captcha",
];
const SMS_FIELD_ORDER: readonly SchoolLoginField[] = [
  "phone",
  "captcha",
  "smsCode",
];

async function sendSms() {
  if (!canSendSms.value) return;
  const ok = await controller.sendSms();
  if (ok) {
    await moveFocus("smsCode");
    return;
  }
  const invalid = (["phone", "captcha"] as const).find(
    (field) => !!state.fieldErrors[field],
  );
  if (invalid) await moveFocus(invalid);
}

async function submit() {
  if (!canSubmit.value) return;
  focusField.value = "";
  const ok = await controller.submit();
  if (ok && auth.authenticated) {
    goBack();
  }
}

async function submitOnEnter() {
  if (canSubmit.value) {
    await submit();
    return;
  }
  await controller.submit();
  const order = state.method === "sms" ? SMS_FIELD_ORDER : PASSWORD_FIELD_ORDER;
  const invalid = order.find((field) => !!state.fieldErrors[field]);
  if (invalid) await moveFocus(invalid);
}

watch(
  () => auth.authenticated,
  (authed) => {
    if (!authed && !state.pending && !state.transaction) {
      void controller.show();
    }
  },
);

onMounted(() => {
  if (!auth.authenticated) {
    void controller.show();
  }
});

function leavePage() {
  stopPolicyDialog();
  policyModalOpen.value = false;
}

onPageHide(leavePage);
onUnload(leavePage);

onBeforeUnmount(() => {
  stopPolicyDialog();
  controller.hide(true);
});

defineExpose({
  show: () => controller.show(),
  hide: (leaving = false) => controller.hide(leaving),
});
</script>

<template>
  <view
    class="hhr-panel hhr-auth-panel school-panel"
    role="region"
    aria-label="学校统一身份认证登录"
  >
    <text class="school-eyebrow">{{ copy.eyebrow }}</text>
    <view class="school-accent-bar" aria-hidden="true" />
    <text class="school-heading" role="heading" aria-level="1">{{
      copy.heading
    }}</text>

    <template v-if="auth.authenticated">
      <text class="school-intro">
        已登录：{{ auth.nickname }}（{{
          campusSummary
        }}）。你可以直接继续浏览，或退出当前账号。
      </text>
      <view class="school-actions">
        <FormButton class="school-submit" @click="goBack">继续浏览</FormButton>
        <FormButton
          variant="secondary"
          class="school-guest-btn"
          :loading="auth.logoutPending"
          :disabled="auth.logoutPending"
          @click="auth.logout()"
          >退出登录</FormButton
        >
        <FormButton
          v-if="auth.logoutRemoteUnconfirmed"
          variant="soft"
          :loading="auth.logoutPending"
          :disabled="auth.logoutPending"
          @click="auth.retryLogout()"
          >重试撤销远端会话</FormButton
        >
      </view>
      <text v-if="auth.logoutNotice" role="status" class="school-feedback">{{
        auth.logoutNotice
      }}</text>
      <text
        v-if="auth.storageDegraded"
        role="status"
        class="school-feedback"
        aria-live="polite"
        >当前设备安全存储不可用，本次登录仅在内存保留；重启应用后需要重新登录。</text
      >
      <text
        v-if="auth.errorMessage"
        role="alert"
        class="school-feedback is-error"
        >{{ auth.errorMessage }}</text
      >
    </template>

    <template v-else>
      <text class="school-intro">{{ copy.intro }}</text>

      <text
        v-if="auth.logoutNotice"
        role="status"
        class="school-feedback"
        aria-live="polite"
        >{{ auth.logoutNotice }}</text
      >

      <view v-if="state.policyFailed && !state.policy" class="school-card">
        <text class="school-card__text">{{
          state.message || "认证说明加载失败，请重试。"
        }}</text>
        <FormButton
          variant="secondary"
          :disabled="busy"
          :loading="state.pending === 'loading'"
          @click="controller.restart()"
          >重新加载说明</FormButton
        >
      </view>

      <template v-else>
        <view
          v-if="waiting || (state.smsSent && state.pending === 'refreshing')"
          class="school-method-tabs"
          role="tablist"
          aria-label="登录方式"
        >
          <view
            id="school-tab-password"
            ref="passwordTab"
            class="school-method-tab"
            :class="{ 'is-active': state.method === 'password' }"
            role="tab"
            :aria-selected="state.method === 'password'"
            aria-controls="school-login-form-panel"
            :tabindex="state.method === 'password' ? 0 : -1"
            @click="switchMethod('password')"
            @keydown="onMethodTabKeydown('password', $event)"
            ><text>密码登录</text></view
          >
          <view
            id="school-tab-sms"
            ref="smsTab"
            class="school-method-tab"
            :class="{ 'is-active': state.method === 'sms' }"
            role="tab"
            :aria-selected="state.method === 'sms'"
            aria-controls="school-login-form-panel"
            :tabindex="state.method === 'sms' ? 0 : -1"
            @click="switchMethod('sms')"
            @keydown="onMethodTabKeydown('sms', $event)"
            ><text>短信登录</text></view
          >
        </view>

        <view
          v-if="waiting"
          id="school-login-form-panel"
          class="school-form"
          role="tabpanel"
          :aria-labelledby="
            state.method === 'sms' ? 'school-tab-sms' : 'school-tab-password'
          "
        >
          <template v-if="state.method === 'password'">
            <FormInput
              id="school-account"
              label="学号"
              label-accent
              placeholder="请输入学号"
              :model-value="state.account"
              :error="state.fieldErrors.account"
              :focus="focusField === 'account'"
              :disabled="identityDisabled"
              :maxlength="128"
              autocomplete="username"
              confirm-type="next"
              @update:model-value="controller.edit('account', $event)"
              @confirm="moveFocus('password')"
            >
              <template #prefix>
                <view
                  class="school-field-icon school-field-icon--cap"
                  aria-hidden="true"
                />
              </template>
            </FormInput>

            <FormInput
              id="school-password"
              label="统一身份认证密码"
              label-accent
              placeholder="请输入统一身份认证密码"
              :model-value="state.password"
              :error="state.fieldErrors.password"
              :focus="focusField === 'password'"
              secret
              reveal-icon
              :disabled="identityDisabled"
              :maxlength="512"
              autocomplete="current-password"
              confirm-type="next"
              @update:model-value="controller.edit('password', $event)"
              @confirm="moveFocus('captcha')"
            >
              <template #prefix>
                <view
                  class="school-field-icon school-field-icon--lock"
                  aria-hidden="true"
                />
              </template>
            </FormInput>
          </template>

          <template v-else>
            <FormInput
              id="school-phone"
              label="手机号"
              label-accent
              tel
              placeholder="请输入学校已绑定手机号"
              :model-value="state.phone"
              :error="state.fieldErrors.phone"
              :focus="focusField === 'phone'"
              :disabled="identityDisabled"
              :maxlength="11"
              autocomplete="tel"
              confirm-type="next"
              @update:model-value="controller.edit('phone', $event)"
              @confirm="moveFocus(challenge ? 'captcha' : 'smsCode')"
            >
              <template #prefix>
                <view
                  class="school-field-icon school-field-icon--phone"
                  aria-hidden="true"
                />
              </template>
            </FormInput>
          </template>

          <view v-if="challenge" class="school-captcha-block">
            <label for="school-captcha" class="school-captcha-label">
              <view class="school-captcha-label__bar" aria-hidden="true" />{{
                state.method === "sms" ? "图形验证码" : "验证码"
              }}
            </label>
            <view class="school-captcha-group">
              <view class="school-captcha-input">
                <FormInput
                  id="school-captcha"
                  :label="state.method === 'sms' ? '图形验证码' : '验证码'"
                  hide-label
                  placeholder="请输入图中验证码"
                  :model-value="state.captcha"
                  :error="state.fieldErrors.captcha"
                  :focus="focusField === 'captcha'"
                  :disabled="busy"
                  :maxlength="32"
                  autocomplete="off"
                  :confirm-type="state.method === 'sms' ? 'next' : 'done'"
                  @update:model-value="controller.edit('captcha', $event)"
                  @confirm="
                    state.method === 'sms' ? sendSms() : submitOnEnter()
                  "
                >
                  <template #prefix>
                    <view
                      class="school-field-icon school-field-icon--shield"
                      aria-hidden="true"
                    />
                  </template>
                </FormInput>
              </view>
              <view
                class="school-captcha-box"
                role="button"
                :tabindex="busy ? -1 : 0"
                aria-label="验证码图片，点击换一张"
                :aria-busy="state.pending === 'refreshing'"
                :aria-disabled="busy"
                @click="refreshCaptcha"
                @keydown.enter.prevent="refreshCaptcha"
                @keydown.space.prevent="refreshCaptcha"
              >
                <image
                  class="school-captcha-img"
                  :src="challenge.imageDataUrl"
                  mode="aspectFit"
                  aria-hidden="true"
                  @error="controller.imageError()"
                />
              </view>
              <FormButton
                variant="secondary"
                class="school-captcha-btn"
                :disabled="busy"
                :loading="state.pending === 'refreshing'"
                @click="refreshCaptcha"
              >
                <view
                  v-if="state.pending !== 'refreshing'"
                  class="school-refresh-icon"
                  aria-hidden="true"
                />
                <text>换一张</text>
              </FormButton>
            </view>
          </view>

          <view v-if="state.method === 'sms'" class="school-sms-block">
            <label for="school-sms-code" class="school-captcha-label">
              <view
                class="school-captcha-label__bar"
                aria-hidden="true"
              />短信验证码
            </label>
            <view class="school-sms-group">
              <view class="school-sms-input">
                <FormInput
                  id="school-sms-code"
                  label="短信验证码"
                  hide-label
                  numeric
                  placeholder="请输入短信验证码"
                  :model-value="state.smsCode"
                  :error="state.fieldErrors.smsCode"
                  :focus="focusField === 'smsCode'"
                  :disabled="busy"
                  :maxlength="32"
                  autocomplete="one-time-code"
                  confirm-type="done"
                  @update:model-value="controller.edit('smsCode', $event)"
                  @confirm="submitOnEnter"
                >
                  <template #prefix>
                    <view
                      class="school-field-icon school-field-icon--message"
                      aria-hidden="true"
                    />
                  </template>
                </FormInput>
              </view>
              <FormButton
                variant="secondary"
                class="school-sms-btn"
                :disabled="!canSendSms"
                :loading="state.pending === 'sendingSms'"
                @click="sendSms"
              >
                <text>{{
                  state.pending === "sendingSms"
                    ? "发送中…"
                    : state.smsCooldownSeconds > 0
                      ? `${state.smsCooldownSeconds}s 后重发`
                      : state.smsSent && !challenge
                        ? "获取图形码"
                        : state.smsSent
                          ? "重新发送"
                          : "获取验证码"
                }}</text>
              </FormButton>
            </view>
          </view>
        </view>

        <view
          v-else-if="
            state.pending === 'loading' || state.pending === 'creating'
          "
          class="school-card"
        >
          <text class="school-card__text" role="status" aria-live="polite"
            >正在获取统一身份认证说明与验证码…</text
          >
        </view>

        <view v-if="state.policy" class="school-policy">
          <view class="school-policy__header">
            <view class="school-policy__title-row">
              <view class="school-info-icon" aria-hidden="true" />
              <text class="school-policy__title">统一身份认证说明</text>
            </view>
            <view
              class="school-policy__more"
              role="button"
              tabindex="0"
              aria-label="查看完整说明"
              @click="openPolicyModal"
              @keydown="onPolicyKeydown"
            >
              <text>查看完整说明</text>
              <text class="school-policy__arrow" aria-hidden="true">›</text>
            </view>
          </view>
          <view class="school-policy__summary">
            <text class="school-policy__line"
              >1. 使用四川农业大学统一身份认证登录。</text
            >
            <text class="school-policy__line"
              >2. 密码、验证码仅用于本次认证，不会保存。</text
            >
          </view>
        </view>

        <view
          v-if="state.policy"
          class="school-consent"
          role="checkbox"
          :aria-checked="state.consented"
          :aria-disabled="busy"
          tabindex="0"
          aria-label="我已阅读并同意上述统一身份认证说明"
          @click="toggleConsent"
          @keydown.enter.prevent="toggleConsent"
          @keydown.space.prevent="toggleConsent"
        >
          <view
            class="school-consent__box"
            :class="{ 'is-checked': state.consented }"
            aria-hidden="true"
          >
            <text v-if="state.consented" class="school-consent__tick">✓</text>
          </view>
          <text class="school-consent__text"
            >我已阅读并同意上述统一身份认证说明</text
          >
        </view>

        <text
          v-if="state.message"
          class="school-feedback"
          :class="{ 'is-error': isErrorFeedback }"
          :role="isErrorFeedback ? 'alert' : 'status'"
          aria-live="polite"
          >{{ state.message }}</text
        >

        <view v-if="processing" class="school-actions">
          <FormButton
            v-if="state.uncertain"
            variant="secondary"
            :disabled="busy"
            :loading="state.pending === 'querying'"
            @click="controller.query()"
            >查询本次结果</FormButton
          >
          <FormButton
            variant="soft"
            :disabled="state.pending === 'cancelling'"
            :loading="state.pending === 'cancelling'"
            @click="controller.cancel()"
            >取消本次登录</FormButton
          >
        </view>

        <view
          v-else-if="
            ended || needRestart || state.creationFailed || state.imageFailed
          "
          class="school-actions"
        >
          <FormButton
            variant="secondary"
            :disabled="busy"
            :loading="state.pending === 'creating'"
            @click="controller.restart()"
            >{{
              state.pending === "creating"
                ? "正在获取验证码…"
                : "重新获取验证码"
            }}</FormButton
          >
        </view>

        <FormButton
          v-if="waiting"
          class="school-submit"
          :disabled="!canSubmit"
          :loading="state.pending === 'submitting'"
          @click="submit"
          >{{
            state.pending === "submitting" ? "正在验证登录…" : "学校账号登录"
          }}</FormButton
        >
      </template>

      <view class="school-guest-back">
        <FormButton
          variant="secondary"
          class="school-guest-btn"
          :disabled="busy"
          @click="goBack"
          >暂不登录，返回继续浏览</FormButton
        >
      </view>
    </template>

    <view
      v-if="policyModalOpen && state.policy"
      ref="policyDialogRoot"
      class="hhr-dialog-overlay school-policy-dialog-overlay"
      :style="{
        height:
          policyDialogHeight === undefined
            ? undefined
            : `${policyDialogHeight}px`,
        top: `${policyDialogTop}px`,
      }"
      role="dialog"
      aria-modal="true"
      aria-labelledby="school-policy-dialog-title"
      tabindex="-1"
    >
      <view
        class="hhr-dialog-backdrop"
        @touchmove.stop.prevent
        @click.stop="closePolicyModal"
      />
      <view
        class="hhr-dialog-panel school-policy-dialog"
        @click.stop
        @touchmove.stop
      >
        <view class="hhr-dialog-heading school-policy-dialog__head">
          <view class="school-policy-dialog__title-group">
            <text
              id="school-policy-dialog-title"
              class="school-policy-dialog__title"
              >统一身份认证说明</text
            >
            <text class="school-policy-dialog__ver"
              >v{{ state.policy.version }}</text
            >
          </view>
          <view
            class="school-policy-dialog__close"
            role="button"
            tabindex="0"
            aria-label="关闭完整说明"
            @click="closePolicyModal"
            @keydown.enter.prevent="closePolicyModal"
            @keydown.space.prevent="closePolicyModal"
            >×</view
          >
        </view>
        <scroll-view
          scroll-y
          class="hhr-dialog-body school-policy-dialog__scroll"
        >
          <view class="hhr-dialog-content">
            <text class="school-policy-dialog__body">{{
              state.policy.content
            }}</text>
          </view>
        </scroll-view>
        <view class="hhr-dialog-actions">
          <FormButton class="school-submit" @click="closePolicyModal"
            >我知道了</FormButton
          >
        </view>
      </view>
    </view>
  </view>
</template>

<style scoped>
.school-panel {
  --login-brand: #246b45;
  --login-brand-hover: #1b5235;
  --login-accent: #e8b44c;
  --login-heading: #1e4631;
  --login-intro: #69776f;
  --login-input-bg: #f8f9f5;
  --login-input-border: #d4dcd0;
  --login-info-bg: #f3f6ee;
  --login-info-border: #e1e8da;
  --login-guest-bg: #f6f8f2;

  min-width: 0;
  padding: 16px 18px 15px;
  border: 1px solid rgba(214, 221, 209, 0.78);
  border-radius: 20px;
  background-color: var(--hhr-color-surface);
  box-shadow: 0 8px 28px rgba(36, 61, 50, 0.055);
}

.school-eyebrow {
  display: block;
  color: var(--login-brand);
  font-family: Georgia, "Times New Roman", serif;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.4;
  letter-spacing: 2px;
}

.school-accent-bar {
  width: 34px;
  height: 3px;
  margin-top: 5px;
  border-radius: 999px;
  background-color: var(--login-accent);
}

.school-heading {
  display: block;
  margin-top: 8px;
  color: var(--login-heading);
  font-family: var(--hhr-font-display);
  font-size: 22px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: -0.01em;
  overflow-wrap: break-word;
}

.school-intro {
  display: block;
  margin-top: 5px;
  color: var(--login-intro);
  font-size: 12.5px;
  line-height: 1.5;
  overflow-wrap: break-word;
}

.school-method-tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
  margin-top: 12px;
  padding: 4px;
  border: 1px solid var(--login-info-border);
  border-radius: 11px;
  background-color: var(--login-info-bg);
}

.school-method-tab {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 44px;
  padding: 6px 10px;
  border-radius: 8px;
  color: var(--login-intro);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.3;
  cursor: pointer;
  transition:
    background-color var(--hhr-duration),
    color var(--hhr-duration),
    box-shadow var(--hhr-duration);
}

.school-method-tab.is-active {
  background-color: var(--hhr-color-surface);
  color: var(--login-brand);
  font-weight: 700;
  box-shadow: 0 1px 4px rgba(36, 61, 50, 0.08);
}

.school-method-tab:focus-visible {
  outline: 3px solid var(--hhr-color-focus);
  outline-offset: 1px;
}

.school-form {
  display: grid;
  gap: 9px;
  margin-top: 11px;
  min-width: 0;
}

.school-form :deep(.hhr-form-label) {
  margin-bottom: 4px;
  color: var(--hhr-color-ink);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.35;
}

.school-form :deep(.hhr-form-input-row) {
  min-height: 42px;
  padding-left: 11px;
  border: 1px solid var(--login-input-border);
  border-radius: 9px;
  background-color: var(--login-input-bg);
  transition:
    border-color var(--hhr-duration),
    background-color var(--hhr-duration);
}

.school-form :deep(.hhr-form-input-row:focus-within) {
  border-color: var(--login-brand);
  background-color: var(--hhr-color-surface);
}

.school-form :deep(.hhr-form-input-row:has(:focus-visible)) {
  outline: 3px solid var(--hhr-color-focus);
  outline-offset: 2px;
}

.school-form :deep(.hhr-form-input-row.has-error) {
  border-color: var(--hhr-color-danger);
}

.school-form :deep(.hhr-form-input-row .hhr-input) {
  height: 40px;
  min-height: 40px;
  padding: 8px 10px 8px 8px;
  font-size: 16px;
  line-height: 1.4;
}

.school-form :deep(.hhr-form-input-row .hhr-input:focus),
.school-form :deep(.hhr-form-input-row .hhr-input:focus-visible),
.school-form :deep(.hhr-form-input-row .hhr-input:focus-within) {
  outline: none;
}

/* 覆盖浏览器自动填充（:-webkit-autofill）默认浅蓝底，保持暖白输入区质感。 */
.school-form :deep(input:-webkit-autofill),
.school-form :deep(input:-webkit-autofill:hover),
.school-form :deep(input:-webkit-autofill:focus),
.school-form :deep(input:-webkit-autofill:active) {
  -webkit-text-fill-color: var(--hhr-color-ink);
  -webkit-box-shadow: 0 0 0 1000px var(--login-input-bg) inset;
  box-shadow: 0 0 0 1000px var(--login-input-bg) inset;
  transition: background-color 5000s ease-in-out 0s;
  caret-color: var(--hhr-color-ink);
}

.school-form :deep(.hhr-form-input-row:focus-within input:-webkit-autofill),
.school-form
  :deep(.hhr-form-input-row:focus-within input:-webkit-autofill:focus) {
  -webkit-box-shadow: 0 0 0 1000px var(--hhr-color-surface) inset;
  box-shadow: 0 0 0 1000px var(--hhr-color-surface) inset;
}

.school-form :deep(.hhr-form-input-row .hhr-input::placeholder) {
  color: #8c9790;
  font-size: 13px;
}

.school-form :deep(.hhr-form-reveal) {
  min-width: 40px;
  min-height: 40px;
  margin-right: 2px;
  padding: 0 6px;
  color: var(--login-brand);
}

.school-field-icon {
  flex-shrink: 0;
  width: 17px;
  height: 17px;
  background-repeat: no-repeat;
  background-position: center;
  background-size: 17px 17px;
}

.school-field-icon--cap {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%236B7870' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M22 10L12 5 2 10l10 5 10-5z'/%3E%3Cpath d='M6 12v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5'/%3E%3Cpath d='M22 10v5'/%3E%3C/svg%3E");
}

.school-field-icon--lock {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%236B7870' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='4' y='11' width='16' height='10' rx='2'/%3E%3Cpath d='M8 11V7a4 4 0 0 1 8 0v4'/%3E%3C/svg%3E");
}

.school-field-icon--shield {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%236B7870' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'/%3E%3Cpath d='M9 12l2 2 4-4'/%3E%3C/svg%3E");
}

.school-field-icon--phone {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%236B7870' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='7' y='2.5' width='10' height='19' rx='2'/%3E%3Cpath d='M11 18h2'/%3E%3C/svg%3E");
}

.school-field-icon--message {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%236B7870' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 6h16v10H7l-3 3V6z'/%3E%3Cpath d='M8 10h8'/%3E%3C/svg%3E");
}

.school-sms-block {
  min-width: 0;
}

.school-sms-group {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  min-width: 0;
}

.school-sms-input {
  flex: 1 1 0;
  min-width: 0;
}

.school-sms-btn.hhr-button {
  flex: 0 0 auto;
  width: auto;
  min-width: 102px;
  height: 44px;
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid var(--login-input-border);
  border-radius: 9px;
  background-color: var(--login-input-bg);
  color: var(--login-brand);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}

.school-captcha-block {
  min-width: 0;
}

.school-captcha-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
  color: var(--hhr-color-ink);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.35;
}

.school-captcha-label__bar {
  flex-shrink: 0;
  width: 3px;
  height: 13px;
  border-radius: 2px;
  background-color: var(--login-brand);
}

.school-captcha-group {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  min-width: 0;
}

.school-captcha-input {
  flex: 1 1 0;
  min-width: 0;
}

.school-captcha-input :deep(.hhr-form-input-row) {
  padding-left: 9px;
}

.school-captcha-input :deep(.hhr-form-input-row .hhr-input) {
  padding: 8px 6px 8px 6px;
}

.school-captcha-input :deep(.hhr-form-input-row .hhr-input::placeholder) {
  font-size: 12px;
}

.school-captcha-box {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  box-sizing: border-box;
  width: 88px;
  height: 42px;
  border: 1px solid var(--login-input-border);
  border-radius: 9px;
  background-color: var(--hhr-color-surface);
  overflow: hidden;
  cursor: pointer;
}

.school-captcha-box:focus-visible {
  outline: 3px solid var(--hhr-color-focus);
  outline-offset: 2px;
}

.school-captcha-img {
  width: 100%;
  height: 100%;
}

.school-captcha-btn.hhr-button {
  flex: 0 0 auto;
  width: auto;
  height: 42px;
  min-height: 42px;
  padding: 0 10px;
  gap: 4px;
  border: 1px solid var(--login-input-border);
  border-radius: 9px;
  background-color: var(--login-input-bg);
  color: var(--login-brand);
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
}

.school-refresh-icon {
  flex-shrink: 0;
  width: 15px;
  height: 15px;
  background-repeat: no-repeat;
  background-position: center;
  background-size: 15px 15px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23246B45' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 12a9 9 0 1 1-2.64-6.36'/%3E%3Cpath d='M21 3v6h-6'/%3E%3C/svg%3E");
}

.school-card {
  display: grid;
  gap: 12px;
  margin-top: 14px;
  padding: 14px;
  border: 1px solid var(--login-info-border);
  border-radius: 11px;
  background-color: var(--login-info-bg);
}

.school-card__text {
  color: var(--hhr-color-muted);
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: break-word;
}

.school-policy {
  display: grid;
  gap: 4px;
  margin-top: 9px;
  padding: 9px 12px;
  border: 1px solid var(--login-info-border);
  border-radius: 11px;
  background-color: var(--login-info-bg);
  min-width: 0;
}

.school-policy__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.school-policy__title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.school-info-icon {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  background-repeat: no-repeat;
  background-position: center;
  background-size: 16px 16px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23246B45' stroke-width='1.9' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='10'/%3E%3Cpath d='M12 16v-4'/%3E%3Cpath d='M12 8h.01'/%3E%3C/svg%3E");
}

.school-policy__title {
  color: var(--hhr-color-ink);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.4;
}

.school-policy__more {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  gap: 3px;
  min-height: 24px;
  color: var(--login-brand);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.3;
  cursor: pointer;
}

.school-policy__more::after {
  content: "";
  position: absolute;
  inset: -10px -6px;
}

.school-policy__more:focus-visible {
  outline: 3px solid var(--hhr-color-focus);
  outline-offset: 2px;
  border-radius: 4px;
}

.school-policy__arrow {
  font-size: 14px;
  line-height: 1;
}

.school-policy__summary {
  display: grid;
  gap: 2px;
}

.school-policy__line {
  display: block;
  color: var(--login-intro);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: break-word;
}

.school-consent {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 40px;
  margin-top: 2px;
  padding: 2px;
  cursor: pointer;
}

.school-consent:focus-visible {
  outline: 3px solid var(--hhr-color-focus);
  outline-offset: 2px;
  border-radius: 6px;
}

.school-consent__box {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  border: 1.5px solid #c7d0c4;
  border-radius: 5px;
  background-color: var(--hhr-color-surface);
  color: var(--hhr-color-surface);
  font-size: 12px;
  line-height: 1;
}

.school-consent__box.is-checked {
  border-color: var(--login-brand);
  background-color: var(--login-brand);
}

.school-consent__tick {
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
}

.school-consent__text {
  flex: 1;
  min-width: 0;
  color: var(--hhr-color-ink);
  font-size: 12.5px;
  line-height: 1.45;
  overflow-wrap: break-word;
}

.school-feedback {
  display: block;
  margin-top: 8px;
  padding: 9px 12px;
  border-radius: 9px;
  background-color: var(--hhr-color-accent-soft);
  color: var(--hhr-color-accent-ink);
  font-size: 12.5px;
  line-height: 1.55;
  overflow-wrap: break-word;
}

.school-feedback.is-error {
  background-color: var(--hhr-color-danger-soft);
  color: var(--hhr-color-danger);
}

.school-actions {
  display: grid;
  gap: 10px;
  margin-top: 12px;
}

.school-submit.hhr-button {
  margin-top: 6px;
  min-height: 44px;
  border-radius: 10px;
  background-color: var(--login-brand);
  color: var(--hhr-color-surface);
  font-size: 15px;
  font-weight: 700;
}

.school-submit.hhr-button.is-disabled,
.school-submit.hhr-button[disabled] {
  background-color: var(--login-brand);
  color: var(--hhr-color-surface);
  opacity: 0.52;
}

.school-guest-back {
  margin-top: 7px;
}

.school-guest-btn.hhr-button {
  min-height: 44px;
  border: 1px solid var(--login-input-border);
  border-radius: 10px;
  background-color: var(--login-guest-bg);
  color: var(--login-brand);
  font-size: 14px;
  font-weight: 600;
}

.school-guest-btn.hhr-button.is-disabled,
.school-guest-btn.hhr-button[disabled] {
  background-color: var(--login-guest-bg);
  color: var(--login-brand);
}

@media (hover: hover) {
  .school-submit.hhr-button:not([disabled]):not(.is-disabled):not(
      .is-loading
    ):hover {
    background-color: var(--login-brand-hover);
  }

  .school-guest-btn.hhr-button:not([disabled]):not(.is-disabled):hover,
  .school-captcha-btn.hhr-button:not([disabled]):not(.is-disabled):hover {
    background-color: #eef3ea;
  }
}

.school-policy-dialog-overlay {
  padding: 16px;
  box-sizing: border-box;
}

.school-policy-dialog {
  max-width: 420px;
  height: auto;
  max-height: 82%;
  border-radius: 18px;
}

.school-policy-dialog__scroll {
  flex: 0 1 auto;
  height: auto;
  max-height: 56vh;
}

.school-policy-dialog__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
}

.school-policy-dialog__title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.school-policy-dialog__title {
  color: var(--hhr-color-ink);
  font-family: var(--hhr-font-display);
  font-size: 17px;
  font-weight: 700;
  line-height: 1.4;
}

.school-policy-dialog__ver {
  padding: 1px 6px;
  border-radius: 5px;
  background-color: var(--login-info-bg);
  color: var(--login-brand);
  font-size: 11px;
  font-weight: 600;
}

.school-policy-dialog__close {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  margin: -8px -10px -8px 0;
  color: var(--hhr-color-muted);
  font-size: 22px;
  line-height: 1;
  cursor: pointer;
}

.school-policy-dialog__close:focus-visible {
  outline: 3px solid var(--hhr-color-focus);
  outline-offset: -2px;
  border-radius: 8px;
}

.school-policy-dialog__body {
  display: block;
  color: var(--hhr-color-ink);
  font-size: 13.5px;
  line-height: 1.75;
  white-space: pre-wrap;
  overflow-wrap: break-word;
}

@media (max-width: 359px) {
  .school-panel {
    padding: 18px 14px 16px;
    border-radius: 18px;
  }

  .school-heading {
    font-size: 20px;
  }

  .school-form :deep(.hhr-form-input-row) {
    padding-left: 9px;
  }

  .school-form :deep(.hhr-form-input-row .hhr-input) {
    padding: 8px 6px 8px 6px;
  }

  .school-captcha-group {
    gap: 5px;
  }

  .school-captcha-input :deep(.hhr-form-input-row) {
    padding-left: 7px;
  }

  .school-captcha-input :deep(.hhr-form-input-row .hhr-input) {
    padding: 8px 4px 8px 5px;
  }

  .school-captcha-input :deep(.hhr-form-input-row .hhr-input::placeholder) {
    font-size: 10.5px;
  }

  .school-captcha-box {
    width: 68px;
  }

  .school-captcha-btn.hhr-button {
    padding: 0 6px;
    gap: 3px;
    font-size: 11.5px;
  }

  .school-sms-group {
    gap: 5px;
  }

  .school-sms-btn.hhr-button {
    min-width: 84px;
    padding: 0 8px;
    font-size: 12px;
  }
}

@media (min-width: 768px) {
  .school-panel {
    padding: 24px 22px 22px;
  }
}
</style>
