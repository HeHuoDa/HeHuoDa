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
import type { LocationQuery, Router } from "vue-router";
import {
  ArrowLeft,
  ArrowUp,
  Bookmark,
  CalendarDays,
  Copy,
  ExternalLink,
  Share2,
  ShieldCheck,
  Sprout,
} from "@lucide/vue";
import type { CompetitionDetail, CompetitionStage } from "@hehuoda/api-types";
import {
  formatEvaluatedAt,
  formatTime,
  materialDeadlineLabel,
  parseFilters,
  scopeLabel,
  statuses,
  writeFilters,
} from "@hehuoda/client-domain/competition-discovery";
import logo from "../resources/drawable-nodpi/brand.png";
import {
  detailPrimaryStatus,
  initialStageExpansion,
  noticeLabels,
  openRegistrationNotice,
  originLabels,
  parseTrackRequirements,
  sameParticipationScope,
  stageHostText,
  toggleStageExpansion,
} from "./competition-detail-model";
import { createDetailLoader } from "./detail";
import { useFavorites } from "./favorites";
import { getRouterHistoryTracker } from "./navigation-history";
import {
  copyValidatedSourceUrl,
  isAndroidNativeReader,
  openValidatedSource,
  writeClipboardText,
  type SourceCopyResult,
} from "./source-actions";
import { resolvePublicSourceUrl } from "./source-url";
import "./discovery.css";

const BUSINESS_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

const instance = getCurrentInstance();
const router = instance?.appContext.config.globalProperties.$router as
  Router | undefined;
const tracker = getRouterHistoryTracker(router);
const favorites = useFavorites();
const loader = createDetailLoader();
const top = useTemplateRef<HTMLElement>("top");

const expandedStageIds = ref<string[]>([]);
const targetStageId = ref<string | null>(null);
const stageHint = ref("");
const selectedTrackId = ref("");
const favoriteFeedback = ref("");
const copyResult = ref<SourceCopyResult | null>(null);
const openFeedback = ref("");
const lastFailedSourceUrl = ref("");
const shareFeedback = ref("");
const shareFallback = ref("");
const parameterError = ref("");

const androidReader = isAndroidNativeReader();

const currentRoute = computed(() => router?.currentRoute.value);

const competitionId = computed(() => {
  const raw = currentRoute.value?.params.id;
  const val = Array.isArray(raw) ? raw[0] : raw;
  return typeof val === "string" ? val.trim() : "";
});

const rawStageParam = computed(() => {
  const queryStage = currentRoute.value?.query.stage;
  if (queryStage !== undefined && queryStage !== null && queryStage !== "") {
    return queryStage;
  }
  const hash = currentRoute.value?.hash;
  if (hash && hash.startsWith("#") && hash.length > 1) {
    try {
      return decodeURIComponent(hash.slice(1));
    } catch {
      return "invalid-anchor";
    }
  }
  return undefined;
});

const preservedFilterQuery = computed<LocationQuery>(() => {
  const q = currentRoute.value?.query;
  if (!q) return {};
  const filters = parseFilters(q as Record<string, string | string[]>);
  const raw = writeFilters({}, filters);
  const out: LocationQuery = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
});

const detail = computed(() => loader.detail.value);
const primaryStatus = computed(() =>
  detail.value ? detailPrimaryStatus(detail.value.stages) : "unknown",
);
const isFav = computed(() =>
  detail.value ? favorites.isFavorite(detail.value.id) : false,
);
const registrationNotice = computed(() =>
  detail.value ? openRegistrationNotice(detail.value) : undefined,
);
const primaryNotice = computed(
  () => registrationNotice.value ?? detail.value?.notices[0],
);
const primarySource = computed(() =>
  resolvePublicSourceUrl(primaryNotice.value?.url),
);
const hasInvalidPrimaryUrl = computed(
  () =>
    Boolean(primaryNotice.value?.url?.trim()) && primarySource.value === null,
);
const canApply = computed(() =>
  Boolean(registrationNotice.value && primarySource.value),
);
const extraNotices = computed(
  () =>
    detail.value?.notices.filter((n) => n.id !== primaryNotice.value?.id) ?? [],
);
const extraNoticeItems = computed(() =>
  extraNotices.value.map((notice) => ({
    notice,
    source: resolvePublicSourceUrl(notice.url),
  })),
);
const canAutoRetryOffline = computed(
  () =>
    loader.offline.value &&
    (loader.errorKind.value === "network" ||
      loader.errorKind.value === "timeout"),
);

