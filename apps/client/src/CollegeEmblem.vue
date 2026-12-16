<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { collegeItems } from "./colleges";

const props = withDefaults(
  defineProps<{
    collegeId: string;
    size?: number;
    compact?: boolean;
  }>(),
  { size: 40, compact: false },
);

const failed = ref(false);
const college = computed(() =>
  collegeItems.find((item) => item.id === props.collegeId),
);

const opaqueWhiteCanvas = new Set([
  "economics",
  "information-engineering",
  "life-science",
]);
const lightArtwork = new Set(["resources", "science"]);
const stretchToFill = new Set(["economics", "life-science"]);

const hasEmblem = computed(
  () => Boolean(college.value?.emblem) && !failed.value,
);
const darkBackdrop = computed(
  () =>
    Boolean(college.value?.whiteArtwork) || lightArtwork.has(props.collegeId),
);
const insetArtwork = computed(() => props.collegeId === "arts-media");

watch(
  () => props.collegeId,
  () => {
    failed.value = false;
  },
);
</script>

<template>
  <span
    class="college-emblem"
    :class="{
      'college-emblem--compact': compact,
      'college-emblem--dark': darkBackdrop && hasEmblem,
    }"
    :style="{ width: `${size}px`, height: `${size}px` }"
    aria-hidden="true"
  >
    <img
      v-if="hasEmblem && college?.emblem"
      :src="college.emblem"
      alt=""
      draggable="false"
      class="college-emblem__img"
      :class="{
        'college-emblem__img--contain':
          college.whiteArtwork || insetArtwork,
        'college-emblem__img--fill': stretchToFill.has(collegeId),
        'college-emblem__img--inset': insetArtwork,
        'college-emblem__img--blend': opaqueWhiteCanvas.has(collegeId),
      }"
      @error="failed = true"
    />
    <span v-else class="college-emblem__fallback">{{
      college ? college.name[0] : "院"
    }}</span>
  </span>
</template>

<style scoped>
.college-emblem {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  border-radius: 50%;
  border: 1px solid var(--hhr-color-line);
  background: var(--hhr-color-brand-soft);
  overflow: hidden;
  box-sizing: border-box;
}

.college-emblem--dark {
  background: var(--hhr-color-brand);
}

.college-emblem__img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.college-emblem__img--contain {
  object-fit: contain;
  padding: 2px;
}

.college-emblem__img--fill {
  object-fit: fill;
}

.college-emblem__img--inset {
  padding: 4px;
}

.college-emblem__img--blend {
  mix-blend-mode: multiply;
}

.college-emblem__fallback {
  font-family: var(--hhr-font-display);
  font-size: 16px;
  font-weight: 600;
  color: var(--hhr-color-brand);
  line-height: 1;
}

.college-emblem--compact .college-emblem__fallback {
  font-size: 14px;
}
</style>
