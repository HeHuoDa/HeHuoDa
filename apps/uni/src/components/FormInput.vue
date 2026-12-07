<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import FormButton from "./FormButton.vue";
// #ifdef H5
import NativeTextControl from "../forms/NativeTextControl.h5.vue";
// #endif
const props = withDefaults(
  defineProps<{
    id: string;
    label: string;
    modelValue: string;
    error?: string;
    hint?: string;
    placeholder?: string;
    secret?: boolean;
    multiline?: boolean;
    type?: "text" | "number" | "digit";
    focus?: boolean;
    disabled?: boolean;
    loading?: boolean;
    maxlength?: number;
    adjustPosition?: boolean;
    autocomplete?: string;
    email?: boolean;
    tel?: boolean;
    numeric?: boolean;
    confirmType?: "send" | "search" | "next" | "go" | "done";
    /** 只保留无障碍名称，不渲染框上标签；默认关闭，其他表单外观不变。 */
    hideLabel?: boolean;
    /** 标签左侧展示短绿色竖线；默认关闭。 */
    labelAccent?: boolean;
    /** 密码可见性用眼睛图标而非文字；默认关闭。 */
    revealIcon?: boolean;
  }>(),
  {
    type: "text",
    maxlength: -1,
    adjustPosition: true,
    error: "",
    hint: "",
    placeholder: "",
    autocomplete: "off",
    confirmType: "done",
  },
);
const emit = defineEmits<{
  "update:modelValue": [value: string];
  input: [value: string];
  change: [value: string];
  focus: [];
  blur: [];
  confirm: [];
}>();
const visible = ref(false);
const focused = ref(false);
const disabled = computed(() => props.disabled || props.loading);
watch(
  () => props.focus,
  (value) => {
    focused.value = !!value;
  },
  { immediate: true },
);
function input(event: unknown) {
  if (disabled.value) return;
  const value = (event as { detail?: { value?: unknown } })?.detail?.value;
  if (typeof value !== "string") return;
  // 包括密码在内的所有输入均保留原值，规范化由消费表单决定。
  emit("update:modelValue", value);
  emit("input", value);
}
async function reveal() {
  if (disabled.value) return;
  visible.value = !visible.value;
  focused.value = false;
  await nextTick();
  focused.value = true;
}
function blur(event: unknown) {
  focused.value = false;
  emit("blur");
  const value = (event as { detail?: { value?: unknown } })?.detail?.value;
  emit("change", typeof value === "string" ? value : props.modelValue);
}
</script>

