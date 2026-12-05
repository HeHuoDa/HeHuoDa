<script setup lang="ts">
/**
 * 首页统一筛选大卡（#254）：顶栏入口 + 横滑院徽轨 + 柔化内联搜索 + 状态胶囊。
 * 学院目录来自本地静态资源，远端目录核验与请求由消费页的控制器负责。
 */
import {
  computed,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue";
import type { CollegeSelection } from "@hehuoda/client-domain/college-selection";
import { toggleCollegeSelection } from "@hehuoda/client-domain/college-selection";
import {
  statuses,
  type Status,
} from "@hehuoda/client-domain/competition-discovery";
import { colleges, collegeShortNames, type CollegeId } from "../data/colleges";
import CollegeEmblem from "./CollegeEmblem.vue";
import { createSearchScheduler } from "./search-debounce";

const props = defineProps<{
  hosts: CollegeSelection;
  status: Status | "";
  /** 输入框当前文本。 */
  search: string;
  /** 已生效的关键词筛选，用于判断清空是否需要立即恢复列表。 */
  committed: string;
}>();
const emit = defineEmits<{
  "update:hosts": [value: CollegeSelection];
  "update:status": [value: Status | ""];
  "update:search": [value: string];
  search: [value: string];
  "open-colleges": [];
}>();
const pills: { value: Status | ""; label: string }[] = [
  { value: "", label: "全部" },
  { value: "open", label: statuses.open },
  { value: "upcoming", label: statuses.upcoming },
  { value: "closed", label: statuses.closed },
  { value: "unknown", label: statuses.unknown },
  { value: "conflict", label: statuses.conflict },
];
const selectedIds = computed<readonly string[]>(() =>
  props.hosts === "all" ? [] : props.hosts,
);
const entryLabel = computed(() =>
  props.hosts === "all"
    ? "全部学院 ›"
    : props.hosts.length
      ? `已选 ${props.hosts.length} 项 ›`
      : "选择学院 ›",
);
// 滑轨右缘渐隐：滚到末端（scrolltolower）淡出，回滚后重新显示。
const railEnd = { college: Infinity, status: Infinity };
const railFade = reactive({ college: true, status: true });
type RailKey = keyof typeof railFade;
function onRailScroll(
  key: RailKey,
  event: { detail?: { scrollLeft?: number } },
) {
  const left = event.detail?.scrollLeft ?? 0;
  if (left < railEnd[key] - 6) railFade[key] = true;
}
function onRailEnd(key: RailKey, event: { detail?: { scrollLeft?: number } }) {
  if (typeof event.detail?.scrollLeft === "number")
    railEnd[key] = event.detail.scrollLeft;
  railFade[key] = false;
}
// H5 与 App-Plus 都用可聚焦 view 承担按钮角色，统一补 Enter/Space。
function keydown(
  event: { key: string; repeat?: boolean; preventDefault: () => void },
  action: () => void,
) {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  if (!event.repeat) action();
}
function toggle(id: CollegeId) {
  emit("update:hosts", toggleCollegeSelection(props.hosts, id));
}
function toggleAll() {
  emit("update:hosts", props.hosts === "all" ? [] : "all");
}
const scheduler = createSearchScheduler((value) => emit("search", value));
/** 组件自身发出的输入值，用于区分回写与真正的外部重置。 */
let typed = "";
function onSearchInput(event: unknown) {
  const value = (event as { detail?: { value?: string } })?.detail?.value ?? "";
  typed = value;
  emit("update:search", value);
  scheduler.input(value, props.committed);
}
function clearSearch() {
  typed = "";
  emit("update:search", "");
  scheduler.input("", props.committed);
}
function submitSearch() {
  typed = props.search;
  scheduler.submit(props.search);
}
const searchInput = ref<{ $el?: globalThis.HTMLElement }>();
// H5 的 uni 事件包装会丢掉 isComposing 和 keyCode，直接读取原生事件。
// confirmHold 避免 uni 的 keyup 确认事件在候选词提交时让输入框失焦。
const searchPlatformBindings = {
  // #ifdef H5
  confirmHold: true,
  // #endif
  // #ifdef APP-PLUS
  onConfirm: submitSearch,
  // #endif
};
// #ifdef H5
let searchElement: globalThis.HTMLElement | undefined;
onMounted(() => {
  searchElement = searchInput.value?.$el;
  searchElement?.addEventListener("keydown", scheduler.keydown);
});
onBeforeUnmount(() => {
  searchElement?.removeEventListener("keydown", scheduler.keydown);
});
// #endif
// 只有外部改输入框（页面重置、地址回填、返回恢复）才丢弃待执行的防抖，
// 否则旧计时器会在重置之后又把旧关键词写回地址与结果。
watch(
  () => props.search,
  (value) => {
    if (value === typed) return;
    scheduler.sync(value);
  },
  { immediate: true },
);
onBeforeUnmount(scheduler.dispose);
</script>

<template>
  <view class="hhr-panel filter-card" role="region" aria-label="比赛筛选">
    <view class="filter-card__head">
      <view class="filter-card__heading">
        <view class="filter-card__cap" aria-hidden="true">
          <view class="filter-card__cap-top" />
          <view class="filter-card__cap-base" />
          <view class="filter-card__cap-tassel" />
        </view>
        <text class="filter-card__title">学院筛选</text>
        <text class="filter-card__hint">可多选</text>
      </view>
      <view
        class="filter-card__entry"
        role="button"
        tabindex="0"
        :aria-label="`${entryLabel}，打开完整学院列表`"
        @click="emit('open-colleges')"
        @keydown="keydown($event, () => emit('open-colleges'))"
        >{{ entryLabel }}</view
      >
    </view>

    <view
      class="filter-card__rail-wrap"
      :class="{ 'is-at-end': !railFade.college }"
    >
      <scroll-view
        scroll-x
        class="filter-card__rail"
        :show-scrollbar="false"
        @scroll="onRailScroll('college', $event)"
        @scrolltolower="onRailEnd('college', $event)"
      >
        <view class="filter-card__track">
          <view
            class="rail-item rail-item--all"
            :class="{ 'is-selected': hosts === 'all' }"
            role="button"
            tabindex="0"
            aria-label="全部学院"
            :aria-pressed="hosts === 'all'"
            @click="toggleAll"
            @keydown="keydown($event, toggleAll)"
          >
            <view class="rail-item__circle" aria-hidden="true">
              <text>{{ hosts === "all" ? "✓" : "全" }}</text>
            </view>
            <text class="rail-item__name">全部</text>
          </view>
          <view
            v-for="college in colleges"
            :key="college.id"
            class="rail-item"
            :class="{ 'is-selected': selectedIds.includes(college.id) }"
            role="button"
            tabindex="0"
            :aria-label="college.name"
            :aria-pressed="selectedIds.includes(college.id)"
            :data-college-id="college.id"
            @click="toggle(college.id)"
            @keydown="keydown($event, () => toggle(college.id))"
          >
            <view class="rail-item__emblem" aria-hidden="true">
              <CollegeEmblem
                :college-id="college.id"
                decorative
                picker
                compact
              />
              <text
                v-if="selectedIds.includes(college.id)"
                class="rail-item__check"
                >✓</text
              >
            </view>
            <text class="rail-item__name" aria-hidden="true">{{
              collegeShortNames[college.id]
            }}</text>
          </view>
          <view
            class="rail-item rail-item--more"
            role="button"
            tabindex="0"
            aria-label="更多学院"
            @click="emit('open-colleges')"
            @keydown="keydown($event, () => emit('open-colleges'))"
          >
            <view class="rail-item__circle" aria-hidden="true">›</view>
            <text class="rail-item__name">更多</text>
          </view>
        </view>
      </scroll-view>
    </view>

    <view class="filter-card__divider" aria-hidden="true" />

    <view
      class="filter-card__search"
      role="search"
      aria-label="搜索比赛与状态筛选"
    >
      <view class="filter-card__search-box">
        <view class="search-box__icon" aria-hidden="true" />
        <input
          ref="searchInput"
          :value="search"
          class="search-box__input"
          type="text"
          :maxlength="100"
          placeholder="搜索比赛名称、届次"
          aria-label="搜索比赛名称、届次"
          confirm-type="search"
          v-bind="searchPlatformBindings"
          @compositionstart="scheduler.compositionStart"
          @compositionend="scheduler.compositionEnd"
          @input="onSearchInput"
        />
        <view
          v-if="search"
          class="search-box__clear"
          role="button"
          tabindex="0"
          aria-label="清空关键词"
          @click="clearSearch"
          @keydown="keydown($event, clearSearch)"
          >×</view
        >
        <view
          class="search-box__submit"
          role="button"
          tabindex="0"
          aria-label="搜索比赛"
          @click="submitSearch"
          @keydown="keydown($event, submitSearch)"
          >搜索</view
        >
      </view>
      <view
        class="filter-card__rail-wrap"
        :class="{ 'is-at-end': !railFade.status }"
      >
        <scroll-view
          scroll-x
          class="filter-card__rail filter-card__rail--status"
          :show-scrollbar="false"
          @scroll="onRailScroll('status', $event)"
          @scrolltolower="onRailEnd('status', $event)"
        >
          <view class="filter-card__track filter-card__track--status">
            <view
              v-for="pill in pills"
              :key="pill.value || 'all'"
              class="status-pill"
              :class="{ 'is-active': status === pill.value }"
              role="button"
              tabindex="0"
              :aria-pressed="status === pill.value"
              @click="emit('update:status', pill.value)"
              @keydown="
                keydown($event, () => emit('update:status', pill.value))
              "
              >{{ pill.label }}</view
            >
          </view>
        </scroll-view>
      </view>
    </view>
  </view>
</template>

<style scoped>
/* 固定 px 间距沿 ADR 0013；颜色只消费 --hhr-* 语义变量。 */
.filter-card {
  padding: 12px;
}
.filter-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.filter-card__heading {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 6px;
}
.filter-card__cap {
  position: relative;
  width: 18px;
  height: 15px;
  flex-shrink: 0;
}
.filter-card__cap-top {
  position: absolute;
  left: 3px;
  top: 2px;
  width: 11px;
  height: 7px;
  border: 1.5px solid var(--hhr-color-brand);
  border-radius: 2px;
  background: var(--hhr-color-brand-soft);
  transform: skewX(-18deg) rotate(-14deg);
}
.filter-card__cap-base {
  position: absolute;
  left: 4px;
  bottom: 1px;
  width: 9px;
  height: 5px;
  border: 1.5px solid var(--hhr-color-brand);
  border-top: 0;
  border-radius: 0 0 4px 4px;
}
.filter-card__cap-tassel {
  position: absolute;
  right: 1px;
  top: 5px;
  width: 1.5px;
  height: 7px;
  background: var(--hhr-color-brand);
}
.filter-card__title {
  font-size: 14px;
  font-weight: 700;
  color: var(--hhr-color-ink);
}
.filter-card__hint {
  font-size: 11px;
  color: var(--hhr-color-muted);
  opacity: 0.78;
}
.filter-card__entry {
  position: relative;
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  min-height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
/* 入口胶囊外观 28px，伪元素把触控区扩到 44px，不撑高标题行。 */
.filter-card__entry::after {
  content: "";
  position: absolute;
  inset: -8px -4px;
}
.rail-item:focus-visible,
.filter-card__entry:focus-visible,
.status-pill:focus-visible,
.search-box__clear:focus-visible,
.search-box__submit:focus-visible {
  /* 焦点轮廓沿用 base.css 的 3px 品牌焦点色，紧凑控件内缩避免撑破卡片。 */
  outline: 3px solid var(--hhr-color-focus);
  outline-offset: -3px;
}
.filter-card__rail-wrap {
  position: relative;
}
.filter-card__rail-wrap::after {
  content: "";
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 24px;
  background: linear-gradient(to right, transparent, var(--hhr-color-surface));
  pointer-events: none;
  opacity: 1;
  transition: opacity 0.2s ease;
}
.filter-card__rail-wrap.is-at-end::after {
  opacity: 0;
}
.filter-card__rail {
  width: 100%;
  white-space: nowrap;
  /* 横向滑轨只接管横向手势，纵向滑动继续滚动页面。 */
  touch-action: pan-y;
}
.filter-card__track {
  display: inline-flex;
  align-items: stretch;
  gap: 6px;
  padding: 2px 24px 2px 1px;
}
.filter-card__track--status {
  align-items: center;
  padding: 2px 24px 2px 0;
}
.rail-item {
  display: inline-flex;
  flex: 0 0 auto;
  width: 58px;
  min-height: 62px;
  box-sizing: border-box;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  padding: 5px 3px 4px;
  border-radius: 12px;
  cursor: pointer;
}
.rail-item--all {
  background: var(--hhr-color-page);
}
.rail-item--all.is-selected {
  background: var(--hhr-color-brand-soft);
}
.rail-item__circle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: var(--hhr-color-line);
  color: var(--hhr-color-muted);
  font-size: 14px;
  font-weight: 700;
}
.rail-item--all.is-selected .rail-item__circle {
  background: var(--hhr-color-brand);
  color: var(--hhr-color-surface);
}
.rail-item--more .rail-item__circle {
  border: 1px solid var(--hhr-color-line);
  background: var(--hhr-color-page);
  font-size: 18px;
}
.rail-item__emblem {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
}
.rail-item.is-selected .rail-item__emblem {
  box-shadow: 0 0 0 2px var(--hhr-color-brand);
}
.rail-item__check {
  position: absolute;
  right: -3px;
  bottom: -2px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  border: 1.5px solid var(--hhr-color-surface);
  border-radius: 50%;
  background: var(--hhr-color-brand);
  color: var(--hhr-color-surface);
  font-size: 9px;
  font-weight: 700;
}
.rail-item__name {
  display: block;
  max-width: 100%;
  overflow: hidden;
  font-size: 11px;
  line-height: 1.25;
  color: var(--hhr-color-ink);
  text-align: center;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.filter-card__divider {
  height: 1px;
  margin: 6px 0;
  background: var(--hhr-color-line);
}
.filter-card__search {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.filter-card__search-box {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 0 6px 0 12px;
  border: 1px solid var(--hhr-color-line);
  border-radius: 999px;
  background: var(--hhr-color-page);
  box-shadow: 0 1px 2px rgb(0 0 0 / 3%);
}
.filter-card__search-box:focus-within {
  border-color: var(--hhr-color-brand);
  background: var(--hhr-color-surface);
  outline: 2px solid var(--hhr-color-brand-soft);
}
.search-box__icon {
  position: relative;
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  border: 1.8px solid var(--hhr-color-muted);
  border-radius: 50%;
  transform: translate(-1px, -1px);
}
.search-box__icon::after {
  content: "";
  position: absolute;
  right: -4px;
  bottom: -4px;
  width: 5px;
  height: 1.8px;
  background: var(--hhr-color-muted);
  transform: rotate(45deg);
}
.search-box__input {
  flex: 1;
  min-width: 0;
  height: 36px;
  /* 16px 避免 iOS 聚焦时整页放大，输入框高度仍固定 36px 不改变布局。 */
  font-size: 16px;
  color: var(--hhr-color-ink);
  background: transparent;
}
.search-box__clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  min-height: 44px;
  margin-right: -6px;
  font-size: 15px;
  color: var(--hhr-color-muted);
  cursor: pointer;
}
/* 提交按钮外观 32px，用伪元素把触控区扩到 44px，不抬高搜索胶囊的布局高度。 */
.search-box__submit {
  position: relative;
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 0 12px;
  border-radius: 999px;
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.search-box__submit::after {
  content: "";
  position: absolute;
  inset: -6px;
}
.status-pill {
  position: relative;
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 0 11px;
  border: 1px solid var(--hhr-color-line);
  border-radius: 999px;
  background: var(--hhr-color-page);
  color: var(--hhr-color-ink);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}
/* 状态胶囊外观 32px；伪元素把触控区向上扩，下方受横滑容器裁切限制，见 #254 例外说明。 */
.status-pill::after {
  content: "";
  position: absolute;
  inset: -12px 0 0;
}
.status-pill.is-active {
  border-color: var(--hhr-color-brand);
  background: var(--hhr-color-brand);
  color: var(--hhr-color-surface);
  font-weight: 700;
}
@media (prefers-reduced-motion: reduce) {
  .filter-card__rail-wrap::after {
    transition: none;
  }
}
</style>