const activeTrack = computed(() => {
  const tracks = detail.value?.tracks ?? [];
  return tracks.find((t) => t.id === selectedTrackId.value) ?? tracks[0];
});
const requirements = computed(() =>
  activeTrack.value ? parseTrackRequirements(activeTrack.value) : null,
);
const firstStage = computed(() => detail.value?.stages[0]);
const hasDifferentStageScope = computed(
  () =>
    Boolean(firstStage.value) &&
    Boolean(
      detail.value?.stages.some(
        (s) => !sameParticipationScope(s.scope, firstStage.value!.scope),
      ),
    ),
);

function stageTimeRows(stage: CompetitionStage, evaluatedAt: string) {
  const regTime = (t: CompetitionStage["startsAt"]) =>
    stage.conflict ? "时间待核对" : formatTime(t);
  return [
    ...(stage.startsAt.value || stage.conflict
      ? [["报名开始", regTime(stage.startsAt)]]
      : []),
    ["报名截止", regTime(stage.deadline)],
    ...(stage.materialsAt.value || stage.conflict
      ? [["材料提交", materialDeadlineLabel(stage.materialsAt, evaluatedAt)]]
      : []),
    ...(stage.eventAt.value ? [["比赛时间", formatTime(stage.eventAt)]] : []),
  ];
}

function stageScopeDiffers(stage: CompetitionStage): boolean {
  return Boolean(
    firstStage.value &&
    !sameParticipationScope(stage.scope, firstStage.value.scope),
  );
}

function stageNotices(detailVal: CompetitionDetail, stage: CompetitionStage) {
  return detailVal.notices
    .filter((n) => stage.sourceIds.includes(n.id))
    .map((notice) => ({
      notice,
      source: resolvePublicSourceUrl(notice.url),
    }));
}

function toggleStage(stageId: string) {
  expandedStageIds.value = toggleStageExpansion(
    expandedStageIds.value,
    stageId,
  );
  tracker?.saveSnapshot({
    expandedStageIds: [...expandedStageIds.value],
  });
}

function toggleFavorite() {
  if (!detail.value) return;
  const added = favorites.toggle(detail.value.id);
  favoriteFeedback.value = added
    ? "已收藏，仅在当前会话保留。"
    : "已取消收藏。";
}

async function copyPrimaryUrl() {
  if (!primaryNotice.value) return;
  copyResult.value = await copyValidatedSourceUrl(primaryNotice.value.url);
}

async function copyUrl(url: string) {
  if (!url) return;
  copyResult.value = await copyValidatedSourceUrl(url);
}

async function handleOpenSource(url: string, title: string) {
  openFeedback.value = "";
  lastFailedSourceUrl.value = "";
  const result = await openValidatedSource(url, title);
  if (result.status !== "opened" && result.message) {
    openFeedback.value = result.message;
    lastFailedSourceUrl.value = result.url;
  }
}

async function shareCompetition() {
  if (!detail.value) return;
  shareFeedback.value = "";
  shareFallback.value = "";
  const stageSuffix = targetStageId.value
    ? `?stage=${encodeURIComponent(targetStageId.value)}`
    : "";
  const origin =
    !androidReader && typeof window !== "undefined"
      ? window.location.origin
      : "https://hehuoda.xyz";
  const url = `${origin}/home/competitions/${encodeURIComponent(detail.value.id)}${stageSuffix}`;
  if (
    !androidReader &&
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function"
  ) {
    try {
      await navigator.share({ title: detail.value.name, url });
      return;
    } catch {
      // 用户取消或浏览器拒绝时退回复制链接
    }
  }
  const ok = await writeClipboardText(url);
  if (ok) {
    shareFeedback.value = "比赛分享链接已复制。";
  } else {
    shareFallback.value = url;
  }
}

function goBack() {
  if (!router) return;
  if (tracker?.canGoBack()) {
    router.back();
  } else {
    void router.push({ name: "home", query: preservedFilterQuery.value });
  }
}

function openFavorites() {
  if (!router) return;
  tracker?.saveSnapshot({
    scrollX: typeof window !== "undefined" ? (window.scrollX ?? 0) : 0,
    scrollY: typeof window !== "undefined" ? (window.scrollY ?? 0) : 0,
    expandedStageIds: [...expandedStageIds.value],
  });
  void router.push({ name: "favorites" });
}

async function backToTop() {
  if (typeof window !== "undefined") {
    await window.scrollTo({ top: 0 });
  }
  top.value?.focus({ preventScroll: true });
}

