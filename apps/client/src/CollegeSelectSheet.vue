<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import {
  toggleCollegeSelection,
  type CollegeSelection,
} from "@hehuoda/client-domain/college-selection";
import type { CollegeId } from "@hehuoda/client-domain/colleges";
import { collegeItems } from "./colleges";
import CollegeEmblem from "./CollegeEmblem.vue";
import { registerBackInterceptor } from "./client-back";

const props = defineProps<{
  open: boolean;
  selection: CollegeSelection;
}>();

const emit = defineEmits<{
  close: [];
  confirm: [value: CollegeSelection];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);
const panelRef = ref<HTMLElement | null>(null);
const query = ref("");
const draft = ref<CollegeSelection>("all");
const viewportHeight = ref<number | undefined>();
let unregisterBack: (() => void) | null = null;
let pressedOutside = false;

const allIds = collegeItems.map((c) => c.id);
const selectedDraftIds = computed<readonly string[]>(() =>
  draft.value === "all" ? allIds : draft.value,
);

const filteredColleges = computed(() => {
  const kw = query.value.trim();
  return kw
    ? collegeItems.filter((c) => c.name.includes(kw))
    : collegeItems;
});

const summary = computed(() =>
  draft.value === "all"
    ? `已选：全部 ${collegeItems.length} 个学院`
    : draft.value.length
      ? `已选 ${draft.value.length} 个学院`
      : "未选任何学院，确认后将提示尚未选择学院",
);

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

function closeDialogElement() {
  const dialog = dialogRef.value;
  if (!dialog) return;
  if (typeof dialog.close === "function") {
    if (dialog.open) dialog.close();
  } else {
    dialog.removeAttribute("open");
  }
}

function close() {
  closeDialogElement();
  emit("close");
}

function confirm() {
  const next: CollegeSelection =
    draft.value === "all" ? "all" : [...draft.value];
  closeDialogElement();
  emit("confirm", next);
}

function onCancel(event: Event) {
  event.preventDefault();
  close();
}

function isOutsidePanel(clientX: number, clientY: number): boolean {
  const panel = panelRef.value;
  if (!panel) return false;
  const r = panel.getBoundingClientRect();
  return (
    clientX < r.left ||
    clientX > r.right ||
    clientY < r.top ||
    clientY > r.bottom
  );
}

function onPointerDown(event: PointerEvent) {
  pressedOutside = isOutsidePanel(event.clientX, event.clientY);
}

function onPointerUp(event: PointerEvent) {
  if (pressedOutside && isOutsidePanel(event.clientX, event.clientY)) {
    close();
  }
  pressedOutside = false;
}

function syncViewport() {
  if (typeof window === "undefined") return;
  viewportHeight.value =
    window.visualViewport?.height ?? window.innerHeight;
}

function bindViewport() {
  if (typeof window === "undefined") return () => {};
  syncViewport();
  window.addEventListener("resize", syncViewport);
  window.visualViewport?.addEventListener("resize", syncViewport);
  return () => {
    window.removeEventListener("resize", syncViewport);
    window.visualViewport?.removeEventListener("resize", syncViewport);
  };
}

let unbindViewport: (() => void) | null = null;

function cleanupOpen() {
  unregisterBack?.();
  unregisterBack = null;
  unbindViewport?.();
  unbindViewport = null;
}

watch(
  () => props.open,
  async (isOpen) => {
    cleanupOpen();
    if (!isOpen) {
      closeDialogElement();
      return;
    }
    query.value = "";
    draft.value = props.selection === "all" ? "all" : [...props.selection];
    await nextTick();
    if (!props.open) return;
    const dialog = dialogRef.value;
    if (dialog && !dialog.open) {
      if (typeof dialog.showModal === "function") {
        dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
      }
    }
    unbindViewport = bindViewport();
    unregisterBack = registerBackInterceptor(() => {
      if (!props.open) return false;
      close();
      return true;
    });
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  cleanupOpen();
  closeDialogElement();
});
</script>

