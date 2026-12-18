<script setup lang="ts">
import {
  computed,
  getCurrentInstance,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from "vue";
import type { LocationQuery, LocationQueryRaw, Router } from "vue-router";
import {
  ArrowUp,
  Bookmark,
  CalendarDays,
  RefreshCw,
  Sprout,
} from "@lucide/vue";
import type { CollegeSelection } from "@hehuoda/client-domain/college-selection";
import {
  canonicalQuery,
  collegeNames,
  formatEvaluatedAt,
  formatTime,
  parseFilters,
  statuses,
  writeFilters,
  type Filters,
  type Status,
} from "@hehuoda/client-domain/competition-discovery";
import type { GroupedCompetitionEntry } from "@hehuoda/api-types";
import logo from "../resources/drawable-nodpi/brand.png";
import CollegeSelectSheet from "./CollegeSelectSheet.vue";
import CompetitionFilterCard from "./CompetitionFilterCard.vue";
import { useCompetitions } from "./competitions";
import { useFavorites } from "./favorites";
import { getRouterHistoryTracker } from "./navigation-history";
import "./discovery.css";

const list = useCompetitions();
const favorites = useFavorites();
const top = useTemplateRef<HTMLElement>("top");
const sheetOpen = ref(false);
const searchInput = ref("");

const instance = getCurrentInstance();
const router = instance?.appContext.config.globalProperties.$router as
  Router | undefined;
const tracker = getRouterHistoryTracker(router);

const noColleges = computed(
  () => list.filters.hosts !== "all" && list.filters.hosts.length === 0,
);
const hasActiveFilter = computed(
  () =>
    list.filters.hosts !== "all" ||
    Boolean(list.filters.q) ||
    Boolean(list.filters.status),
);
const canAutoRetryOffline = computed(
  () =>
    list.offline &&
    (list.errorKind === "network" || list.errorKind === "timeout"),
);

function readRawQuery(
  source?: LocationQuery,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  if (!source) return out;
  for (const [k, v] of Object.entries(source)) {
    if (Array.isArray(v)) {
      const items = v.filter(
        (item): item is string => typeof item === "string",
      );
      if (items.length) out[k] = items;
    } else if (typeof v === "string") {
      out[k] = v;
    } else if (v === null) {
      out[k] = "";
    }
  }
  return out;
}

function toLocationQuery(
  filters: Filters,
  preserveUnknown = true,
): LocationQueryRaw {
  const base =
    preserveUnknown && router
      ? readRawQuery(router.currentRoute.value.query)
      : {};
  const raw = writeFilters(base, filters);
  const query: LocationQueryRaw = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v !== undefined) query[k] = v;
  }
  return query;
}

