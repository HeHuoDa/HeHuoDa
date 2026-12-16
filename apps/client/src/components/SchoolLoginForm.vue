<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  useTemplateRef,
  watch,
} from "vue";
import { useRouter } from "vue-router";
import { Eye, EyeOff, RefreshCw } from "@lucide/vue";
import { resolveReturnTarget } from "../auth/return-target";
import {
  createSchoolLoginController,
  initialSchoolLoginState,
  type SchoolLoginField,
  type SchoolLoginMethod,
} from "../auth/school-login";
import { useAuthStore } from "../stores/auth";

const props = withDefaults(
  defineProps<{
    returnTo?: string;
    entry?: "login" | "campus";
  }>(),
  {
    returnTo: "",
    entry: "login",
  },
);

const router = useRouter();
const auth = useAuthStore();
const state = reactive(initialSchoolLoginState());
const showPassword = ref(false);
const policyModalOpen = ref(false);
const policyDialog = useTemplateRef<HTMLDialogElement>("policyDialog");
const accountInput = useTemplateRef<HTMLInputElement>("accountInput");
const phoneInput = useTemplateRef<HTMLInputElement>("phoneInput");
const passwordInput = useTemplateRef<HTMLInputElement>("passwordInput");
const captchaInput = useTemplateRef<HTMLInputElement>("captchaInput");
const smsCodeInput = useTemplateRef<HTMLInputElement>("smsCodeInput");
const passwordTab = useTemplateRef<HTMLButtonElement>("passwordTab");
const smsTab = useTemplateRef<HTMLButtonElement>("smsTab");

const controller = createSchoolLoginController(state, auth.authApi, {
  h5: () => auth.isH5,
  generation: () => auth.generation,
  onAuthenticated: async (credential) => {
    await auth.applySchoolLogin(credential);
  },
});

const copy = computed(() => {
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
    intro: "使用四川农业大学统一身份认证登录，首次登录自动创建账号。",
  };
});

const busy = computed(() => state.pending !== "");
const identityDisabled = computed(
  () => busy.value && state.pending !== "creating" && state.pending !== "refreshing",
);
const challenge = computed(() => state.transaction?.challenge);
const processing = computed(
  () => state.transaction?.status === "processing" || state.uncertain,
);
const waiting = computed(
  () =>
    state.transaction?.status === "waiting" &&
    !state.uncertain &&
    (Boolean(challenge.value) || (state.method === "sms" && state.smsSent)),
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
    !state.smsSendUncertain &&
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
      state.smsCode.trim().length > 0 &&
      state.smsSent &&
      state.smsSentPhone === phone
    );
  }
  return (
    Boolean(challenge.value) &&
    !state.imageFailed &&
    state.account.trim().length > 0 &&
    state.password.length > 0 &&
    state.captcha.trim().length > 0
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

function goBack() {
  const target = resolveReturnTarget(props.returnTo);
  if (target) {
    void router.replace(target);
    return;
  }
  if (props.entry === "campus") {
    void router.replace("/profile");
    return;
  }
  if (typeof window !== "undefined" && window.history.length > 1) {
    router.back();
    return;
  }
  void router.replace("/");
}

async function focusField(field: SchoolLoginField) {
  await nextTick();
  const map: Record<SchoolLoginField, HTMLInputElement | null> = {
    account: accountInput.value,
    phone: phoneInput.value,
    password: passwordInput.value,
    captcha: captchaInput.value,
    smsCode: smsCodeInput.value,
  };
  map[field]?.focus();
}

function switchMethod(method: SchoolLoginMethod) {
  if (busy.value) return;
  showPassword.value = false;
  void controller.switchMethod(method);
}

async function onMethodTabKeydown(
  method: SchoolLoginMethod,
  event: KeyboardEvent,
) {
  let target: SchoolLoginMethod | null = null;
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    target = method === "password" ? "sms" : "password";
  } else if (event.key === "Home") {
    target = "password";
  } else if (event.key === "End") {
    target = "sms";
  }
  if (!target) return;
  event.preventDefault();
  if (busy.value) return;
  switchMethod(target);
  await nextTick();
  (target === "password" ? passwordTab : smsTab).value?.focus();
}

