<script setup lang="ts">
import {
  getCurrentInstance,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  useTemplateRef,
  watch,
} from "vue";
import type { Router } from "vue-router";
import { ArrowLeft, ArrowUp, Bookmark, RefreshCw, Sprout } from "@lucide/vue";
import type { CompetitionDetail } from "@hehuoda/api-types";
import logo from "../resources/drawable-nodpi/brand.png";
import { useFavorites } from "./favorites";
import { getRouterHistoryTracker } from "./navigation-history";
import {
  bindRecoveryLifecycle,
  createRecoveryGate,
  fetchCompetitionDetail,
  isPreviewDisconnected,
  isPublicNetworkFailure,
  PublicRequestError,
} from "./public-api";
import "./discovery.css";

interface FavoriteRow {
  id: string;
  status: "idle" | "loading" | "ready" | "missing" | "error";
  networkError: boolean;
  detail: CompetitionDetail | null;
  error: string;
  requestId: string | null;
}

const instance = getCurrentInstance();
const router = instance?.appContext.config.globalProperties.$router as
  Router | undefined;
const tracker = getRouterHistoryTracker(router);
const favorites = useFavorites();
const top = useTemplateRef<HTMLElement>("top");

const disconnected = isPreviewDisconnected();
const rows = reactive<FavoriteRow[]>([]);
const feedback = ref("");
const offline = ref(
  typeof navigator !== "undefined" ? navigator.onLine === false : false,
);

let visible = true;
const recovery = createRecoveryGate();
const pending = new Map<
  string,
  { row: FavoriteRow; abort: AbortController | null }
>();
let gen = 0;

function cancelAll() {
  ++gen;
  for (const [, task] of pending) {
    task.abort?.abort();
  }
  pending.clear();
  recovery.disarm();
}

function pump() {
  if (!visible || disconnected) return;
  for (const row of rows) {
    if (pending.size >= 3) break;
    if (row.status !== "idle" || pending.has(row.id)) continue;
    row.status = "loading";
    row.networkError = false;
    row.error = "";
    row.requestId = null;
    const ac =
      typeof AbortController === "function" ? new AbortController() : null;
    const task = { row, abort: ac };
    pending.set(row.id, task);
    const currentGen = gen;

    void (async () => {
      try {
        const data = await fetchCompetitionDetail(row.id, ac?.signal);
        if (!visible || currentGen !== gen || !rows.includes(row)) return;
        row.detail = data;
        row.status = "ready";
        row.networkError = false;
        if (!rows.some((r) => r.status === "error" && r.networkError)) {
          recovery.disarm();
        }
      } catch (error) {
        if (!visible || currentGen !== gen || !rows.includes(row)) return;
        if (error instanceof PublicRequestError && error.kind === "cancelled") {
          row.status = "idle";
          return;
        }
        if (error instanceof PublicRequestError && error.statusCode === 404) {
          row.status = "missing";
          row.networkError = false;
          row.error = "该比赛可能已下架、隐藏或不存在。";
          row.requestId = error.requestId;
        } else {
          row.status = "error";
          row.networkError = isPublicNetworkFailure(error);
          row.error =
            error instanceof PublicRequestError
              ? error.message
              : "比赛加载失败，请检查网络后重试。";
          row.requestId =
            error instanceof PublicRequestError ? error.requestId : null;
          if (row.networkError) {
            recovery.arm(gen);
          }
        }
      } finally {
        if (pending.get(row.id) === task) {
          pending.delete(row.id);
          pump();
        }
      }
    })();
  }
}

function syncRows() {
  const activeIds = favorites.ids;
  for (const [id, task] of pending) {
    if (!activeIds.includes(id)) {
      task.abort?.abort();
      pending.delete(id);
    }
  }
  const existing = new Map(rows.map((r) => [r.id, r]));
  const nextRows: FavoriteRow[] = activeIds.map(
    (id) =>
      existing.get(id) ?? {
        id,
        status: "idle",
        networkError: false,
        detail: null,
        error: "",
        requestId: null,
      },
  );
  rows.splice(0, rows.length, ...nextRows);
  if (!rows.some((r) => r.status === "error" && r.networkError)) {
    recovery.disarm();
  }
  pump();
}

