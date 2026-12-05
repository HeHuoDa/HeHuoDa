<script setup lang="ts">
import { computed } from "vue";
import { resolveIcon } from "./app-icons";

const props = withDefaults(
  defineProps<{
    name: string;
    size?: number;
    color?: string;
    label?: string;
  }>(),
  { size: 24, color: undefined, label: "" },
);
const glyph = computed(() => resolveIcon(props.name));
const nativeIcon = computed(() => {
  // #ifdef APP-PLUS
  // Android 有签名包未能显示内嵌字体字形；个人入口用随包 PNG。
  if (["star", "bell", "leaf"].includes(props.name))
    return `/static/icons/${props.name}-brand.png`;
  // #endif
  return undefined;
});
</script>

<template>
  <image
    v-if="nativeIcon"
    class="app-icon-image"
    :src="nativeIcon"
    :style="{ width: `${size}px`, height: `${size}px` }"
    mode="aspectFit"
    :alt="label"
    :aria-hidden="!label"
    :aria-label="label || undefined"
    :role="label ? 'img' : undefined"
  />
  <text
    v-else
    class="app-icon"
    :style="{ fontSize: `${size}px`, color }"
    :aria-hidden="!label"
    :aria-label="label || undefined"
    :role="label ? 'img' : undefined"
    >{{ glyph }}</text
  >
</template>

<style scoped>
.app-icon-image {
  display: inline-block;
  flex-shrink: 0;
  vertical-align: middle;
}
.app-icon {
  display: inline-block;
  flex-shrink: 0;
  width: 1em;
  height: 1em;
  overflow: hidden;
  font-family: "HeHuoDa Icons", sans-serif;
  font-weight: normal;
  font-style: normal;
  line-height: 1;
  text-align: center;
  vertical-align: middle;
}
</style>