function openPolicyModal() {
  if (!state.policy) return;
  policyModalOpen.value = true;
  void nextTick(() => {
    const dialog = policyDialog.value;
    if (!dialog) return;
    if (typeof dialog.showModal === "function") {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
  });
}

function closePolicyModal() {
  const dialog = policyDialog.value;
  if (dialog) {
    if (typeof dialog.close === "function" && dialog.open) {
      dialog.close();
    } else {
      dialog.removeAttribute("open");
    }
  }
  policyModalOpen.value = false;
}

async function sendSms() {
  if (!canSendSms.value) return;
  const ok = await controller.sendSms();
  if (ok) {
    await focusField("smsCode");
    return;
  }
  const invalid = (["phone", "captcha"] as const).find(
    (field) => Boolean(state.fieldErrors[field]),
  );
  if (invalid) await focusField(invalid);
}

async function handleSubmit() {
  if (busy.value) return;
  const ok = await controller.submit();
  if (ok && auth.authenticated) {
    goBack();
    return;
  }
  const order: readonly SchoolLoginField[] =
    state.method === "sms"
      ? ["phone", "captcha", "smsCode"]
      : ["account", "password", "captcha"];
  const invalid = order.find((field) => Boolean(state.fieldErrors[field]));
  if (invalid) await focusField(invalid);
}

function onFieldEnter(nextField: SchoolLoginField | "submit", event: KeyboardEvent) {
  if (event.isComposing) return;
  if (nextField === "submit") return;
  event.preventDefault();
  void focusField(nextField);
}

function refreshCaptcha() {
  if (busy.value || state.transaction?.status !== "waiting") return;
  void controller.refresh();
}

watch(
  () => auth.authenticated,
  (authed) => {
    if (auth.apiConfigured && !authed && !state.pending && !state.transaction) {
      void controller.show();
    }
  },
);

onMounted(() => {
  if (auth.apiConfigured && !auth.authenticated) {
    void controller.show();
  }
});

onBeforeUnmount(() => {
  closePolicyModal();
  controller.hide(true);
});
</script>

<template>
  <section class="hhr-auth-card" aria-label="学校统一身份认证登录">
    <span class="hhr-eyebrow">{{ copy.eyebrow }}</span>
    <h1 class="hhr-card-title">{{ copy.heading }}</h1>

    <template v-if="!auth.apiConfigured">
      <div class="hhr-feedback hhr-feedback--warning" role="status">
        <span>当前预览版未配置测试服务地址，暂不可发起登录请求。</span>
      </div>
      <button
        type="button"
        class="hhr-btn hhr-btn--secondary hhr-btn--full"
        @click="goBack"
      >
        返回继续浏览
      </button>
    </template>

    <template v-else-if="auth.authenticated">
      <p class="hhr-card-intro">
        已登录：{{ auth.nickname }}（{{
          campusSummary
        }}）。你可以直接继续浏览，或退出当前账号。
      </p>

      <div
        v-if="auth.storageDegraded"
        class="hhr-feedback hhr-feedback--warning"
        role="status"
      >
        <span
          >当前设备安全存储不可用，本次登录仅在内存保留；重启应用后需要重新登录。</span
        >
      </div>

      <div
        v-if="auth.logoutNotice"
        class="hhr-feedback"
        :class="{
          'hhr-feedback--error': auth.logoutCleanupUnconfirmed,
          'hhr-feedback--warning':
            !auth.logoutCleanupUnconfirmed && auth.logoutRemoteUnconfirmed,
        }"
        :role="auth.logoutCleanupUnconfirmed ? 'alert' : 'status'"
      >
        <span>{{ auth.logoutNotice }}</span>
      </div>

      <div class="hhr-actions-row">
        <button type="button" class="hhr-btn hhr-btn--primary" @click="goBack">
          继续浏览
        </button>
        <button
          type="button"
          class="hhr-btn hhr-btn--secondary"
          :disabled="auth.logoutPending"
          @click="auth.logout()"
        >
          {{ auth.logoutPending ? "正在退出…" : "退出登录" }}
        </button>
      </div>
    </template>

    <template v-else>
      <p class="hhr-card-intro">{{ copy.intro }}</p>

      <div
        v-if="auth.logoutNotice"
        class="hhr-feedback"
        :class="{
          'hhr-feedback--error': auth.logoutCleanupUnconfirmed,
          'hhr-feedback--warning':
            !auth.logoutCleanupUnconfirmed && auth.logoutRemoteUnconfirmed,
        }"
        :role="auth.logoutCleanupUnconfirmed ? 'alert' : 'status'"
      >
        <span>{{ auth.logoutNotice }}</span>
        <button
          v-if="auth.logoutRemoteUnconfirmed"
          type="button"
          class="hhr-btn hhr-btn--soft hhr-btn--compact"
          :disabled="auth.logoutPending"
          @click="auth.retryLogout()"
        >
          重试撤销远端会话
        </button>
      </div>

      <div v-if="state.policyFailed && !state.policy" class="hhr-feedback hhr-feedback--error" role="alert">
        <span>{{ state.message || "认证说明加载失败，请重试。" }}</span>
        <button
          type="button"
          class="hhr-btn hhr-btn--secondary hhr-btn--compact"
          :disabled="busy"
          @click="controller.restart()"
        >
          重新加载说明
        </button>
      </div>

      <template v-else>
        <div
          v-if="waiting || (state.smsSent && state.pending === 'refreshing')"
          class="hhr-method-tabs"
          role="tablist"
          aria-label="登录方式"
        >
          <button
            id="school-tab-password"
            ref="passwordTab"
            type="button"
            role="tab"
            class="hhr-method-tab"
            :class="{ 'is-active': state.method === 'password' }"
            :aria-selected="state.method === 'password'"
            aria-controls="school-login-form-panel"
            :tabindex="state.method === 'password' ? 0 : -1"
            @click="switchMethod('password')"
            @keydown="onMethodTabKeydown('password', $event)"
          >
            密码登录
          </button>
          <button
            id="school-tab-sms"
            ref="smsTab"
            type="button"
            role="tab"
            class="hhr-method-tab"
            :class="{ 'is-active': state.method === 'sms' }"
            :aria-selected="state.method === 'sms'"
            aria-controls="school-login-form-panel"
            :tabindex="state.method === 'sms' ? 0 : -1"
            @click="switchMethod('sms')"
            @keydown="onMethodTabKeydown('sms', $event)"
          >
            短信登录
          </button>
        </div>

        <form
          v-if="waiting"
          id="school-login-form-panel"
          class="hhr-form"
          method="POST"
          role="tabpanel"
          :aria-labelledby="
            state.method === 'sms' ? 'school-tab-sms' : 'school-tab-password'
          "
          novalidate
          @submit.prevent="handleSubmit"
        >
          <template v-if="state.method === 'password'">
            <div class="hhr-field">
              <label for="school-account" class="hhr-field__label">学号</label>
              <input
                id="school-account"
                ref="accountInput"
                name="account"
                type="text"
                class="hhr-input"
                placeholder="请输入学号"
                :value="state.account"
                :disabled="identityDisabled"
                maxlength="128"
                autocomplete="username"
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                enterkeyhint="next"
                required
                :aria-invalid="state.fieldErrors.account ? 'true' : undefined"
                :aria-describedby="
                  state.fieldErrors.account ? 'school-account-error' : undefined
                "
                @input="
                  controller.edit(
                    'account',
                    ($event.target as HTMLInputElement).value,
                  )
                "
                @keydown.enter="onFieldEnter('password', $event)"
              />
              <p
                v-if="state.fieldErrors.account"
                id="school-account-error"
                class="hhr-field__error"
                role="alert"
              >
                {{ state.fieldErrors.account }}
              </p>
            </div>

            <div class="hhr-field">
              <label for="school-password" class="hhr-field__label"
                >统一身份认证密码</label
              >
              <div class="hhr-input-wrap">
                <input
                  id="school-password"
                  ref="passwordInput"
                  name="password"
                  :type="showPassword ? 'text' : 'password'"
                  class="hhr-input"
                  placeholder="请输入统一身份认证密码"
                  :value="state.password"
                  :disabled="identityDisabled"
                  maxlength="512"
                  autocomplete="current-password"
                  enterkeyhint="next"
                  required
                  :aria-invalid="state.fieldErrors.password ? 'true' : undefined"
                  :aria-describedby="
                    state.fieldErrors.password
                      ? 'school-password-error'
                      : undefined
                  "
                  @input="
                    controller.edit(
                      'password',
                      ($event.target as HTMLInputElement).value,
                    )
                  "
                  @keydown.enter="onFieldEnter('captcha', $event)"
                />
                <button
                  type="button"
                  class="hhr-btn hhr-btn--soft hhr-btn--compact"
                  :aria-pressed="showPassword"
                  :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                  @click="showPassword = !showPassword"
                >
                  <EyeOff v-if="showPassword" :size="18" aria-hidden="true" />
                  <Eye v-else :size="18" aria-hidden="true" />
                </button>
              </div>
              <p
                v-if="state.fieldErrors.password"
                id="school-password-error"
                class="hhr-field__error"
                role="alert"
              >
                {{ state.fieldErrors.password }}
              </p>
            </div>
          </template>

          <template v-else>
            <div class="hhr-field">
              <label for="school-phone" class="hhr-field__label">手机号</label>
              <span id="school-phone-hint" class="hhr-field__hint"
                >请输入学校统一身份认证已绑定的 11 位手机号</span
              >
              <input
                id="school-phone"
                ref="phoneInput"
                name="phone"
                type="tel"
                inputmode="tel"
                class="hhr-input"
                placeholder="请输入学校已绑定手机号"
                :value="state.phone"
                :disabled="identityDisabled"
                maxlength="11"
                autocomplete="tel"
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                enterkeyhint="next"
                required
                :aria-invalid="state.fieldErrors.phone ? 'true' : undefined"
                :aria-describedby="
                  state.fieldErrors.phone
                    ? 'school-phone-hint school-phone-error'
                    : 'school-phone-hint'
                "
                @input="
                  controller.edit(
                    'phone',
                    ($event.target as HTMLInputElement).value,
                  )
                "
                @keydown.enter="
                  onFieldEnter(challenge ? 'captcha' : 'smsCode', $event)
                "
              />
              <p
                v-if="state.fieldErrors.phone"
                id="school-phone-error"
                class="hhr-field__error"
                role="alert"
              >
                {{ state.fieldErrors.phone }}
              </p>
            </div>
          </template>

          <div v-if="challenge" class="hhr-field">
            <label for="school-captcha" class="hhr-field__label">{{
              state.method === "sms" ? "图形验证码" : "验证码"
            }}</label>
            <div class="hhr-captcha-row">
              <div class="hhr-captcha-row__input">
                <input
                  id="school-captcha"
                  ref="captchaInput"
                  name="captcha"
                  type="text"
                  class="hhr-input"
                  placeholder="请输入图中验证码"
                  :value="state.captcha"
                  :disabled="busy"
                  maxlength="32"
                  autocomplete="off"
                  autocorrect="off"
                  autocapitalize="none"
                  spellcheck="false"
                  :enterkeyhint="state.method === 'sms' ? 'next' : 'done'"
                  required
                  :aria-invalid="state.fieldErrors.captcha ? 'true' : undefined"
                  :aria-describedby="
                    state.fieldErrors.captcha
                      ? 'school-captcha-error'
                      : undefined
                  "
                  @input="
                    controller.edit(
                      'captcha',
                      ($event.target as HTMLInputElement).value,
                    )
                  "
                  @keydown.enter="
                    state.method === 'sms' && !$event.isComposing
                      ? ($event.preventDefault(), sendSms())
                      : undefined
                  "
                />
              </div>
              <button
                type="button"
                class="hhr-captcha-trigger"
                aria-label="验证码图片，点击换一张"
                :disabled="busy"
                @click="refreshCaptcha"
              >
                <img
                  class="hhr-captcha-img"
                  :src="challenge.imageDataUrl"
                  alt=""
                  @error="controller.imageError()"
                />
              </button>
              <button
                type="button"
                class="hhr-btn hhr-btn--secondary hhr-btn--compact"
                :disabled="busy"
                @click="refreshCaptcha"
              >
                <RefreshCw :size="15" aria-hidden="true" />
                换一张
              </button>
            </div>
            <p
              v-if="state.fieldErrors.captcha"
              id="school-captcha-error"
              class="hhr-field__error"
              role="alert"
            >
              {{ state.fieldErrors.captcha }}
            </p>
          </div>

          <div v-if="state.method === 'sms'" class="hhr-field">
            <label for="school-sms-code" class="hhr-field__label"
              >短信验证码</label
            >
            <span id="school-sms-hint" class="hhr-field__hint"
              >先填写手机号与图形验证码获取短信，收到后输入短信验证码</span
            >
            <div class="hhr-sms-row">
              <div class="hhr-sms-row__input">
                <input
                  id="school-sms-code"
                  ref="smsCodeInput"
                  name="smsCode"
                  type="text"
                  inputmode="numeric"
                  autocomplete="one-time-code"
                  autocorrect="off"
                  autocapitalize="none"
                  spellcheck="false"
                  enterkeyhint="done"
                  class="hhr-input"
                  placeholder="请输入短信验证码"
                  :value="state.smsCode"
                  :disabled="busy"
                  maxlength="32"
                  required
                  :aria-invalid="state.fieldErrors.smsCode ? 'true' : undefined"
                  :aria-describedby="
                    state.fieldErrors.smsCode
                      ? 'school-sms-hint school-sms-error'
                      : 'school-sms-hint'
                  "
                  @input="
                    controller.edit(
                      'smsCode',
                      ($event.target as HTMLInputElement).value,
                    )
                  "
                />
              </div>
              <button
                type="button"
                class="hhr-btn hhr-btn--secondary"
                :disabled="!canSendSms"
                @click="sendSms"
              >
                {{
                  state.pending === "sendingSms"
                    ? "发送中…"
                    : state.smsCooldownSeconds > 0
                      ? `${state.smsCooldownSeconds}s 后重发`
                      : state.smsSent && !challenge
                        ? "获取图形码"
                        : state.smsSent
                          ? "重新发送"
                          : "获取验证码"
                }}
              </button>
            </div>
            <p
              v-if="state.fieldErrors.smsCode"
              id="school-sms-error"
              class="hhr-field__error"
              role="alert"
            >
              {{ state.fieldErrors.smsCode }}
            </p>
          </div>

          <div v-if="state.policy" class="hhr-policy-box">
            <div class="hhr-policy-box__head">
              <span class="hhr-policy-box__title">统一身份认证说明</span>
              <button
                type="button"
                class="hhr-text-link"
                @click="openPolicyModal"
              >
                查看完整说明
              </button>
            </div>
            <span class="hhr-card-intro"
              >1. 使用四川农业大学统一身份认证登录。</span
            >
            <span class="hhr-card-intro"
              >2. 密码、验证码仅用于本次认证，不会在本地保存。</span
            >
          </div>

          <label v-if="state.policy" class="hhr-consent-row">
            <input
              id="school-consent"
              name="consent"
              type="checkbox"
              class="hhr-consent-checkbox"
              :checked="state.consented"
              :disabled="busy"
              @change="
                controller.setConsented(
                  ($event.target as HTMLInputElement).checked,
                )
              "
            />
            <span class="hhr-consent-label"
              >我已阅读并同意上述统一身份认证说明</span
            >
          </label>

          <button
            type="submit"
            class="hhr-btn hhr-btn--primary hhr-btn--full"
            :disabled="!canSubmit"
          >
            {{ state.pending === "submitting" ? "正在验证登录…" : "学校账号登录" }}
          </button>
        </form>

        <div
          v-else-if="
            state.pending === 'loading' || state.pending === 'creating'
          "
          class="hhr-feedback"
          role="status"
          aria-live="polite"
        >
          <span>正在获取统一身份认证说明与验证码…</span>
        </div>

        <div
          v-if="state.message"
          class="hhr-feedback"
          :class="{ 'hhr-feedback--error': isErrorFeedback }"
          :role="isErrorFeedback ? 'alert' : 'status'"
          aria-live="polite"
        >
          <span>{{ state.message }}</span>
        </div>

        <div v-if="processing" class="hhr-actions-row">
          <button
            v-if="state.uncertain && !state.smsSendUncertain"
            type="button"
            class="hhr-btn hhr-btn--secondary"
            :disabled="busy"
            @click="controller.query()"
          >
            {{ state.pending === "querying" ? "查询中…" : "查询本次结果" }}
          </button>
          <button
            type="button"
            class="hhr-btn hhr-btn--soft"
            :disabled="state.pending === 'cancelling'"
            @click="controller.cancel()"
          >
            {{ state.pending === "cancelling" ? "取消中…" : "取消本次登录" }}
          </button>
        </div>

        <div
          v-else-if="
            ended || needRestart || state.creationFailed || state.imageFailed
          "
          class="hhr-actions-row"
        >
          <button
            type="button"
            class="hhr-btn hhr-btn--secondary"
            :disabled="busy"
            @click="controller.restart()"
          >
            {{
              state.pending === "creating" ? "正在获取验证码…" : "重新获取验证码"
            }}
          </button>
        </div>
      </template>

      <button
        type="button"
        class="hhr-btn hhr-btn--soft hhr-btn--full"
        :disabled="busy"
        @click="goBack"
      >
        暂不登录，返回继续浏览
      </button>
    </template>

    <dialog
      ref="policyDialog"
      class="hhr-dialog"
      aria-labelledby="school-policy-dialog-title"
      @close="policyModalOpen = false"
    >
      <div class="hhr-dialog__head">
        <h1 id="school-policy-dialog-title" class="hhr-dialog__title">
          统一身份认证说明
        </h1>
        <button
          type="button"
          class="hhr-btn hhr-btn--soft hhr-btn--compact"
          @click="closePolicyModal"
        >
          关闭
        </button>
      </div>
      <div v-if="state.policy" class="hhr-dialog__body">
        {{ state.policy.content }}
      </div>
    </dialog>
  </section>
</template>