function retryRow(id: string) {
  const row = rows.find((r) => r.id === id);
  if (!row || row.status === "loading") return;
  row.status = "idle";
  row.detail = null;
  pump();
}

function removeFavorite(id: string, name?: string) {
  favorites.remove(id);
  feedback.value = `已取消收藏${name ? `「${name}」` : "该比赛"}。`;
}

function openDetail(id: string) {
  if (!router) return;
  tracker?.saveSnapshot({
    scrollX: typeof window !== "undefined" ? (window.scrollX ?? 0) : 0,
    scrollY: typeof window !== "undefined" ? (window.scrollY ?? 0) : 0,
  });
  void router.push({ name: "competition-detail", params: { id } });
}

function goHome() {
  if (!router) return;
  void router.push({ name: "home" });
}

function goBack() {
  if (!router) return;
  if (tracker?.canGoBack()) {
    router.back();
  } else {
    void router.push({ name: "home" });
  }
}

async function backToTop() {
  if (typeof window !== "undefined") {
    await window.scrollTo({ top: 0 });
  }
  top.value?.focus({ preventScroll: true });
}

const stopWatch = watch(
  () => [...favorites.ids],
  () => syncRows(),
  { immediate: true, flush: "sync" },
);

let unbindLifecycle: (() => void) | null = null;

onMounted(() => {
  visible = true;
  syncRows();
  const onNet = () => {
    offline.value =
      typeof navigator !== "undefined" ? navigator.onLine === false : false;
  };
  if (typeof window !== "undefined") {
    window.addEventListener("online", onNet);
    window.addEventListener("offline", onNet);
  }
  const stopRecovery = bindRecoveryLifecycle(() => {
    onNet();
    if (!visible) return;
    recovery.trigger(gen, () => {
      for (const row of rows) {
        if (row.status === "error" && row.networkError) retryRow(row.id);
      }
    });
  });
  unbindLifecycle = () => {
    stopRecovery();
    if (typeof window !== "undefined") {
      window.removeEventListener("online", onNet);
      window.removeEventListener("offline", onNet);
    }
  };
});

onBeforeUnmount(() => {
  visible = false;
  stopWatch();
  unbindLifecycle?.();
  cancelAll();
});
</script>