function querySignature(query: LocationQuery | LocationQueryRaw): string {
  return Object.entries(query)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(",") : (v ?? "")}`)
    .join("&");
}

function hasDirtyFilterQuery(raw: Record<string, string | string[]>): boolean {
  const ownedKeys = ["hosts", "q", "category", "status", "eligible", "page"];
  if (!ownedKeys.some((k) => Object.prototype.hasOwnProperty.call(raw, k))) {
    return false;
  }
  const canonical = canonicalQuery(raw);
  return ownedKeys.some((k) => {
    const norm = (val: string | (string | null)[] | null | undefined) =>
      Array.isArray(val) ? val.join(",") : val;
    return norm(raw[k]) !== norm(canonical[k]);
  });
}

function entryHostsLabel(entry: GroupedCompetitionEntry): string {
  const ids = [...new Set(entry.stages.flatMap((s) => s.hosts))];
  if (ids.length === 0) return entry.competition.organizer || "";
  return collegeNames(ids);
}

async function restoreListScrollAfterRender() {
  await nextTick();
  const pending = tracker?.consumePendingScroll(tracker.currentKey());
  if (pending && typeof window !== "undefined") {
    window.scrollTo({ top: pending.scrollY, left: pending.scrollX });
  }
}

let syncingUrl = false;

async function syncPageFromResponse() {
  if (!router || !list.page) return;
  const currentPath = router.currentRoute.value.path;
  if (currentPath !== "/" && currentPath !== "/home") return;
  const rawQuery = readRawQuery(router.currentRoute.value.query);
  const parsed = parseFilters(rawQuery);
  if (parsed.page !== list.page.page || hasDirtyFilterQuery(rawQuery)) {
    syncingUrl = true;
    try {
      await router.replace({
        path: currentPath,
        query: toLocationQuery({ ...list.filters, page: list.page.page }),
      });
    } finally {
      syncingUrl = false;
    }
  }
}

async function reloadListAndSync() {
  await list.load({ force: true });
  await syncPageFromResponse();
  await restoreListScrollAfterRender();
}

async function loadFromRoute(reuseReady: boolean) {
  if (router) {
    const parsed = parseFilters(readRawQuery(router.currentRoute.value.query));
    searchInput.value = parsed.q;
    await list.applyQueryFilters(parsed, { reuseReady });
    await syncPageFromResponse();
  } else {
    searchInput.value = list.filters.q;
    await list.load();
  }
  await restoreListScrollAfterRender();
}

async function applyFilterUpdate(
  patch: Partial<Filters>,
  mode: "push" | "replace" = "replace",
) {
  const next = parseFilters(
    writeFilters({}, { ...list.filters, ...patch, page: 1 }),
  );
  searchInput.value = next.q;
  if (router) {
    const targetQuery = toLocationQuery(next);
    const currentQuery = router.currentRoute.value.query;
    if (querySignature(targetQuery) !== querySignature(currentQuery)) {
      await router[mode]({
        path: router.currentRoute.value.path,
        query: targetQuery,
      });
      if (typeof window !== "undefined") {
        window.scrollTo({ top: 0 });
      }
      return;
    }
  }
  await list.updateFilters(patch);
  await syncPageFromResponse();
  if (typeof window !== "undefined") {
    window.scrollTo({ top: 0 });
  }
}

function updateHosts(hosts: CollegeSelection) {
  sheetOpen.value = false;
  void applyFilterUpdate({ hosts });
}

function updateStatus(status: Status | "") {
  void applyFilterUpdate({ status });
}

function updateSearch(q: string) {
  void applyFilterUpdate({ q });
}

function resetFilters() {
  searchInput.value = "";
  void applyFilterUpdate({ hosts: "all", q: "", status: "" });
}

async function goToPage(nextPage: number) {
  const safe = Number.isSafeInteger(nextPage) && nextPage > 0 ? nextPage : 1;
  if (router) {
    await router.push({
      path: router.currentRoute.value.path,
      query: toLocationQuery({ ...list.filters, page: safe }),
    });
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0 });
    }
    return;
  }
  await list.setPage(safe);
  if (typeof window !== "undefined") {
    window.scrollTo({ top: 0 });
  }
}

function openDetail(competitionId: string, stageId?: string) {
  if (!router) return;
  tracker?.saveSnapshot({
    scrollX: typeof window !== "undefined" ? (window.scrollX ?? 0) : 0,
    scrollY: typeof window !== "undefined" ? (window.scrollY ?? 0) : 0,
    competitionId,
  });
  const query = toLocationQuery(list.filters, false);
  if (stageId) query.stage = stageId;
  void router.push({
    name: "competition-detail",
    params: { id: competitionId },
    query,
  });
}

function openFavorites() {
  if (!router) return;
  tracker?.saveSnapshot({
    scrollX: typeof window !== "undefined" ? (window.scrollX ?? 0) : 0,
    scrollY: typeof window !== "undefined" ? (window.scrollY ?? 0) : 0,
  });
  void router.push({ name: "favorites" });
}

async function backToTop() {
  await window.scrollTo({ top: 0 });
  top.value?.focus({ preventScroll: true });
}

let unbindRecovery: (() => void) | null = null;
let routeWatcherStop: (() => void) | null = null;

list.setPageVisible(true);

if (!router) {
  void list.load();
} else {
  const hasPending = Boolean(tracker?.peekPendingScroll());
  void loadFromRoute(hasPending);
  routeWatcherStop = watch(
    () => router.currentRoute.value.fullPath,
    (newPath, oldPath) => {
      if (syncingUrl || newPath === oldPath) return;
      const path = router.currentRoute.value.path;
      if (path !== "/" && path !== "/home") return;
      const reuseReady = Boolean(tracker?.peekPendingScroll());
      void loadFromRoute(reuseReady);
    },
  );
}

onMounted(() => {
  list.setPageVisible(true);
  unbindRecovery = list.bindAutoRecovery(() => reloadListAndSync());
  if (list.page && !list.loading) {
    void restoreListScrollAfterRender();
  }
});

onBeforeUnmount(() => {
  routeWatcherStop?.();
  unbindRecovery?.();
  list.setPageVisible(false);
});
</script>

<template>
  <div class="shell">
    <header id="top" ref="top" tabindex="-1">
      <img :src="logo" width="36" height="36" alt="" />
      <strong>禾伙搭</strong>
      <span class="preview">预览版</span>
      <div v-if="router" class="hhr-header-links">
        <a
          href="/my/favorites"
          class="hhr-header-pill"
          @click.prevent="openFavorites"
        >
          <Bookmark :size="14" aria-hidden="true" />
          <span>收藏{{ favorites.count ? ` (${favorites.count})` : "" }}</span>
        </a>
      </div>
    </header>
    <main>
      <div class="heading">
        <h1>比赛发现</h1>
        <button
          v-if="!list.disconnected"
          type="button"
          :disabled="list.loading"
          @click="reloadListAndSync()"
        >
          <RefreshCw :size="16" aria-hidden="true" />
          {{ list.failed ? "重试" : "刷新" }}
        </button>
      </div>

      <CompetitionFilterCard
        v-if="!list.disconnected"
        v-model:search="searchInput"
        :hosts="list.filters.hosts"
        :status="list.filters.status"
        :committed="list.filters.q"
        @update:hosts="updateHosts"
        @update:status="updateStatus"
        @search="updateSearch"
        @open-colleges="sheetOpen = true"
      />

      <section v-if="list.disconnected" class="message">
        <Sprout aria-hidden="true" :size="36" />
        <h2>尚未连接测试服务</h2>
        <p>当前预览版未配置比赛数据地址。</p>
      </section>
      <p v-else-if="list.loading && !list.page" class="message" role="status">
        正在加载比赛…
      </p>
      <div v-else-if="list.failed" role="alert" class="message">
        <p class="error-title">
          {{ canAutoRetryOffline ? "设备未连接网络" : "比赛加载失败" }}
        </p>
        <p>
          {{
            canAutoRetryOffline
              ? "当前设备未连接网络，恢复联网后将自动重试。"
              : list.errorMessage || "比赛加载失败，请检查网络后重试。"
          }}
        </p>
        <p
          v-if="!canAutoRetryOffline && list.requestId"
          class="hhr-error-detail"
        >
          请求编号：{{ list.requestId }}
        </p>
        <button
          v-if="!canAutoRetryOffline"
          type="button"
          class="hhr-btn hhr-btn--secondary retry-btn"
          @click="reloadListAndSync()"
        >
          重试加载
        </button>
      </div>
      <div
        v-else-if="list.page?.items.length === 0"
        role="status"
        class="message"
      >
        <p class="empty-title">
          {{
            noColleges
              ? "尚未选择学院"
              : hasActiveFilter
                ? "暂时没有匹配的比赛"
                : "暂无公开比赛"
          }}
        </p>
        <p v-if="noColleges" class="empty-desc">
          已取消全部学院，可在上方选回全部或重新挑选学院。
        </p>
        <p v-else-if="hasActiveFilter" class="empty-desc">
          可以调整学院、状态或关键词，或重置全部筛选。
        </p>
        <button
          v-if="noColleges"
          type="button"
          class="hhr-btn hhr-btn--secondary retry-btn"
          @click="updateHosts('all')"
        >
          选回全部学院
        </button>
        <button
          v-else-if="hasActiveFilter"
          type="button"
          class="hhr-btn hhr-btn--secondary retry-btn"
          @click="resetFilters"
        >
          重置筛选
        </button>
      </div>
      <template v-else-if="list.page">
        <p
          v-if="list.loading"
          class="hhr-notice-bar refresh-banner"
          role="status"
        >
          正在刷新比赛列表…
        </p>
        <div class="count-row">
          <p class="count">
            共 {{ list.page.totalCompetitions }} 个比赛届次 · 显示
            {{ list.page.items.length }} 个 · 第 {{ list.page.page }} /
            {{ list.page.totalPages }} 页
          </p>
          <button
            v-if="hasActiveFilter"
            type="button"
            class="reset-inline"
            @click="resetFilters"
          >
            重置筛选
          </button>
        </div>
        <ol aria-label="公开比赛">
          <li v-for="entry in list.page.items" :key="entry.competition.id">
            <article
              :data-competition-id="entry.competition.id"
              class="edition-card"
              @click="openDetail(entry.competition.id)"
            >
              <div class="meta">
                <span
                  >{{ entry.competition.edition }} ·
                  {{ entry.competition.category }}</span
                >
                <span
                  class="badge"
                  :class="{ open: entry.primaryStatus === 'open' }"
                  >{{ statuses[entry.primaryStatus] }}</span
                >
              </div>
              <h2>
                <button
                  type="button"
                  class="card-title-btn"
                  :aria-label="`查看${entry.competition.name}详情`"
                  @click.stop="openDetail(entry.competition.id)"
                >
                  {{ entry.competition.name }}
                </button>
              </h2>
              <p v-if="entryHostsLabel(entry)">
                承办：{{ entryHostsLabel(entry) }}
              </p>
              <div
                v-for="stage in entry.stages"
                :key="stage.id"
                class="stage"
                :data-stage-id="stage.id"
              >
                <button
                  type="button"
                  class="stage-btn"
                  :aria-label="`查看${entry.competition.name}${stage.name}赛段，${statuses[stage.status]}`"
                  @click.stop="openDetail(entry.competition.id, stage.id)"
                >
                  <CalendarDays aria-hidden="true" :size="16" />
                  <span class="stage-text"
                    >{{ stage.name }} · {{ statuses[stage.status] }} · 报名截止
                    {{ formatTime(stage.deadline) }}</span
                  >
                </button>
              </div>
            </article>
          </li>
        </ol>
        <nav
          v-if="list.page.totalPages > 1"
          class="pagination"
          aria-label="比赛分页"
        >
          <button
            type="button"
            class="hhr-btn hhr-btn--secondary"
            :disabled="list.page.page <= 1 || list.loading"
            @click="goToPage(list.page.page - 1)"
          >
            上一页
          </button>
          <span class="pagination-info"
            >第 {{ list.page.page }} / {{ list.page.totalPages }} 页</span
          >
          <button
            type="button"
            class="hhr-btn hhr-btn--secondary"
            :disabled="!list.page.hasMore || list.loading"
            @click="goToPage(list.page.page + 1)"
          >
            下一页
          </button>
        </nav>
      </template>
    </main>

    <CollegeSelectSheet
      v-if="!list.disconnected"
      :open="sheetOpen"
      :selection="list.filters.hosts"
      @close="sheetOpen = false"
      @confirm="updateHosts"
    />

    <footer>
      <span>{{
        list.page && !list.loading && !list.failed && !list.disconnected
          ? "更新于 " + formatEvaluatedAt(list.page.evaluatedAt)
          : "禾伙搭 · 比赛信息"
      }}</span>
      <a href="#top" @click.prevent="backToTop"
        ><ArrowUp :size="15" aria-hidden="true" />回到顶部</a
      >
    </footer>
  </div>
</template>

<style scoped>
.count-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.reset-inline {
  min-height: 36px;
  padding: 0 8px;
  font-size: 12px;
}

.edition-card {
  cursor: pointer;
}

.card-title-btn {
  display: block;
  width: 100%;
  min-height: 0;
  padding: 0;
  text-align: left;
  color: var(--hhr-color-ink);
  font-size: inherit;
  font-weight: inherit;
  line-height: inherit;
}

.stage-btn {
  width: 100%;
  min-height: 44px;
  padding: 4px 0;
  text-align: left;
  justify-content: flex-start;
  color: var(--hhr-color-ink);
  font-weight: 500;
}

.refresh-banner {
  margin-bottom: 10px;
}

.stage-text {
  text-align: left;
}

.error-title,
.empty-title {
  font-size: 16px;
  font-weight: 700;
  color: var(--hhr-color-ink);
  margin-bottom: 6px;
}

.empty-desc {
  color: var(--hhr-color-muted);
  margin-bottom: 12px;
}

.retry-btn {
  margin-top: 12px;
}

.pagination {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 16px;
}

.pagination-info {
  font-size: 12.5px;
  color: var(--hhr-color-muted);
}
</style>