async function loadDetail() {
  favoriteFeedback.value = "";
  copyResult.value = null;
  openFeedback.value = "";
  lastFailedSourceUrl.value = "";
  shareFeedback.value = "";
  shareFallback.value = "";
  selectedTrackId.value = "";

  const id = competitionId.value;
  if (!id || !BUSINESS_ID.test(id)) {
    parameterError.value = "比赛编号无效或缺失，请返回列表重新选择。";
    return;
  }
  parameterError.value = "";

  await loader.load(id);
  if (loader.status.value !== "ready" || loader.detail.value?.id !== id) return;

  const expansion = initialStageExpansion(
    loader.detail.value,
    rawStageParam.value,
  );
  targetStageId.value = expansion.targetId;
  stageHint.value = expansion.message;

  const pending = tracker?.consumePendingScroll(tracker.currentKey());
  if (pending?.expandedStageIds) {
    expandedStageIds.value = [...pending.expandedStageIds];
  } else {
    expandedStageIds.value = expansion.ids;
    tracker?.saveSnapshot({
      expandedStageIds: [...expandedStageIds.value],
    });
  }

  await nextTick();
  if (typeof window === "undefined") return;

  if (pending) {
    window.scrollTo({ top: pending.scrollY, left: pending.scrollX });
  } else if (expansion.targetId) {
    const el = document.getElementById(`stage-${expansion.targetId}`);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "start" });
    }
  } else {
    window.scrollTo({ top: 0, left: 0 });
  }
}

let unbindRecovery: (() => void) | null = null;
let stopWatch: (() => void) | null = null;

loader.setVisible(true);

if (router) {
  void loadDetail();
  stopWatch = watch(
    () => [
      currentRoute.value?.params.id,
      currentRoute.value?.query.stage,
      currentRoute.value?.hash,
    ],
    (next, prev) => {
      if (next[0] === prev[0] && next[1] === prev[1] && next[2] === prev[2]) {
        return;
      }
      if (currentRoute.value?.name !== "competition-detail") return;
      void loadDetail();
    },
  );
}

onMounted(() => {
  loader.setVisible(true);
  unbindRecovery = loader.bindAutoRecovery(() => loadDetail());
});

onBeforeUnmount(() => {
  stopWatch?.();
  unbindRecovery?.();
  loader.setVisible(false);
});
</script>