<template>
  <div class="shell">
    <header id="top" ref="top" class="hhr-compact-header" tabindex="-1">
      <button type="button" class="back-btn" @click="goBack">
        <ArrowLeft :size="18" aria-hidden="true" />
        <span>返回</span>
      </button>
      <img :src="logo" width="30" height="30" alt="" />
      <strong>我的收藏</strong>
    </header>

    <main class="fav-main">
      <div class="hhr-notice-bar fav-notice">
        <p class="fav-count">
          已收藏 {{ favorites.count }} 场比赛 · 最近收藏在前
        </p>
        <p class="fav-hint">
          仅当前会话有效，刷新页面或冷启动重启后会清空，不上传云端。
        </p>
      </div>

      <p v-if="feedback" class="fav-feedback" role="status" aria-live="polite">
        {{ feedback }}
      </p>

      <section v-if="disconnected" class="hhr-panel fav-empty">
        <Sprout :size="36" aria-hidden="true" />
        <h2>尚未连接测试服务</h2>
        <p>当前预览版未配置比赛数据地址。</p>
      </section>

      <section v-else-if="favorites.count === 0" class="hhr-panel fav-empty">
        <Bookmark :size="34" aria-hidden="true" />
        <h2>还没有收藏的比赛</h2>
        <p>在比赛详情页点击收藏，方便本次会话中随时回看。</p>
        <button type="button" class="hhr-btn hhr-btn--primary" @click="goHome">
          去看看比赛
        </button>
      </section>

      <ol v-else class="fav-list" aria-label="临时收藏列表">
        <li v-for="row in rows" :key="row.id" class="hhr-panel fav-card">
          <template v-if="row.status === 'ready' && row.detail">
            <p class="fav-meta">
              {{ row.detail.category || "比赛" }} ·
              {{ row.detail.edition || "届次待补充" }}
            </p>
            <h2 class="fav-title">{{ row.detail.name }}</h2>
            <p class="fav-sub">
              {{ row.detail.organizer || "组织单位待补充" }} ·
              {{ row.detail.stages.length }} 个赛段
            </p>
          </template>

          <div v-else-if="row.status === 'missing'" role="status">
            <h2 class="fav-title">比赛暂不可用</h2>
            <p class="fav-sub">
              该比赛可能已下架或不存在。收藏仍保留，你可以重新查询或取消收藏。
            </p>
            <p class="fav-id">比赛编号：{{ row.id }}</p>
          </div>

          <div v-else-if="row.status === 'error'" role="alert">
            <h2 class="fav-title">
              {{
                offline && row.networkError
                  ? "设备未连接网络"
                  : "暂时无法加载比赛"
              }}
            </h2>
            <p class="fav-sub">
              {{
                offline && row.networkError
                  ? "当前设备未连接网络，恢复联网后将自动重试。"
                  : row.error
              }}
            </p>
            <p
              v-if="!(offline && row.networkError) && row.requestId"
              class="hhr-error-detail"
            >
              请求编号：{{ row.requestId }}
            </p>
          </div>

          <p v-else role="status" class="fav-sub">正在加载比赛…</p>

          <div class="fav-actions">
            <button
              v-if="row.status === 'ready'"
              type="button"
              class="hhr-btn hhr-btn--primary"
              @click="openDetail(row.id)"
            >
              查看详情
            </button>
            <button
              v-else-if="
                row.status === 'missing' ||
                (row.status === 'error' && !(offline && row.networkError))
              "
              type="button"
              class="hhr-btn hhr-btn--secondary"
              @click="retryRow(row.id)"
            >
              <RefreshCw :size="14" aria-hidden="true" />
              <span>{{
                row.status === "missing" ? "重新查询" : "重试加载"
              }}</span>
            </button>
            <button
              type="button"
              class="hhr-btn hhr-btn--secondary"
              @click="removeFavorite(row.id, row.detail?.name)"
            >
              取消收藏
            </button>
          </div>
        </li>
      </ol>
    </main>

    <footer>
      <span>禾伙搭 · 会话临时收藏</span>
      <a href="#top" @click.prevent="backToTop"
        ><ArrowUp :size="15" aria-hidden="true" />回到顶部</a
      >
    </footer>
  </div>
</template>

<style scoped>
.back-btn {
  min-height: 44px;
  padding: 0 8px 0 0;
  color: var(--hhr-color-brand);
}

.fav-main {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.fav-count {
  font-weight: 700;
  color: var(--hhr-color-ink);
}

.fav-hint {
  margin-top: 2px;
}

.fav-feedback {
  padding: 8px 12px;
  border-radius: 10px;
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
  font-size: 12.5px;
}

.fav-empty {
  text-align: center;
  padding: 32px 16px;
}

.fav-empty h2 {
  margin: 10px 0 6px;
}

.fav-empty p {
  margin-bottom: 14px;
}

.fav-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.fav-list li {
  margin-top: 0;
}

.fav-meta {
  font-size: 12px;
  color: var(--hhr-color-brand);
  font-weight: 600;
}

.fav-title {
  margin: 6px 0 4px;
  font-size: 17px;
  font-weight: 700;
  color: var(--hhr-color-ink);
}

.fav-sub {
  font-size: 13px;
  color: var(--hhr-color-muted);
}

.fav-id {
  margin-top: 4px;
  font-size: 12px;
  color: var(--hhr-color-muted);
}

.fav-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.fav-actions > button {
  flex: 1 1 110px;
}
</style>
