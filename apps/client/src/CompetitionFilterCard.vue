<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from "vue";
import { GraduationCap, Search } from "@lucide/vue";
import {
  toggleCollegeSelection,
  type CollegeSelection,
} from "@hehuoda/client-domain/college-selection";
import type { CollegeId } from "@hehuoda/client-domain/colleges";
import {
  statuses,
  type Status,
} from "@hehuoda/client-domain/competition-discovery";
import { collegeItems } from "./colleges";
import CollegeEmblem from "./CollegeEmblem.vue";
import { createSearchScheduler } from "./search-debounce";

const props = defineProps<{
  hosts: CollegeSelection;
  status: Status | "";
  search: string;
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

function toggle(id: CollegeId) {
  emit("update:hosts", toggleCollegeSelection(props.hosts, id));
}

function toggleAll() {
  emit("update:hosts", props.hosts === "all" ? [] : "all");
}

const scheduler = createSearchScheduler((value) => emit("search", value));
let typed = "";

function onInput(event: Event) {
  const value = (event.target as HTMLInputElement).value;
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

function onCompositionEnd(event: CompositionEvent) {
  const value = (event.target as HTMLInputElement).value;
  typed = value;
  emit("update:search", value);
  scheduler.compositionEnd(value);
}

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
  <section class="hhr-panel filter-card" aria-label="比赛筛选">
    <div class="filter-head">
      <div class="filter-heading">
        <GraduationCap :size="16" aria-hidden="true" />
        <span class="filter-title">学院筛选</span>
        <span class="filter-hint">可多选</span>
      </div>
      <button
        type="button"
        class="filter-entry"
        :aria-label="`${entryLabel}，打开完整学院列表`"
        @click="emit('open-colleges')"
      >
        {{ entryLabel }}
      </button>
    </div>

    <div class="filter-rail" role="group" aria-label="快速选择承办学院">
      <button
        type="button"
        class="rail-item rail-item--all"
        :class="{ 'is-selected': hosts === 'all' }"
        :aria-pressed="hosts === 'all'"
        aria-label="全部学院"
        @click="toggleAll"
      >
        <span class="rail-circle" aria-hidden="true">{{
          hosts === "all" ? "✓" : "全"
        }}</span>
        <span class="rail-name">全部</span>
      </button>
      <button
        v-for="college in collegeItems"
        :key="college.id"
        type="button"
        class="rail-item"
        :class="{ 'is-selected': selectedIds.includes(college.id) }"
        :aria-pressed="selectedIds.includes(college.id)"
        :aria-label="college.name"
        :data-college-id="college.id"
        @click="toggle(college.id)"
      >
        <span class="rail-emblem" aria-hidden="true">
          <CollegeEmblem :college-id="college.id" :size="34" compact />
          <span v-if="selectedIds.includes(college.id)" class="rail-check"
            >✓</span
          >
        </span>
        <span class="rail-name">{{ college.shortName }}</span>
      </button>
      <button
        type="button"
        class="rail-item rail-item--more"
        aria-label="更多学院"
        @click="emit('open-colleges')"
      >
        <span class="rail-circle" aria-hidden="true">›</span>
        <span class="rail-name">更多</span>
      </button>
    </div>

    <div class="filter-divider" aria-hidden="true" />

    <div class="filter-search" role="search" aria-label="搜索比赛与状态筛选">
      <div class="search-box">
        <Search :size="15" class="search-icon" aria-hidden="true" />
        <input
          :value="search"
          type="search"
          maxlength="100"
          class="search-input"
          placeholder="搜索比赛名称、届次"
          aria-label="搜索比赛名称、届次"
          @input="onInput"
          @compositionstart="scheduler.compositionStart"
          @compositionend="onCompositionEnd"
          @keydown="scheduler.keydown"
        />
        <button
          v-if="search"
          type="button"
          class="search-clear"
          aria-label="清空关键词"
          @click="clearSearch"
        >
          ×
        </button>
        <button
          type="button"
          class="search-submit"
          aria-label="搜索比赛"
          @click="submitSearch"
        >
          搜索
        </button>
      </div>

      <div class="status-rail" role="group" aria-label="报名状态筛选">
        <button
          v-for="pill in pills"
          :key="pill.value || 'all'"
          type="button"
          class="status-pill"
          :class="{ 'is-active': status === pill.value }"
          :aria-pressed="status === pill.value"
          @click="emit('update:status', pill.value)"
        >
          {{ pill.label }}
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.filter-card {
  padding: 12px;
  margin-bottom: 12px;
}

.filter-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.filter-heading {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.filter-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--hhr-color-ink);
}

.filter-hint {
  font-size: 11px;
  color: var(--hhr-color-muted);
}

.filter-entry {
  position: relative;
  min-height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 999px;
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.filter-entry::after {
  content: "";
  position: absolute;
  inset: -8px -4px;
}

.filter-rail {
  display: flex;
  align-items: stretch;
  gap: 6px;
  overflow-x: auto;
  padding: 2px 2px 4px;
  touch-action: pan-x pan-y;
  scrollbar-width: none;
}

.filter-rail::-webkit-scrollbar,
.status-rail::-webkit-scrollbar {
  display: none;
}

.rail-item {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  flex: 0 0 auto;
  width: 58px;
  min-height: 60px;
  padding: 5px 3px 4px;
  border: 0;
  border-radius: 12px;
  background: transparent;
  cursor: pointer;
  gap: 4px;
}

.rail-item--all {
  background: var(--hhr-color-page);
}

.rail-item--all.is-selected {
  background: var(--hhr-color-brand-soft);
}

.rail-circle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: var(--hhr-color-line);
  color: var(--hhr-color-muted);
  font-size: 13px;
  font-weight: 700;
}

.rail-item--all.is-selected .rail-circle {
  background: var(--hhr-color-brand);
  color: var(--hhr-color-surface);
}

.rail-item--more .rail-circle {
  border: 1px solid var(--hhr-color-line);
  background: var(--hhr-color-page);
  font-size: 18px;
}

.rail-emblem {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.rail-item.is-selected .rail-emblem {
  border-radius: 50%;
  box-shadow: 0 0 0 2px var(--hhr-color-brand);
}

.rail-check {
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

.rail-name {
  display: block;
  max-width: 100%;
  font-size: 11px;
  line-height: 1.25;
  color: var(--hhr-color-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.filter-divider {
  height: 1px;
  margin: 8px 0;
  background: var(--hhr-color-line);
}

.filter-search {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.search-box {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 0 6px 0 12px;
  border: 1px solid var(--hhr-color-line);
  border-radius: 999px;
  background: var(--hhr-color-page);
}

.search-box:focus-within {
  border-color: var(--hhr-color-brand);
  background: var(--hhr-color-surface);
}

.search-icon {
  color: var(--hhr-color-muted);
  flex-shrink: 0;
}

.search-input {
  flex: 1;
  min-width: 0;
  height: 36px;
  border: 0;
  outline: none;
  background: transparent;
  font-size: 16px;
  color: var(--hhr-color-ink);
}

.search-clear {
  min-width: 36px;
  min-height: 40px;
  padding: 0;
  justify-content: center;
  border: 0;
  background: transparent;
  color: var(--hhr-color-muted);
  font-size: 16px;
  cursor: pointer;
}

.search-submit {
  position: relative;
  min-height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: 999px;
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
  font-size: 12px;
  font-weight: 600;
  flex-shrink: 0;
  cursor: pointer;
}

.search-submit::after {
  content: "";
  position: absolute;
  inset: -6px;
}

.status-rail {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  padding: 6px 0;
  scrollbar-width: none;
}

.status-pill {
  position: relative;
  flex: 0 0 auto;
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

.status-pill::after {
  content: "";
  position: absolute;
  inset: -6px 0;
}

.status-pill.is-active {
  border-color: var(--hhr-color-brand);
  background: var(--hhr-color-brand);
  color: var(--hhr-color-surface);
  font-weight: 700;
}
</style>