<template>
  <div class="shell detail-shell" :class="{ 'detail-shell--apply': canApply }">
    <header id="top" ref="top" class="hhr-compact-header" tabindex="-1">
      <button type="button" class="back-btn" @click="goBack">
        <ArrowLeft :size="18" aria-hidden="true" />
        <span>返回</span>
      </button>
      <img :src="logo" width="30" height="30" alt="" />
      <strong>比赛详情</strong>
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

    <main class="detail-main">
      <section
        v-if="parameterError"
        class="hhr-panel detail-state"
        role="alert"
      >
        <h2>无法打开比赛详情</h2>
        <p>{{ parameterError }}</p>
        <button
          type="button"
          class="hhr-btn hhr-btn--secondary"
          @click="goBack"
        >
          返回比赛列表
        </button>
      </section>

      <section
        v-else-if="loader.status.value === 'disconnected'"
        class="hhr-panel detail-state"
      >
        <Sprout :size="36" aria-hidden="true" />
        <h2>尚未连接测试服务</h2>
        <p>当前预览版未配置比赛数据地址。</p>
      </section>

      <p
        v-else-if="
          loader.status.value === 'loading' || loader.status.value === 'idle'
        "
        role="status"
        class="hhr-panel detail-state"
      >
        正在加载比赛详情…
      </p>

      <section
        v-else-if="loader.status.value === 'missing'"
        class="hhr-panel detail-state"
        role="status"
      >
        <h2>比赛不存在</h2>
        <p>未找到这项比赛，比赛可能未公开或链接已失效。</p>
        <button
          type="button"
          class="hhr-btn hhr-btn--secondary"
          @click="goBack"
        >
          返回比赛列表
        </button>
      </section>

      <section
        v-else-if="loader.status.value === 'error'"
        class="hhr-panel detail-state"
        role="alert"
      >
        <h2>{{ canAutoRetryOffline ? "设备未连接网络" : "加载失败" }}</h2>
        <p>
          {{
            canAutoRetryOffline
              ? "当前设备未连接网络，恢复联网后将自动重试。"
              : loader.errorMessage.value ||
                "比赛详情加载失败，请检查网络后重试。"
          }}
        </p>
        <p
          v-if="!canAutoRetryOffline && loader.requestId.value"
          class="hhr-error-detail"
        >
          请求编号：{{ loader.requestId.value }}
        </p>
        <button
          v-if="!canAutoRetryOffline"
          type="button"
          class="hhr-btn hhr-btn--secondary"
          @click="loadDetail"
        >
          重试加载
        </button>
      </section>

      <template v-else-if="detail">
        <!-- 概览卡片 -->
        <section class="hhr-panel detail-card detail-overview">
          <div class="detail-meta-row">
            <div class="detail-meta-left">
              <span class="cat-pill">{{ detail.category }}</span>
              <span v-if="detail.edition" class="edition-text">{{
                detail.edition
              }}</span>
            </div>
            <span
              class="status-pill"
              :class="{
                'is-open': primaryStatus === 'open',
                'is-warning':
                  primaryStatus !== 'open' && primaryStatus !== 'closed',
              }"
              >{{ statuses[primaryStatus] }}</span
            >
          </div>

          <h1 class="detail-title">{{ detail.name }}</h1>

          <p v-if="detail.organizer" class="detail-org">
            主办 / 组织：{{ detail.organizer }}
          </p>

          <div class="detail-actions-bar">
            <button
              type="button"
              class="action-cell"
              :class="{ 'is-active': isFav }"
              :aria-pressed="isFav"
              @click="toggleFavorite"
            >
              <Bookmark :size="16" aria-hidden="true" />
              <span>{{ isFav ? "已收藏比赛" : "收藏比赛" }}</span>
            </button>
            <div class="action-divider" aria-hidden="true" />
            <template v-if="primaryNotice && primarySource">
              <button
                v-if="androidReader"
                type="button"
                class="action-cell"
                @click="
                  handleOpenSource(primarySource.url, primaryNotice.title)
                "
              >
                <ExternalLink :size="16" aria-hidden="true" />
                <span>查看官方通知</span>
              </button>
              <a
                v-else
                :href="primarySource.url"
                target="_blank"
                rel="noopener noreferrer"
                class="action-cell"
              >
                <ExternalLink :size="16" aria-hidden="true" />
                <span>查看官方通知</span>
              </a>
            </template>
            <span v-else class="action-empty">暂无可用官方原文</span>
          </div>

          <div v-if="favoriteFeedback || favorites.count > 0" class="fav-strip">
            <span v-if="favoriteFeedback" role="status">{{
              favoriteFeedback
            }}</span>
            <button
              type="button"
              class="hhr-btn hhr-btn--reveal fav-link"
              @click="openFavorites"
            >
              查看我的收藏（{{ favorites.count }}）›
            </button>
          </div>

          <div class="share-row">
            <button
              type="button"
              class="hhr-btn hhr-btn--reveal share-btn"
              @click="shareCompetition"
            >
              <Share2 :size="15" aria-hidden="true" />
              <span>分享比赛</span>
            </button>
            <span v-if="shareFeedback" role="status" class="share-msg">{{
              shareFeedback
            }}</span>
          </div>
          <div v-if="shareFallback" class="manual-copy-box" role="status">
            <p>无法自动复制，请手动选中复制下方分享链接：</p>
            <p class="manual-url">{{ shareFallback }}</p>
          </div>
        </section>

        <!-- 官方来源卡片 -->
        <section class="hhr-panel detail-card detail-source">
          <div class="source-top">
            <div class="source-info">
              <div class="source-heading-row">
                <ShieldCheck
                  v-if="primarySource && primaryNotice?.checkedAt"
                  :size="16"
                  aria-hidden="true"
                />
                <h2 class="source-heading">
                  {{
                    primarySource && primaryNotice?.checkedAt
                      ? "官方来源已核验"
                      : "官方来源"
                  }}
                </h2>
              </div>
              <p v-if="primaryNotice" class="source-domain">
                {{ primaryNotice.publisher
                }}{{ primarySource ? ` · ${primarySource.hostname}` : "" }}
              </p>
            </div>
            <button
              v-if="primaryNotice && primarySource"
              type="button"
              class="hhr-btn hhr-btn--soft copy-btn"
              @click="copyPrimaryUrl"
            >
              <Copy :size="14" aria-hidden="true" />
              <span>复制链接</span>
            </button>
          </div>

          <p
            v-if="hasInvalidPrimaryUrl"
            class="invalid-source-msg"
            role="status"
          >
            来源地址无效，无法打开或复制。
          </p>
          <p v-else-if="!primarySource" class="source-domain">
            {{
              detail.origin === "demo"
                ? "此记录为虚构交互样例，没有官方来源或真实报名入口。"
                : "暂无可打开的官方原文，请向组织单位核对报名安排。"
            }}
          </p>

          <div
            v-if="openFeedback"
            class="source-feedback open-feedback-row"
            role="status"
          >
            <span>{{ openFeedback }}</span>
            <button
              v-if="lastFailedSourceUrl"
              type="button"
              class="hhr-btn hhr-btn--soft inline-copy-btn"
              @click="copyUrl(lastFailedSourceUrl)"
            >
              <Copy :size="14" aria-hidden="true" />
              <span>复制该链接</span>
            </button>
          </div>
          <div v-if="copyResult" class="source-feedback" role="status">
            <p>{{ copyResult.message }}</p>
            <p
              v-if="copyResult.status === 'manual' && copyResult.url"
              class="manual-url"
            >
              {{ copyResult.url }}
            </p>
          </div>

          <div class="hhr-notice-bar disclaimer-box">
            提示：平台展示不等于官方报名，具体报名要求以官方通知为准。
          </div>

          <p class="source-meta">
            信息来源：{{ originLabels[detail.origin] }} · 状态计算：{{
              formatEvaluatedAt(detail.evaluatedAt)
            }}（北京时间）
          </p>

          <div v-if="extraNoticeItems.length" class="extra-notices">
            <span class="extra-label">补充文件：</span>
            <template
              v-for="{ notice, source } in extraNoticeItems"
              :key="notice.id"
            >
              <template v-if="source">
                <button
                  v-if="androidReader"
                  type="button"
                  class="extra-link"
                  @click="handleOpenSource(source.url, notice.title)"
                >
                  {{ notice.publisher }}·{{ noticeLabels[notice.kind] }} ↗
                </button>
                <a
                  v-else
                  :href="source.url"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="extra-link"
                >
                  {{ notice.publisher }}·{{ noticeLabels[notice.kind] }} ↗
                </a>
              </template>
              <span v-else class="extra-invalid">
                {{ notice.publisher }}·{{
                  noticeLabels[notice.kind]
                }}（来源地址无效）
              </span>
            </template>
          </div>
        </section>

        <!-- 参赛要求 -->
        <section class="hhr-panel detail-card">
          <div class="section-head">
            <h2 class="section-heading">参赛要求</h2>
            <span
              v-if="activeTrack && detail.tracks.length === 1"
              class="section-sub"
              >{{ activeTrack.name }}</span
            >
          </div>
          <div
            v-if="detail.tracks.length > 1"
            class="track-list"
            role="group"
            aria-label="选择赛道"
          >
            <button
              v-for="track in detail.tracks"
              :key="track.id"
              type="button"
              class="track-pill"
              :class="{ 'is-active': track.id === activeTrack?.id }"
              :aria-pressed="track.id === activeTrack?.id"
              @click="selectedTrackId = track.id"
            >
              {{ track.name }}
            </button>
          </div>
          <template v-if="requirements">
            <div v-if="requirements.metrics.length" class="metrics-grid">
              <div
                v-for="m in requirements.metrics"
                :key="m.label"
                class="metric-box"
              >
                <span class="metric-val">{{ m.value }}</span>
                <span class="metric-lbl">{{ m.label }}</span>
              </div>
            </div>
            <ul v-if="requirements.bullets.length" class="rules-list">
              <li v-for="line in requirements.bullets" :key="line">
                {{ line }}
              </li>
            </ul>
          </template>
          <p
            v-if="
              !requirements ||
              (!requirements.bullets.length && !requirements.metrics.length)
            "
            class="empty-note"
          >
            赛道与人数要求待公布，请核对官方通知。
          </p>
          <div v-if="firstStage" class="scope-box">
            <p v-if="hasDifferentStageScope" class="section-sub">
              {{ firstStage.name }}的参赛资格
            </p>
            <p class="scope-line">
              <span class="scope-k">参赛范围：</span>
              <span class="scope-v">{{ scopeLabel(firstStage.scope) }}</span>
            </p>
            <p v-if="firstStage.scope.note" class="scope-line">
              <span class="scope-k">参赛对象：</span>
              <span class="scope-v">{{ firstStage.scope.note }}</span>
            </p>
          </div>
        </section>

        <!-- 赛段安排 -->
        <section class="hhr-panel detail-card">
          <div class="section-head">
            <h2 class="section-heading">赛段安排</h2>
            <span v-if="detail.stages.length" class="section-sub"
              >共 {{ detail.stages.length }} 个赛段</span
            >
          </div>
          <p v-if="stageHint" class="hhr-notice-bar stage-hint" role="status">
            {{ stageHint }}
          </p>
          <p v-if="!detail.stages.length" class="empty-note">
            赛段安排待公布，请核对官方通知。
          </p>
          <ol v-else class="timeline-list">
            <li
              v-for="(stage, index) in detail.stages"
              :id="`stage-${stage.id}`"
              :key="stage.id"
              class="timeline-stage"
              :class="{
                'is-open': expandedStageIds.includes(stage.id),
                'is-target': stage.id === targetStageId,
              }"
            >
              <div class="timeline-rail" aria-hidden="true">
                <span class="timeline-node">{{
                  String(index + 1).padStart(2, "0")
                }}</span>
              </div>
              <div class="timeline-card">
                <button
                  type="button"
                  class="timeline-trigger"
                  :aria-expanded="expandedStageIds.includes(stage.id)"
                  :aria-controls="`stage-panel-${stage.id}`"
                  @click="toggleStage(stage.id)"
                >
                  <span class="timeline-title-wrap">
                    <span class="timeline-name">{{ stage.name }}</span>
                    <span
                      class="status-pill"
                      :class="{
                        'is-open': stage.status === 'open',
                        'is-warning':
                          stage.status !== 'open' && stage.status !== 'closed',
                      }"
                      >{{ statuses[stage.status] }}</span
                    >
                  </span>
                  <span class="timeline-toggle">{{
                    expandedStageIds.includes(stage.id) ? "收起" : "展开"
                  }}</span>
                </button>
                <div
                  v-if="expandedStageIds.includes(stage.id)"
                  :id="`stage-panel-${stage.id}`"
                  class="timeline-body"
                >
                  <dl class="facts-grid">
                    <template
                      v-for="[label, time] in stageTimeRows(
                        stage,
                        detail.evaluatedAt,
                      )"
                      :key="label"
                    >
                      <dt>{{ label }}</dt>
                      <dd>{{ time }}</dd>
                    </template>
                    <dt>报名方式</dt>
                    <dd>{{ stage.registration || "待公布" }}</dd>
                    <template v-if="stage.timeNote">
                      <dt>赛段说明</dt>
                      <dd>{{ stage.timeNote }}</dd>
                    </template>
                    <template v-if="stageHostText(stage, detail.organizer)">
                      <dt>组织承办</dt>
                      <dd>{{ stageHostText(stage, detail.organizer) }}</dd>
                    </template>
                    <template v-if="stageScopeDiffers(stage)">
                      <dt>参赛范围</dt>
                      <dd>{{ scopeLabel(stage.scope) }}</dd>
                      <template v-if="stage.scope.note">
                        <dt>参赛对象</dt>
                        <dd>{{ stage.scope.note }}</dd>
                      </template>
                    </template>
                    <template v-if="stageNotices(detail, stage).length">
                      <dt>相关说明</dt>
                      <dd class="stage-links">
                        <template
                          v-for="{ notice, source } in stageNotices(
                            detail,
                            stage,
                          )"
                          :key="notice.id"
                        >
                          <template v-if="source">
                            <button
                              v-if="androidReader"
                              type="button"
                              class="stage-source-btn"
                              @click="
                                handleOpenSource(source.url, notice.title)
                              "
                            >
                              <CalendarDays :size="14" aria-hidden="true" />
                              <span
                                >查看{{ noticeLabels[notice.kind] }}（原文）
                                ↗</span
                              >
                            </button>
                            <a
                              v-else
                              :href="source.url"
                              target="_blank"
                              rel="noopener noreferrer"
                              class="stage-source-link"
                            >
                              查看{{ noticeLabels[notice.kind] }}（原文） ↗
                            </a>
                          </template>
                          <span v-else class="extra-invalid">
                            {{
                              noticeLabels[notice.kind]
                            }}（来源地址无效，无法打开）
                          </span>
                        </template>
                      </dd>
                    </template>
                  </dl>
                </div>
              </div>
            </li>
          </ol>
        </section>

        <!-- 前往官方报名固定底部操作栏 -->
        <div
          v-if="canApply && primaryNotice && primarySource"
          class="apply-bar"
        >
          <button
            v-if="androidReader"
            type="button"
            class="hhr-btn hhr-btn--primary apply-btn"
            @click="handleOpenSource(primarySource.url, primaryNotice.title)"
          >
            前往官方报名 ↗
          </button>
          <a
            v-else
            :href="primarySource.url"
            target="_blank"
            rel="noopener noreferrer"
            class="hhr-btn hhr-btn--primary apply-btn"
          >
            前往官方报名 ↗
          </a>
        </div>
      </template>
    </main>

    <footer>
      <span>{{
        detail
          ? "更新于 " + formatEvaluatedAt(detail.evaluatedAt)
          : "禾伙搭 · 比赛信息"
      }}</span>
      <a href="#top" @click.prevent="backToTop"
        ><ArrowUp :size="15" aria-hidden="true" />回到顶部</a
      >
    </footer>
  </div>