<template>
  <view :id="`${id}-field`" class="hhr-form-field">
    <label
      v-if="!hideLabel"
      :for="id"
      class="hhr-form-label"
      :class="{ 'hhr-form-label--accent': labelAccent }"
      ><view
        v-if="labelAccent"
        class="hhr-form-label__bar"
        aria-hidden="true"
      />{{ label }}</label
    >
    <view
      class="hhr-form-input-row"
      :class="{ 'has-error': error, 'is-disabled': disabled }"
    >
      <slot name="prefix" />
      <!-- #ifdef H5 -->
      <NativeTextControl
        :id="id"
        :model-value="modelValue"
        :multiline="multiline"
        :password="secret && !visible"
        :type="email ? 'email' : tel ? 'tel' : type === 'digit' ? 'text' : type"
        :inputmode="
          email
            ? 'email'
            : tel
              ? 'tel'
              : numeric
                ? 'numeric'
                : type === 'digit'
                  ? 'decimal'
                  : undefined
        "
        :autocomplete="autocomplete"
        :placeholder="placeholder"
        :focus="focused"
        :disabled="disabled"
        :maxlength="maxlength"
        :enterkeyhint="confirmType"
        :aria-invalid="!!error"
        :aria-label="label"
        :aria-describedby="
          error ? `${id}-error` : hint ? `${id}-hint` : undefined
        "
        class="hhr-input"
        :class="{ 'hhr-form-textarea': multiline }"
        @input="input"
        @focus="
          focused = true;
          emit('focus');
        "
        @blur="blur"
        @confirm="emit('confirm')"
      />
      <!-- #endif -->
      <!-- #ifndef H5 -->
      <!-- App-Plus 无浏览器 DOM 适配器，沿用 uni 原生 input/textarea；微信小程序已按 ADR 0011 退役。 -->
      <textarea
        v-if="multiline"
        :id="id"
        :value="modelValue"
        :focus="focused"
        :disabled="disabled"
        :maxlength="maxlength"
        :placeholder="placeholder"
        :adjust-position="adjustPosition"
        :cursor-spacing="24"
        :show-confirm-bar="false"
        :aria-label="label"
        :aria-invalid="!!error"
        :aria-describedby="
          error ? `${id}-error` : hint ? `${id}-hint` : undefined
        "
        class="hhr-input hhr-form-textarea"
        @input="input"
        @focus="
          focused = true;
          emit('focus');
        "
        @blur="blur"
      />
      <input
        v-else
        :id="id"
        :value="modelValue"
        :type="tel || numeric ? 'number' : type"
        :password="secret && !visible"
        :focus="focused"
        :disabled="disabled"
        :maxlength="maxlength"
        :placeholder="placeholder"
        :adjust-position="adjustPosition"
        :cursor-spacing="24"
        :confirm-type="confirmType"
        :confirm-hold="confirmType === 'next'"
        :aria-label="label"
        :aria-invalid="!!error"
        :aria-describedby="
          error ? `${id}-error` : hint ? `${id}-hint` : undefined
        "
        class="hhr-input"
        @input="input"
        @focus="
          focused = true;
          emit('focus');
        "
        @blur="blur"
        @confirm="emit('confirm')"
      />
      <!-- #endif -->
      <FormButton
        v-if="secret && !multiline"
        variant="reveal"
        class="hhr-form-reveal"
        :disabled="disabled"
        :aria-label="visible ? '隐藏密码' : '显示密码'"
        :aria-pressed="visible"
        @click="reveal"
      >
        <view
          v-if="revealIcon"
          class="hhr-eye"
          :class="{ 'is-hidden': !visible }"
          aria-hidden="true"
        >
          <view class="hhr-eye__pupil"></view>
          <view class="hhr-eye__slash"></view>
        </view>
        <text v-else>{{ visible ? "隐藏" : "显示" }}</text>
      </FormButton>
      <slot />
    </view>
    <text
      v-if="error"
      :id="`${id}-error`"
      role="alert"
      class="hhr-form-error"
      >{{ error }}</text
    >
    <text v-else-if="hint" :id="`${id}-hint`" class="hhr-form-hint">{{
      hint
    }}</text>
  </view>
</template>

<style scoped>
/* 眼睛按钮：保持 44px 触控下限，图标用本地图形绘制，不依赖图标服务。 */
.hhr-form-label--accent {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.hhr-form-label__bar {
  width: 3px;
  height: 13px;
  border-radius: 2px;
  background: #246b45;
  flex-shrink: 0;
}
.hhr-form-reveal {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  min-height: 44px;
  padding: 0 8px;
}
.hhr-eye {
  position: relative;
  display: block;
  box-sizing: border-box;
  width: 20px;
  height: 13px;
  border: 1.6px solid;
  border-radius: 50%;
}
.hhr-eye__pupil {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 5px;
  height: 5px;
  margin: -2.5px 0 0 -2.5px;
  border-radius: 50%;
  background: currentColor;
}
.hhr-eye__slash {
  display: none;
  position: absolute;
  top: 50%;
  left: -3px;
  width: 24px;
  height: 1.6px;
  margin-top: -0.8px;
  background: currentColor;
  transform: rotate(-45deg);
}
.hhr-eye.is-hidden .hhr-eye__slash {
  display: block;
}
</style>
