<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { colleges } from "../data/colleges";
import ResourceImage from "./ResourceImage.vue";

const props = withDefaults(
  defineProps<{
    collegeId: string;
    size?: number;
    decorative?: boolean;
    picker?: boolean;
    compact?: boolean;
  }>(),
  { size: 40, decorative: false },
);
const college = computed(() =>
  colleges.find((item) => item.id === props.collegeId),
);
const failed = ref(false);

/**
 * 画布不是 1:1 且图案贴到画布边缘的素材。
 * 用 aspectFill 会从两侧裁掉图案本身，只能非等比铺满整个圆框。
 */
const stretchToFill = new Set([
  "economics",
  "information-engineering",
  "life-science",
]);
/** 画布带不透明白底的素材：白底用 multiply 融进圆框底色，避免露出白色空白。 */
const opaqueWhiteCanvas = new Set([
  "economics",
  "information-engineering",
  "life-science",
]);
/** 图案本身很浅，需要深色圆底才看得清。 */
const lightArtwork = new Set(["resources", "science"]);

const hasEmblem = computed(
  () => Boolean(college.value?.emblem) && !failed.value,
);
// 艺传院徽的尖角贴着透明画布边缘，等比内缩后才能在圆框中保留完整轮廓。
const insetArtwork = computed(() => props.collegeId === "arts-media");
/** 深色圆底：白色透明院徽与浅色图案都靠它拉开对比。 */
const darkBackdrop = computed(
  () =>
    Boolean(college.value?.whiteArtwork) || lightArtwork.has(props.collegeId),
);
const mode = computed<"aspectFit" | "aspectFill" | "scaleToFill">(() => {
  // 白色透明院徽裁切会切掉图案，深色圆底已足够，保留完整缩放。
  if (college.value?.whiteArtwork || insetArtwork.value) return "aspectFit";
  return stretchToFill.has(props.collegeId) ? "scaleToFill" : "aspectFill";
});
watch(
  () => props.collegeId,
  () => {
    failed.value = false;
  },
);
</script>

<template>
  <view
    class="college-emblem"
    :class="{
      'college-emblem--picker': picker,
      'college-emblem--compact': picker && compact,
      'college-emblem--white': picker && darkBackdrop && !failed,
    }"
    :style="picker ? undefined : { width: `${size}px`, height: `${size}px` }"
  >
    <ResourceImage
      :class="{
        'college-emblem__image--fill': picker && hasEmblem,
        'college-emblem__image--inset': picker && hasEmblem && insetArtwork,
        'college-emblem__image--blend':
          picker && opaqueWhiteCanvas.has(collegeId),
      }"
      :src="college?.emblem"
      :label="college ? `${college.name}院徽` : '未知学院'"
      :fallback="
        college ? (picker ? college.name[0] : college.name) : '未知学院'
      "
      :initial="picker"
      :white-artwork="!picker && college?.whiteArtwork"
      :mode="picker && hasEmblem ? mode : undefined"
      :size="picker ? (compact ? 26 : 40) : size"
      :small-size="picker ? (compact ? 26 : 28) : size"
      :decorative="decorative"
      @error="failed = true"
    />
  </view>
</template>

<style scoped>
.college-emblem {
  display: inline-flex;
  flex-shrink: 0;
  box-sizing: border-box;
}
/*
 * 圆框铺满：裁切掉方形图片的四角，图片按 mode 铺到 1px 边框内侧。
 * 底色不用 --hhr-color-surface，否则未铺满时会露出白色月牙。
 */
.college-emblem--picker {
  position: relative;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  padding: 3px;
  border: 1px solid var(--hhr-color-line);
  border-radius: 50%;
  overflow: hidden;
  background: var(--hhr-color-brand-soft);
}
.college-emblem--compact {
  width: 32px;
  height: 32px;
  padding: 2px;
}
.college-emblem--white {
  background: var(--hhr-color-brand);
}
.college-emblem--picker .college-emblem__image--fill {
  position: absolute;
  inset: 0;
  width: auto;
  height: auto;
}
.college-emblem--picker .college-emblem__image--inset {
  inset: 10%;
}
/* 不透明白底融入圆框底色，只保留图案本身的颜色。 */
.college-emblem__image--blend {
  mix-blend-mode: multiply;
}
@media (max-width: 767px) {
  .college-emblem--picker {
    width: 36px;
    height: 36px;
  }
  .college-emblem--compact {
    width: 32px;
    height: 32px;
  }
}
</style>