</template>

<style scoped>
.detail-shell--apply {
  padding-bottom: calc(82px + env(safe-area-inset-bottom, 0px));
}

.back-btn {
  min-height: 44px;
  padding: 0 8px 0 0;
  color: var(--hhr-color-brand);
}

.detail-main {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.detail-state {
  text-align: center;
  padding: 28px 16px;
}

.detail-state h2 {
  margin-bottom: 8px;
}

.detail-state button {
  margin-top: 12px;
}

.detail-card {
  padding: 16px;
  border-radius: 16px;
}

.detail-overview {
  padding-bottom: 10px;
}

.detail-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.detail-meta-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.cat-pill {
  padding: 3px 9px;
  border-radius: 6px;
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
  font-size: 12px;
  font-weight: 600;
}

.edition-text {
  font-size: 12px;
  color: var(--hhr-color-muted);
}

.status-pill {
  flex-shrink: 0;
  padding: 3px 9px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  background: var(--hhr-color-page);
  color: var(--hhr-color-muted);
}

.status-pill.is-open {
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
}

.status-pill.is-warning {
  background: var(--hhr-color-accent-soft);
  color: var(--hhr-color-status-amber);
}

.detail-title {
  margin: 10px 0 0;
  font-family: var(--hhr-font-body);
  font-size: 20px;
  font-weight: 700;
  line-height: 1.38;
  color: var(--hhr-color-ink);
}

.detail-org {
  margin-top: 8px;
  font-size: 13px;
  color: var(--hhr-color-muted);
}

.detail-actions-bar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 1px minmax(0, 1fr);
  align-items: stretch;
  margin-top: 14px;
  border-top: 1px solid var(--hhr-color-line);
}

