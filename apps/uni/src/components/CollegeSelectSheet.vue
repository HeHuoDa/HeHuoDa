<script setup lang="ts">
/**
 * 底部四列学院多选弹窗（#254）：草稿态独立，只有「确定」才提交选择；
 * 关闭按钮、遮罩、Escape 与 Android 硬件返回都只关闭，不提交未确认草稿。
 * 弹窗栈与 H5 焦点/惰性隔离沿 FormDialog 的既有基础设施。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { onPageHide, onUnload } from "@dcloudio/uni-app";
import type { CollegeSelection } from "@hehuoda/client-domain/college-selection";
import { toggleCollegeSelection } from "@hehuoda/client-domain/college-selection";
import { colleges, type CollegeId } from "../data/colleges";
import CollegeEmblem from "./CollegeEmblem.vue";
import FormButton from "./FormButton.vue";
import { dialogStack } from "../navigation/dialog-stack";
// #ifdef H5
import { attachH5Dialog } from "../forms/dialog-h5";
// #endif

const props = defineProps<{
  open: boolean;
  selection: CollegeSelection;
}>();
const emit = defineEmits<{
  close: [];
  confirm: [value: CollegeSelection];
}>();
const root = ref();
const query = ref("");
const draft = ref<CollegeSelection>("all");
const height = ref<number>();
const top = ref(0);
let dispose = () => {};
let unregister = () => {};
let generation = 0;
const allIds = colleges.map((college) => college.id);
const selectedDraftIds = computed<readonly string[]>(() =>
  draft.value === "all" ? allIds : draft.value,
);
const filteredColleges = computed(() => {
  const keyword = query.value.trim();
  return keyword
    ? colleges.filter((college) => college.name.includes(keyword))
    : colleges;
});
const summary = computed(() =>
  draft.value === "all"
    ? `已选：全部 ${colleges.length} 个学院`
    : draft.value.length
      ? `已选 ${draft.value.length} 个学院`
      : "未选任何学院，确认后将提示尚未选择学院",
);
function close() {
  emit("close");
}
function confirm() {
  emit("confirm", draft.value === "all" ? "all" : [...draft.value]);
}
function toggle(id: CollegeId) {
  draft.value = toggleCollegeSelection(draft.value, id);
}
function toggleAll() {
  draft.value = draft.value === "all" ? [] : "all";
}
function reset() {
  query.value = "";
  draft.value = "all";
}
function keydown(
  event: { key: string; repeat?: boolean; preventDefault: () => void },
  action: () => void,
) {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  if (!event.repeat) action();
}
function onQueryInput(event: unknown) {
  query.value = (event as { detail?: { value?: string } })?.detail?.value ?? "";
}
function stop() {
  generation++;
  dispose();
  dispose = () => {};
  unregister();
  unregister = () => {};
}
watch(
  () => props.open,
  async (open) => {
    stop();
    if (!open) return;
    query.value = "";
    draft.value = props.selection === "all" ? "all" : [...props.selection];
    const current = generation;
    await nextTick();
    if (generation !== current || !props.open) return;
    unregister = dialogStack.register({
      id: "college-select-sheet",
      close,
      saving: () => false,
    });
    // #ifdef H5
    // 浏览器特有焦点/键盘/viewport 能力全部集中在 H5 适配器。
    dispose = attachH5Dialog(root.value, close, (value, offset) => {
      height.value = value;
      top.value = offset;
    });
    // #endif
    // #ifdef APP-PLUS
    // Android 原生层没有 DOM 适配器：按当前窗口高度算尺寸基准，
    // 软键盘弹出时 uni 会触发 onWindowResize，这里据此重算可视高度，
    // 保证四列学院网格滚动可达、底部操作按钮不被遮住。
    const update = () => {
      if (generation !== current) return;
      const info = uni.getWindowInfo();
      height.value = Math.max(0, info.windowHeight);
      top.value = 0;
    };
    uni.onWindowResize(update);
    update();
    const disposeResize = dispose;
    dispose = () => {
      disposeResize();
      uni.offWindowResize(update);
    };
    // #endif
  },
  { immediate: true },
);
function leave() {
  stop();
  if (props.open) close();
}
onPageHide(leave);
onUnload(leave);
onBeforeUnmount(stop);
</script>

<template>
  <view
    v-if="open"
    ref="root"
    class="hhr-dialog-overlay sheet"
    :style="{
      height: height === undefined ? undefined : `${height}px`,
      top: `${top}px`,
    }"
    role="dialog"
    aria-modal="true"
    aria-labelledby="college-select-sheet-title"
    tabindex="-1"
  >
    <view
      class="hhr-dialog-backdrop"
      @touchmove.stop.prevent
      @click.stop="close"
    />
    <view class="sheet__panel" @click.stop @touchmove.stop>
      <view class="sheet__handle" aria-hidden="true" />
      <view class="sheet__head">
        <view class="sheet__heading">
          <text id="college-select-sheet-title" class="sheet__title"
            >选择承办学院</text
          >
          <text class="sheet__summary" role="status" aria-live="polite">{{
            summary
          }}</text>
        </view>
        <view
          class="sheet__close"
          role="button"
          tabindex="0"
          aria-label="关闭学院选择面板"
          @click="close"
          @keydown="keydown($event, close)"
          >×</view
        >
      </view>
      <view class="sheet__toolbar">
        <view class="sheet__search-box">
          <view class="sheet__search-icon" aria-hidden="true" />
          <input
            :value="query"
            class="sheet__search-input"
            type="text"
            placeholder="搜索学院名称"
            aria-label="搜索学院名称"
            confirm-type="search"
            @input="onQueryInput"
          />
          <view
            v-if="query"
            class="sheet__search-clear"
            role="button"
            tabindex="0"
            aria-label="清空学院搜索关键词"
            @click="query = ''"
            @keydown="keydown($event, () => (query = ''))"
            >×</view
          >
        </view>
        <view
          class="sheet__all"
          :class="{ 'is-active': draft === 'all' }"
          role="button"
          tabindex="0"
          :aria-pressed="draft === 'all'"
          @click="toggleAll"
          @keydown="keydown($event, toggleAll)"
          >{{ draft === "all" ? "取消全选" : "全选" }}</view
        >
      </view>
      <scroll-view scroll-y class="hhr-dialog-body sheet__scroll">
        <view v-if="!filteredColleges.length" class="sheet__empty">
          <text>未找到匹配「{{ query }}」的学院</text>
        </view>
        <view v-else class="sheet__grid">
          <view
            v-for="college in filteredColleges"
            :key="college.id"
            class="sheet__cell"
            :class="{ 'is-selected': selectedDraftIds.includes(college.id) }"
            role="button"
            tabindex="0"
            :aria-label="college.name"
            :aria-pressed="selectedDraftIds.includes(college.id)"
            :data-college-id="college.id"
            @click="toggle(college.id)"
            @keydown="keydown($event, () => toggle(college.id))"
          >
            <view class="sheet__emblem" aria-hidden="true">
              <CollegeEmblem
                :college-id="college.id"
                decorative
                picker
                compact
              />
              <text
                v-if="selectedDraftIds.includes(college.id)"
                class="sheet__check"
                >✓</text
              >
            </view>
            <text class="sheet__name">{{ college.name }}</text>
          </view>
        </view>
      </scroll-view>
      <view class="sheet__actions">
        <FormButton variant="secondary" class="sheet__reset" @click="reset"
          >重置</FormButton
        >
        <FormButton class="sheet__confirm" @click="confirm">确定</FormButton>
      </view>
    </view>
  </view>
</template>

<style scoped>
.sheet {
  align-items: flex-end;
  justify-content: center;
}
.sheet__panel {
  position: relative;
  display: flex;
  width: 100%;
  max-width: 480px;
  max-height: 82vh;
  box-sizing: border-box;
  flex-direction: column;
  overflow: hidden;
  border-top-left-radius: var(--hhr-radius-panel);
  border-top-right-radius: var(--hhr-radius-panel);
  background: var(--hhr-color-surface);
  color: var(--hhr-color-ink);
  /* 面板内阻止滚动链传递到页面，不修改 html/body。 */
  overscroll-behavior: contain;
  box-shadow: 0 -8px 28px rgb(0 0 0 / 16%);
}
.sheet__handle {
  width: 36px;
  height: 4px;
  margin: 8px auto 0;
  flex-shrink: 0;
  border-radius: 999px;
  background: var(--hhr-color-line);
}
.sheet__head {
  display: flex;
  flex-shrink: 0;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px 8px;
}
.sheet__title {
  display: block;
  font-family: var(--hhr-font-display);
  font-size: 18px;
  font-weight: 600;
  line-height: 1.35;
}
.sheet__summary {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--hhr-color-brand);
}
.sheet__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  min-height: 44px;
  margin: -8px -8px 0 0;
  font-size: 22px;
  color: var(--hhr-color-muted);
  cursor: pointer;
}
.sheet__toolbar {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
  padding: 0 16px 12px;
  border-bottom: 1px solid var(--hhr-color-line);
}
.sheet__search-box {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 6px 0 12px;
  border: 1px solid var(--hhr-color-line);
  border-radius: 999px;
  background: var(--hhr-color-page);
}
.sheet__search-icon {
  position: relative;
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  border: 1.8px solid var(--hhr-color-muted);
  border-radius: 50%;
  transform: translate(-1px, -1px);
}
.sheet__search-icon::after {
  content: "";
  position: absolute;
  right: -4px;
  bottom: -4px;
  width: 5px;
  height: 1.8px;
  background: var(--hhr-color-muted);
  transform: rotate(45deg);
}
.sheet__search-input {
  flex: 1;
  min-width: 0;
  height: 36px;
  /* 16px 避免 iOS 聚焦时整页放大，输入框高度仍固定 36px 不改变布局。 */
  font-size: 16px;
  color: var(--hhr-color-ink);
  background: transparent;
}
.sheet__search-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  min-height: 44px;
  margin-right: -8px;
  font-size: 16px;
  color: var(--hhr-color-muted);
  cursor: pointer;
}
.sheet__all {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid var(--hhr-color-line);
  border-radius: 999px;
  background: var(--hhr-color-page);
  color: var(--hhr-color-ink);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.sheet__all.is-active {
  border-color: var(--hhr-color-brand);
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
}
/*
 * 滚动区需要确定高度：`scroll-view` 的 H5 实现把内层高度按内容计算并继承外层 max-height，
 * 仅用 flex 或 max-height 会让内层超出面板、盖住底部操作条。这里直接给固定可视高度
 * （52vh，且不超过面板 82vh 减头部与操作条后的剩余空间），内层绝对定位贴满并自行滚动。
 */
.sheet__scroll {
  --sheet-chrome: 206px;

  position: relative;
  height: 52vh;
  min-height: 200px;
  max-height: calc(82vh - var(--sheet-chrome));
  overflow: hidden;
}
.sheet__scroll .uni-scroll-view {
  position: absolute;
  inset: 0;
  height: auto;
  max-height: none;
}
.sheet__empty {
  padding: 40px 16px;
  font-size: 13px;
  color: var(--hhr-color-muted);
  text-align: center;
}
.sheet__grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  padding: 12px 16px 16px;
}
.sheet__cell {
  display: flex;
  min-height: 82px;
  box-sizing: border-box;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  padding: 8px 4px 6px;
  border: 1px solid var(--hhr-color-line);
  border-radius: var(--hhr-radius-control);
  background: var(--hhr-color-surface);
  cursor: pointer;
}
.sheet__cell.is-selected {
  border-color: var(--hhr-color-brand);
  background: var(--hhr-color-brand-soft);
}
.sheet__cell:focus-visible,
.sheet__close:focus-visible,
.sheet__search-clear:focus-visible,
.sheet__all:focus-visible {
  /* 与 base.css 一致：3px 品牌焦点色。 */
  outline: 3px solid var(--hhr-color-focus);
  outline-offset: 1px;
}
.sheet__emblem {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
}
.sheet__check {
  position: absolute;
  right: -4px;
  bottom: -2px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border: 1.5px solid var(--hhr-color-surface);
  border-radius: 50%;
  background: var(--hhr-color-brand);
  color: var(--hhr-color-surface);
  font-size: 10px;
  font-weight: 700;
}
.sheet__name {
  display: -webkit-box;
  overflow: hidden;
  font-size: 11px;
  line-height: 1.3;
  color: var(--hhr-color-ink);
  text-align: center;
  overflow-wrap: anywhere;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.sheet__actions {
  display: flex;
  flex-shrink: 0;
  gap: 10px;
  padding: 12px 16px
    max(14px, var(--hhr-dialog-safe-bottom, env(safe-area-inset-bottom, 0px)));
  border-top: 1px solid var(--hhr-color-line);
  background: var(--hhr-color-surface);
}
.sheet__actions > view,
.sheet__actions > button {
  flex: 1;
}
</style>