<template>
  <dialog
    ref="dialogRef"
    class="hhr-sheet-dialog"
    aria-labelledby="college-sheet-title"
    :style="
      viewportHeight !== undefined
        ? { maxHeight: `${viewportHeight}px` }
        : undefined
    "
    @cancel="onCancel"
    @pointerdown="onPointerDown"
    @pointerup="onPointerUp"
    @touchmove.self.prevent
  >
    <div ref="panelRef" class="sheet-panel" @click.stop>
      <div class="sheet-handle" aria-hidden="true" />
      <div class="sheet-head">
        <div class="sheet-heading">
          <h2 id="college-sheet-title" class="sheet-title">选择承办学院</h2>
          <p class="sheet-summary" role="status" aria-live="polite">
            {{ summary }}
          </p>
        </div>
        <button
          type="button"
          class="sheet-close"
          aria-label="关闭学院选择面板"
          @click="close"
        >
          ×
        </button>
      </div>
      <div class="sheet-toolbar">
        <div class="sheet-search-box">
          <input
            v-model="query"
            type="search"
            class="sheet-search-input"
            placeholder="搜索学院名称"
            aria-label="搜索学院名称"
          />
          <button
            v-if="query"
            type="button"
            class="sheet-search-clear"
            aria-label="清空学院搜索关键词"
            @click="query = ''"
          >
            ×
          </button>
        </div>
        <button
          type="button"
          class="sheet-all"
          :class="{ 'is-active': draft === 'all' }"
          :aria-pressed="draft === 'all'"
          @click="toggleAll"
        >
          {{ draft === "all" ? "取消全选" : "全选" }}
        </button>
      </div>
      <div class="sheet-scroll">
        <p v-if="!filteredColleges.length" class="sheet-empty">
          未找到匹配「{{ query }}」的学院
        </p>
        <div v-else class="sheet-grid">
          <button
            v-for="college in filteredColleges"
            :key="college.id"
            type="button"
            class="sheet-cell"
            :class="{ 'is-selected': selectedDraftIds.includes(college.id) }"
            :aria-pressed="selectedDraftIds.includes(college.id)"
            :data-college-id="college.id"
            @click="toggle(college.id)"
          >
            <span class="sheet-emblem" aria-hidden="true">
              <CollegeEmblem :college-id="college.id" :size="36" />
              <span
                v-if="selectedDraftIds.includes(college.id)"
                class="sheet-check"
                >✓</span
              >
            </span>
            <span class="sheet-name">{{ college.name }}</span>
          </button>
        </div>
      </div>
      <div class="sheet-actions">
        <button type="button" class="hhr-btn hhr-btn--secondary" @click="reset">
          重置
        </button>
        <button type="button" class="hhr-btn hhr-btn--primary" @click="confirm">
          确定
        </button>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.sheet-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 480px;
  max-height: 82vh;
  max-height: min(82vh, 100%);
  background: var(--hhr-color-surface);
  color: var(--hhr-color-ink);
  border-top-left-radius: 18px;
  border-top-right-radius: 18px;
  overflow: hidden;
  overscroll-behavior: contain;
  box-shadow: 0 -8px 28px rgba(0, 0, 0, 0.16);
}

.sheet-handle {
  width: 36px;
  height: 4px;
  margin: 8px auto 0;
  border-radius: 999px;
  background: var(--hhr-color-line);
  flex-shrink: 0;
}

.sheet-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px 8px;
  flex-shrink: 0;
}

.sheet-title {
  font-family: var(--hhr-font-display);
  font-size: 18px;
  font-weight: 600;
  line-height: 1.35;
  margin: 0;
}

.sheet-summary {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--hhr-color-brand);
}

.sheet-close {
  min-width: 44px;
  min-height: 44px;
  margin: -8px -8px 0 0;
  padding: 0;
  justify-content: center;
  border: 0;
  background: transparent;
  color: var(--hhr-color-muted);
  font-size: 22px;
  cursor: pointer;
}

.sheet-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 16px 12px;
  border-bottom: 1px solid var(--hhr-color-line);
  flex-shrink: 0;
}

.sheet-search-box {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  min-height: 44px;
  padding: 0 6px 0 12px;
  border: 1px solid var(--hhr-color-line);
  border-radius: 999px;
  background: var(--hhr-color-page);
}

.sheet-search-input {
  flex: 1;
  min-width: 0;
  height: 36px;
  border: 0;
  outline: none;
  background: transparent;
  font-size: 16px;
  color: var(--hhr-color-ink);
}

.sheet-search-clear {
  min-width: 40px;
  min-height: 40px;
  padding: 0;
  justify-content: center;
  border: 0;
  background: transparent;
  color: var(--hhr-color-muted);
  font-size: 16px;
  cursor: pointer;
}

.sheet-all {
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid var(--hhr-color-line);
  border-radius: 999px;
  background: var(--hhr-color-page);
  color: var(--hhr-color-ink);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}

.sheet-all.is-active {
  border-color: var(--hhr-color-brand);
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
}

.sheet-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.sheet-empty {
  padding: 40px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--hhr-color-muted);
}

.sheet-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  padding: 12px 16px 16px;
}

@media (max-width: 359px) {
  .sheet-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

.sheet-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  gap: 5px;
  min-height: 80px;
  padding: 8px 4px 6px;
  border: 1px solid var(--hhr-color-line);
  border-radius: 10px;
  background: var(--hhr-color-surface);
  cursor: pointer;
  color: var(--hhr-color-ink);
  font: inherit;
}

.sheet-cell.is-selected {
  border-color: var(--hhr-color-brand);
  background: var(--hhr-color-brand-soft);
}

.sheet-emblem {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.sheet-check {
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

.sheet-name {
  font-size: 11px;
  line-height: 1.3;
  text-align: center;
  overflow-wrap: anywhere;
}

.sheet-actions {
  display: flex;
  gap: 10px;
  flex-shrink: 0;
  padding: 12px 16px calc(14px + env(safe-area-inset-bottom, 0px));
  border-top: 1px solid var(--hhr-color-line);
  background: var(--hhr-color-surface);
}

.sheet-actions > button {
  flex: 1;
}
</style>