.action-cell {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  min-height: 44px;
  padding: 6px 4px;
  color: var(--hhr-color-ink);
  font-size: 13.5px;
  font-weight: 600;
  text-align: center;
  text-decoration: none;
}

.action-cell.is-active {
  color: var(--hhr-color-brand);
}

.action-divider {
  margin: 10px 0;
  background: var(--hhr-color-line);
}

.action-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  color: var(--hhr-color-muted);
  padding: 6px;
}

.fav-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--hhr-color-line);
  font-size: 12px;
  color: var(--hhr-color-brand);
}

.fav-link {
  margin-left: auto;
  font-size: 12px;
  min-height: 36px;
}

.share-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}

.share-btn {
  font-size: 12.5px;
  min-height: 36px;
  padding: 0;
}

.share-msg {
  font-size: 12px;
  color: var(--hhr-color-brand);
}

.manual-copy-box {
  margin-top: 8px;
  padding: 10px;
  border-radius: 10px;
  background: var(--hhr-color-page);
  font-size: 12px;
}

.manual-url {
  margin-top: 4px;
  color: var(--hhr-color-brand);
  word-break: break-all;
  user-select: text;
}

.source-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.source-info {
  flex: 1 1 160px;
  min-width: 0;
}

.source-heading-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.source-heading {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--hhr-color-ink);
}

.source-domain {
  margin-top: 4px;
  font-size: 12.5px;
  color: var(--hhr-color-muted);
}

.copy-btn {
  min-height: 44px;
  padding: 0 12px;
  font-size: 12px;
}

.invalid-source-msg,
.source-feedback {
  margin-top: 8px;
  font-size: 12.5px;
  color: var(--hhr-color-brand);
}

.open-feedback-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.inline-copy-btn {
  min-height: 36px;
  padding: 0 10px;
  font-size: 12px;
}

.disclaimer-box {
  margin-top: 10px;
}

.source-meta {
  margin-top: 8px;
  font-size: 11.5px;
  color: var(--hhr-color-muted);
}

.extra-notices {
  margin-top: 8px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px 10px;
  align-items: center;
  font-size: 12px;
}

.extra-label {
  color: var(--hhr-color-muted);
}

.extra-link {
  min-height: 36px;
  padding: 0;
  color: var(--hhr-color-brand);
  text-decoration: underline;
  font-weight: 600;
}

.extra-invalid {
  color: var(--hhr-color-muted);
  font-size: 12px;
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}

.section-heading {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  color: var(--hhr-color-ink);
}

.section-sub {
  font-size: 12px;
  color: var(--hhr-color-muted);
}

.track-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 12px;
}

.track-pill {
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid var(--hhr-color-line);
  border-radius: 999px;
  background: var(--hhr-color-page);
  color: var(--hhr-color-muted);
  font-size: 12px;
  font-weight: 600;
}

.track-pill.is-active {
  border-color: var(--hhr-color-brand);
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
}

.metrics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(92px, 1fr));
  gap: 8px;
  margin-bottom: 12px;
}

.metric-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 10px 8px;
  border-radius: 12px;
  background: var(--hhr-color-brand-soft);
  text-align: center;
}

.metric-val {
  font-size: 16px;
  font-weight: 700;
  color: var(--hhr-color-ink);
}

.metric-lbl {
  margin-top: 2px;
  font-size: 11px;
  color: var(--hhr-color-muted);
}

.rules-list {
  margin: 0;
  padding-left: 18px;
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--hhr-color-ink);
}

.rules-list li:first-child,
.timeline-list > li:first-child {
  margin-top: 0;
}

.rules-list li + li {
  margin-top: 4px;
}

.empty-note {
  font-size: 13px;
  color: var(--hhr-color-muted);
}

.scope-box {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--hhr-color-line);
  font-size: 12.5px;
}

.scope-line + .scope-line {
  margin-top: 4px;
}

.scope-k {
  color: var(--hhr-color-muted);
}

.scope-v {
  color: var(--hhr-color-ink);
  font-weight: 500;
}

.stage-hint {
  margin-bottom: 10px;
}

.timeline-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.timeline-stage {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.timeline-stage + .timeline-stage {
  margin-top: 10px;
}

.timeline-rail {
  width: 26px;
  flex-shrink: 0;
  padding-top: 8px;
}

.timeline-node {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 1.5px solid var(--hhr-color-line);
  background: var(--hhr-color-surface);
  color: var(--hhr-color-muted);
  font-size: 11px;
  font-weight: 700;
}

.timeline-stage.is-target .timeline-node,
.timeline-stage.is-open .timeline-node {
  border-color: var(--hhr-color-brand);
  background: var(--hhr-color-brand);
  color: var(--hhr-color-surface);
}

.timeline-card {
  flex: 1;
  min-width: 0;
  border: 1px solid var(--hhr-color-line);
  border-radius: 12px;
  background: var(--hhr-color-page);
  overflow: hidden;
}

.timeline-stage.is-open .timeline-card {
  background: var(--hhr-color-brand-soft);
  border-color: var(--hhr-color-brand);
}

.timeline-trigger {
  width: 100%;
  min-height: 44px;
  padding: 10px 12px;
  justify-content: space-between;
  text-align: left;
}

.timeline-title-wrap {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.timeline-name {
  font-size: 14.5px;
  font-weight: 700;
  color: var(--hhr-color-ink);
}

.timeline-toggle {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--hhr-color-brand);
}

.timeline-body {
  padding: 10px 12px 12px;
  border-top: 1px solid var(--hhr-color-line);
  background: var(--hhr-color-surface);
}

.facts-grid {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  gap: 6px 8px;
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
}

.facts-grid dt {
  color: var(--hhr-color-muted);
}

.facts-grid dd {
  margin: 0;
  color: var(--hhr-color-ink);
  overflow-wrap: anywhere;
}

.stage-links {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.stage-source-btn,
.stage-source-link {
  min-height: 36px;
  padding: 0;
  justify-content: flex-start;
  color: var(--hhr-color-brand);
  font-weight: 600;
  text-decoration: underline;
  font-size: 13px;
}

.apply-bar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 10px 16px calc(12px + env(safe-area-inset-bottom, 0px));
  background: var(--hhr-color-surface);
  border-top: 1px solid var(--hhr-color-line);
  z-index: 20;
}

.apply-btn {
  display: flex;
  width: 100%;
  max-width: 448px;
  margin: 0 auto;
}
</style>
