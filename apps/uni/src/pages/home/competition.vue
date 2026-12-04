<script setup lang="ts">
import { pageRouteQuery } from "../../navigation/h5-address";
import { computed, onScopeDispose, reactive, ref } from "vue";
import {
  onBackPress,
  onLoad,
  onNavigationBarButtonTap,
} from "@dcloudio/uni-app";
import { usePageLifecycle } from "../../lifecycle/use-page-lifecycle";
import { useNetworkRecovery } from "../../lifecycle/use-network-recovery";
import { failureHint } from "../../lifecycle/failure-hint";
import { useNetworkStore } from "../../stores/network";
import {
  formatEvaluatedAt,
  parseFilters,
  writeFilters,
  statuses,
} from "@hehuoda/client-domain/competition-discovery";
import CompetitionSourceAction from "../../components/CompetitionSourceAction.vue";
import FormButton from "../../components/FormButton.vue";
import { useSessionStore } from "../../stores/session";
import { competitionApi } from "../../api/competitions";
import {
  createDetailController,
  initialDetailState,
} from "../../stores/detail-controller";
import { openPage, returnToCompetitions } from "../../navigation/navigate";
import CompetitionRequirements from "../../components/CompetitionRequirements.vue";
import CompetitionTimeline from "../../components/CompetitionTimeline.vue";
import {
  detailPrimaryStatus,
  initialStageExpansion,
  openRegistrationNotice,
  noticeLabels,
} from "../../components/competition-detail-model";
import { resolvePublicSourceUrl } from "../../source/public-url";
// #ifdef H5
import { writeH5Clipboard } from "../../source/clipboard-h5";
// #endif
import {
  copyRouteQuery,
  paramMessage,
  parseBusinessId,
  type RouteQuery,
} from "../../navigation/params";
import { useAndroidBack } from "../../navigation/use-android-back";
import { useSafeAreaStyle } from "../../styles/safe-area";

// Android 硬件返回键：弹窗 → 原生栈 → 主 Tab。
const safeAreaStyle = useSafeAreaStyle();
useAndroidBack(onBackPress);

const state = reactive(initialDetailState());
const session = useSessionStore();
const favoriteFeedback = ref("");
function toggleFavorite() {
  if (!state.detail) return;
  const target = state.detail.id;
  if (session.isFavorite(target)) {
    session.removeFavorite(target);
    favoriteFeedback.value = "已取消收藏。";
  } else {
    session.addFavorite(target);
    favoriteFeedback.value = "已收藏，仅在当前会话保留。";
  }
}
// 网络错误态在联网/回前台时静默重拉一次；404 与服务错误保留手动重试。
const recovery = useNetworkRecovery();
const controller = createDetailController(state, competitionApi, recovery.gate);
// 明确断网时重试必然失败，提示改为「恢复联网后自动重试」。
const network = useNetworkStore();
const failure = computed(() =>
  failureHint({ offline: network.offline, error: state.error }),
);
const id = ref("");
recovery.bind(() => {
  if (id.value) void controller.load(id.value);
});
const parameterError = ref("");
const competition = computed(() => state.detail);
const originLabels = {
  official: "官方通知",
  historical: "官方历史信息",
  demo: "虚构交互样例",
};
const stage = ref<unknown>();
const stageExpansion = computed(() =>
  competition.value
    ? initialStageExpansion(competition.value, stage.value)
    : { ids: [], message: "", targetId: null },
);
const primaryStatus = computed(() =>
  detailPrimaryStatus(competition.value?.stages ?? []),
);
const registrationNotice = computed(
  () => competition.value && openRegistrationNotice(competition.value),
);
const primaryNotice = computed(
  () => registrationNotice.value ?? competition.value?.notices[0],
);
const primarySource = computed(() =>
  resolvePublicSourceUrl(primaryNotice.value?.url),
);
const canApply = computed(() =>
  Boolean(registrationNotice.value && primarySource.value),
);
const extraNotices = computed(
  () =>
    competition.value?.notices.filter(
      ({ id }) => id !== primaryNotice.value?.id,
    ) ?? [],
);
const shareFallback = ref("");
let sourceQuery: RouteQuery = {};

function load() {
  if (id.value) return controller.load(id.value);
}
function leave() {
  favoriteFeedback.value = "";
  shareFallback.value = "";
  controller.cancel();
}
function returnToList() {
  returnToCompetitions(sourceQuery);
}
function openFavorites() {
  openPage("favorites", undefined, () => {
    favoriteFeedback.value = "暂时无法打开收藏，请稍后重试。";
  });
}

async function shareCompetition() {
  const item = competition.value;
  if (!item) return;
  shareFallback.value = "";
  // #ifdef H5
  if (typeof globalThis.location !== "undefined") {
    const url = globalThis.location.href;
    if (typeof globalThis.navigator.share === "function") {
      try {
        await globalThis.navigator.share({ title: item.name, url });
        return;
      } catch {
        // 取消分享或系统拒绝时继续尝试复制。
      }
    }
    try {
      await writeH5Clipboard(url);
      uni.showToast({ title: "比赛链接已复制", icon: "none" });
    } catch {
      if (competition.value === item) shareFallback.value = url;
    }
    return;
  }
  // #endif
  // #ifndef H5
  // Android 的页面栈地址不可对外打开，分享同一比赛的公开 H5 路径。
  const target = parseBusinessId(stage.value);
  const query = target.issue
    ? ""
    : `?stage=${encodeURIComponent(target.value)}`;
  const url = `https://hehuoda.xyz/home/competitions/${encodeURIComponent(item.id)}${query}`;
  uni.setClipboardData({
    data: url,
    success: () => uni.showToast({ title: "比赛链接已复制", icon: "none" }),
    fail: () => {
      if (competition.value === item) shareFallback.value = url;
    },
  });
  // #endif
}
onNavigationBarButtonTap(shareCompetition);

onLoad((platformQuery) => {
  const query = pageRouteQuery(platformQuery ?? {});
  controller.cancel();
  state.detail = null;
  state.status = "idle";
  const parsed = parseBusinessId(query.id);
  parameterError.value = parsed.issue ? paramMessage(parsed.issue, "比赛") : "";
  id.value = parsed.issue ? "" : parsed.value;
  stage.value = query.stage;
  sourceQuery = copyRouteQuery(writeFilters(query, parseFilters(query)));
  delete sourceQuery.id;
  delete sourceQuery.stage;
});
usePageLifecycle({ show: () => void load(), hide: leave });
const unregisterReset = session.registerReset(
  Symbol("competition-detail"),
  () => {
    leave();
    state.detail = null;
    state.status = "idle";
  },
);
onScopeDispose(unregisterReset);
</script>

<template>
  <view
    class="hhr-page detail-page"
    :class="{ 'detail-page--apply': canApply }"
    :style="safeAreaStyle"
  >
    <view class="detail-inner">
      <view v-if="state.status !== 'ready'" class="detail-navigation"
        ><FormButton variant="reveal" @click="returnToList"
          >← 返回比赛列表</FormButton
        ></view
      >
      <view v-if="parameterError" class="hhr-panel detail-panel" role="alert">
        <text class="detail-title">无法打开比赛详情</text
        ><text class="detail-paragraph">{{ parameterError }}</text>
      </view>
      <view
        v-else-if="state.status === 'loading' || state.status === 'idle'"
        class="hhr-panel detail-panel"
        role="status"
        >正在加载比赛详情…</view
      >
      <view
        v-else-if="state.status === 'error'"
        class="hhr-panel detail-panel"
        role="alert"
      >
        <text class="detail-title">{{ failure.title }}</text>
        <text class="detail-paragraph">{{ failure.message }}</text>
        <text
          v-if="failure.showRequestId && state.requestId"
          class="detail-note"
          >请求编号：{{ state.requestId }}</text
        >
        <FormButton v-if="failure.retryable" class="detail-retry" @click="load"
          >重试加载</FormButton
        >
      </view>
      <view
        v-else-if="state.status === 'missing'"
        class="hhr-panel detail-panel"
      >
        <text class="detail-title">比赛不存在</text
        ><text class="detail-paragraph muted"
          >未找到这项比赛，比赛可能未公开或链接已失效。请返回列表重新选择。</text
        >
      </view>
      <template v-else-if="competition">
        <view class="detail-panel detail-overview">
          <view class="detail-overview__content">
            <view class="detail-meta-row">
              <view class="detail-meta-left">
                <text class="detail-cat-pill">{{ competition.category }}</text>
                <text v-if="competition.edition" class="detail-edition">{{
                  competition.edition
                }}</text>
              </view>
              <text class="detail-status-pill" :data-status="primaryStatus">{{
                statuses[primaryStatus]
              }}</text>
            </view>
            <text class="detail-title" role="heading" aria-level="1">{{
              competition.name
            }}</text>
            <view v-if="competition.organizer" class="detail-org-row">
              <view class="detail-icon-layers" aria-hidden="true">
                <view class="detail-icon-layers__a" />
                <view class="detail-icon-layers__b" />
              </view>
              <text class="detail-org-text"
                >主办 / 组织：{{ competition.organizer }}</text
              >
            </view>
            <view class="detail-campus-art" aria-hidden="true">
              <view class="detail-campus-hill" />
              <view class="detail-campus-tree detail-campus-tree--sm" />
              <view class="detail-campus-tree detail-campus-tree--lg" />
              <view class="detail-campus-wing" />
              <view class="detail-campus-tower">
                <view class="detail-campus-spire" />
                <view class="detail-campus-roof" />
                <view class="detail-campus-clock" />
              </view>
            </view>
          </view>
          <view class="detail-actions">
            <FormButton
              variant="reveal"
              class="detail-action-cell"
              :class="{ 'is-active': session.isFavorite(competition.id) }"
              :aria-pressed="session.isFavorite(competition.id)"
              @click="toggleFavorite"
            >
              <view
                class="detail-icon-bookmark"
                :class="{ 'is-filled': session.isFavorite(competition.id) }"
                aria-hidden="true"
              />
              <text>{{
                session.isFavorite(competition.id) ? "已收藏比赛" : "收藏比赛"
              }}</text>
            </FormButton>
            <view class="detail-action-divider" aria-hidden="true" />
            <CompetitionSourceAction
              v-if="primaryNotice && primarySource"
              :notice="primaryNotice"
              compact
              detail-action="link"
              link-label="查看官方通知 ↗"
              class="detail-notice-link"
            >
              <template #link-icon
                ><view class="detail-icon-ext" aria-hidden="true"
              /></template>
            </CompetitionSourceAction>
            <text v-else class="detail-action-empty">暂无官方原文入口</text>
          </view>
          <view
            v-if="favoriteFeedback || session.favoriteCount"
            class="detail-fav-strip"
          >
            <text v-if="favoriteFeedback" role="status">{{
              favoriteFeedback
            }}</text>
            <FormButton
              variant="reveal"
              class="detail-favorites"
              @click="openFavorites"
              >查看我的收藏（{{ session.favoriteCount }}）›</FormButton
            >
          </view>
          <!-- #ifdef H5 -->
          <!-- DCloud H5 的原生导航图标不可聚焦，提供同一动作的键盘入口。 -->
          <FormButton
            variant="reveal"
            class="detail-share"
            @click="shareCompetition"
            >分享比赛</FormButton
          >
          <!-- #endif -->
        </view>
        <view v-if="shareFallback" class="detail-panel" role="status">
          <text class="detail-note"
            >无法复制比赛链接，请选中下方地址手动复制。</text
          >
          <text
            class="detail-manual-link"
            :selectable="true"
            :user-select="true"
            >{{ shareFallback }}</text
          >
        </view>
        <view class="detail-panel detail-source">
          <view class="detail-source__top">
            <view class="detail-source__info">
              <view class="detail-source__title-row">
                <view
                  v-if="primarySource && primaryNotice?.checkedAt"
                  class="detail-icon-shield"
                  aria-hidden="true"
                >
                  <view class="detail-icon-shield__check" />
                </view>
                <text
                  class="detail-source__heading"
                  role="heading"
                  aria-level="2"
                  >{{
                    primarySource && primaryNotice?.checkedAt
                      ? "官方来源已核验"
                      : "官方来源"
                  }}</text
                >
              </view>
              <text v-if="primaryNotice" class="detail-source__domain"
                >{{ primaryNotice.publisher
                }}{{
                  primarySource ? ` · ${primarySource.hostname}` : ""
                }}</text
              >
            </view>
            <CompetitionSourceAction
              v-if="primaryNotice && primarySource"
              :notice="primaryNotice"
              compact
              detail-action="copy"
              class="detail-source-copy"
            />
          </view>
          <text v-if="!primarySource" class="detail-source__domain">{{
            competition.origin === "demo"
              ? "此记录为虚构交互样例，没有官方来源或真实报名入口。"
              : "暂无可打开的官方原文，请向组织单位核对报名安排。"
          }}</text>
          <view class="detail-disclaimer-box">
            <view class="detail-icon-info" aria-hidden="true">i</view>
            <text class="detail-disclaimer-text"
              >提示：平台展示不等于官方报名，具体报名要求以官方通知为准。</text
            >
          </view>
          <view class="detail-source__foot">
            <text class="detail-source__meta"
              >信息来源：{{ originLabels[competition.origin] }} · 状态计算：{{
                formatEvaluatedAt(competition.evaluatedAt)
              }}（北京时间）</text
            >
            <view v-if="extraNotices.length" class="detail-extra-notices">
              <text class="detail-extra-label">补充文件：</text>
              <CompetitionSourceAction
                v-for="notice in extraNotices"
                :key="notice.id"
                :notice="notice"
                compact
                detail-action="link"
                :link-label="`${notice.publisher}·${noticeLabels[notice.kind]}`"
              />
            </view>
          </view>
        </view>
        <CompetitionRequirements
          :competition="competition"
          class="detail-panel"
        />
        <CompetitionTimeline
          :competition="competition"
          :initial-expanded-ids="stageExpansion.ids"
          :target-stage-id="stageExpansion.targetId"
          :hint="stageExpansion.message"
          class="detail-panel"
        />
        <view v-if="canApply && primaryNotice" class="detail-apply">
          <CompetitionSourceAction
            :notice="primaryNotice"
            compact
            detail-action="link"
            link-label="前往官方报名 ↗"
          />
        </view>
      </template>
    </view>
  </view>
</template>

<style scoped>
.detail-page {
  --detail-safe-bottom: var(
    --hhr-safe-bottom,
    env(safe-area-inset-bottom, 0px)
  );
  padding: 12px 16px calc(74px + var(--detail-safe-bottom));
  font-family: var(--hhr-font-body);
  font-size: 14px;
  line-height: 1.65;
}
.detail-page--apply {
  padding-bottom: calc(136px + var(--detail-safe-bottom));
}
.detail-inner {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 480px;
  margin: 0 auto;
}
.detail-panel {
  position: relative;
  box-sizing: border-box;
  min-width: 0;
  padding: 16px;
  border: 1px solid var(--hhr-color-line);
  border-radius: 16px;
  background: var(--hhr-color-surface);
}
.detail-overview {
  padding: 16px 16px 0;
  overflow: hidden;
}
.detail-overview__content {
  position: relative;
  isolation: isolate;
}
.detail-campus-art {
  position: absolute;
  right: -8px;
  bottom: -14px;
  width: 120px;
  height: 72px;
  pointer-events: none;
  z-index: -1;
  opacity: 0.45;
}
.detail-campus-hill {
  position: absolute;
  right: -14px;
  bottom: 0;
  width: 132px;
  height: 22px;
  border-radius: 50% 50% 0 0;
  background: var(--hhr-color-brand-soft);
}
.detail-campus-tree {
  position: absolute;
  bottom: 6px;
  border-radius: 50% 50% 45% 45%;
  background: var(--hhr-color-brand-soft);
  background: color-mix(
    in oklab,
    var(--hhr-color-brand) 22%,
    var(--hhr-color-brand-soft)
  );
}
.detail-campus-tree--lg {
  right: 6px;
  width: 24px;
  height: 28px;
}
.detail-campus-tree--sm {
  right: 24px;
  width: 16px;
  height: 18px;
}
.detail-campus-wing {
  position: absolute;
  right: 34px;
  bottom: 4px;
  width: 58px;
  height: 18px;
  border-radius: 3px 3px 0 0;
  background: var(--hhr-color-brand-soft);
}
.detail-campus-tower {
  position: absolute;
  right: 52px;
  bottom: 4px;
  width: 22px;
  height: 44px;
  border-radius: 3px 3px 0 0;
  background: var(--hhr-color-brand-soft);
  background: color-mix(
    in oklab,
    var(--hhr-color-brand) 20%,
    var(--hhr-color-brand-soft)
  );
}
.detail-campus-spire {
  position: absolute;
  left: 9px;
  top: -13px;
  width: 4px;
  height: 14px;
  border-radius: 2px;
  background: var(--hhr-color-brand-soft);
  background: color-mix(
    in oklab,
    var(--hhr-color-brand) 26%,
    var(--hhr-color-brand-soft)
  );
}
.detail-campus-roof {
  position: absolute;
  left: 3px;
  top: -7px;
  width: 16px;
  height: 9px;
  border-radius: 8px 8px 0 0;
  background: var(--hhr-color-brand-soft);
  background: color-mix(
    in oklab,
    var(--hhr-color-brand) 24%,
    var(--hhr-color-brand-soft)
  );
}
.detail-campus-clock {
  position: absolute;
  left: 7px;
  top: 7px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--hhr-color-surface);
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
  min-width: 0;
  flex-wrap: wrap;
}
.detail-cat-pill {
  padding: 3px 9px;
  border-radius: 6px;
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
  font-size: 12px;
  font-weight: 600;
}
.detail-edition {
  font-size: 12px;
  color: var(--hhr-color-muted);
}
.detail-status-pill {
  flex-shrink: 0;
  padding: 3px 9px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  background: var(--hhr-color-page);
  color: var(--hhr-color-muted);
}
.detail-status-pill[data-status="open"] {
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
}
.detail-status-pill:not([data-status="open"], [data-status="closed"]) {
  background: var(--hhr-color-accent-soft);
  color: var(--hhr-color-status-amber);
}
.detail-title {
  display: block;
  margin-top: 10px;
  font-size: 20px;
  font-weight: 700;
  line-height: 1.38;
  color: var(--hhr-color-ink);
}
.detail-org-row {
  margin-top: 10px;
  display: flex;
  align-items: center;
  gap: 7px;
}
.detail-org-text {
  font-size: 13px;
  line-height: 1.5;
  color: var(--hhr-color-muted);
}

.detail-actions {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 1px minmax(0, 1fr);
  align-items: stretch;
  margin-top: 14px;
  border-top: 1px solid var(--hhr-color-line);
}
.detail-action-cell,
.detail-notice-link :deep(.source-link),
.detail-notice-link :deep(.source-button) {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  min-height: 44px;
  margin: 0;
  padding: 4px;
  color: var(--hhr-color-ink);
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.4;
  text-align: center;
  text-decoration: none;
  word-break: normal;
}
.detail-action-cell.is-active {
  color: var(--hhr-color-brand);
}
.detail-action-divider {
  margin: 10px 0;
  background: var(--hhr-color-line);
}
.detail-action-empty {
  align-self: center;
  text-align: center;
  font-size: 12px;
  color: var(--hhr-color-muted);
}
.detail-fav-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 8px;
  padding: 0 0 4px;
  border-top: 1px solid var(--hhr-color-line);
  font-size: 12px;
  color: var(--hhr-color-brand);
}
.detail-navigation :deep(.hhr-button),
.detail-favorites,
.detail-share {
  width: auto;
  display: inline-flex;
  padding: 0;
  margin: 0;
}
.detail-favorites {
  margin-left: auto;
  font-size: 12px;
  font-weight: 600;
}
.detail-share:not(:focus) {
  position: absolute;
  width: 1px;
  min-height: 0;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.detail-share:focus {
  margin-left: 10px;
}

.detail-source {
  padding: 14px 16px;
}
.detail-source__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.detail-source__info {
  flex: 1;
  min-width: 0;
}
.detail-source__title-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.detail-source__heading {
  font-size: 15px;
  font-weight: 700;
  color: var(--hhr-color-ink);
}
.detail-source__domain {
  display: block;
  margin-top: 3px;
  font-size: 12.5px;
  color: var(--hhr-color-muted);
}

.detail-source__top {
  flex-wrap: wrap;
}
.detail-source__info {
  flex-basis: 140px;
}
.detail-source-copy :deep(.source-button) {
  position: relative;
  isolation: isolate;
  margin: 0;
  min-height: 44px;
  padding: 0 12px;
  color: var(--hhr-color-brand);
  font-size: 12px;
  font-weight: 600;
}
.detail-source-copy :deep(.source-button)::before {
  position: absolute;
  z-index: -1;
  inset: 6px 0;
  border-radius: 8px;
  background: var(--hhr-color-brand-soft);
  content: "";
}
.detail-source-copy:has(.source-url) {
  width: 100%;
}
.detail-disclaimer-box {
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--hhr-color-page);
  display: flex;
  align-items: flex-start;
  gap: 7px;
}
.detail-disclaimer-text {
  font-size: 12px;
  line-height: 1.5;
  color: var(--hhr-color-muted);
}
.detail-source__foot {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.detail-source__meta {
  font-size: 11.5px;
  color: var(--hhr-color-muted);
}
.detail-extra-notices {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}
.detail-extra-label {
  color: var(--hhr-color-muted);
}
.detail-icon-layers {
  position: relative;
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}
.detail-icon-layers__a,
.detail-icon-layers__b {
  position: absolute;
  left: 2px;
  width: 9px;
  height: 9px;
  border: 1.4px solid var(--hhr-color-muted);
  border-radius: 2px;
  transform: rotate(45deg) skew(-10deg, -10deg);
}
.detail-icon-layers__a {
  top: 0;
  background: var(--hhr-color-surface);
}
.detail-icon-layers__b {
  top: 5px;
}
.detail-icon-layers--brand .detail-icon-layers__a,
.detail-icon-layers--brand .detail-icon-layers__b {
  border-color: var(--hhr-color-brand);
}
.detail-icon-bookmark {
  width: 11px;
  height: 14px;
  flex-shrink: 0;
  position: relative;
  border: 1.5px solid currentColor;
  border-bottom: 0;
  border-radius: 2px 2px 0 0;
}
.detail-icon-bookmark::after {
  content: "";
  position: absolute;
  left: -1.5px;
  right: -1.5px;
  bottom: -1px;
  height: 5px;
  background: currentColor;
  clip-path: polygon(0 0, 100% 0, 100% 100%, 50% 30%, 0 100%);
}
.detail-icon-bookmark.is-filled {
  background: currentColor;
  border-bottom: 0;
}
.detail-icon-bookmark.is-filled::after {
  bottom: -4px;
  height: 5px;
}
.detail-icon-ext {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  position: relative;
  border-left: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  border-top: 1.5px solid transparent;
  border-right: 1.5px solid transparent;
  border-radius: 2px;
}
.detail-icon-ext::before {
  content: "";
  position: absolute;
  right: -1px;
  top: -1px;
  width: 6px;
  height: 6px;
  border-top: 1.5px solid currentColor;
  border-right: 1.5px solid currentColor;
}
.detail-icon-ext::after {
  content: "";
  position: absolute;
  right: 1px;
  top: 2px;
  width: 7px;
  height: 1.5px;
  background: currentColor;
  transform: rotate(-45deg);
  transform-origin: right center;
}
.detail-icon-shield {
  width: 14px;
  height: 16px;
  flex-shrink: 0;
  border-radius: 3px 3px 8px 8px;
  background: var(--hhr-color-brand);
  position: relative;
}
.detail-icon-shield__check {
  position: absolute;
  left: 4px;
  top: 4px;
  width: 6px;
  height: 3.5px;
  border-left: 1.6px solid var(--hhr-color-surface);
  border-bottom: 1.6px solid var(--hhr-color-surface);
  transform: rotate(-45deg);
}
.detail-icon-info {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  margin-top: 2px;
  border-radius: 50%;
  border: 1.3px solid var(--hhr-color-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 9px;
  font-weight: 700;
  color: var(--hhr-color-muted);
}

.detail-paragraph,
.detail-note,
.detail-manual-link {
  display: block;
  margin-top: 4px;
}
.detail-note {
  font-size: 12px;
  color: var(--hhr-color-muted);
}
.detail-manual-link {
  user-select: text;
}
.detail-apply {
  position: fixed;
  z-index: 10;
  inset: auto 0 0;
  padding: 8px 16px calc(8px + var(--detail-safe-bottom));
  border-top: 1px solid var(--hhr-color-line);
  background: var(--hhr-color-surface);
}
.detail-apply > :deep(.source-action) {
  position: relative;
  max-width: 448px;
  margin: 0 auto;
}
.detail-apply :deep(.source-link),
.detail-apply :deep(.source-button) {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  width: 100%;
  margin: 0;
  padding: 6px 12px;
  border-radius: 12px;
  background: var(--hhr-color-brand);
  color: var(--hhr-color-surface);
  font-size: 14px;
  font-weight: 700;
  text-decoration: none;
}
.detail-apply :deep(.source-feedback) {
  position: absolute;
  bottom: calc(100% + 8px);
  inset-inline: 0;
  padding: 8px;
  border: 1px solid var(--hhr-color-line);
  background: var(--hhr-color-surface);
}
.detail-retry {
  margin-top: 12px;
}
.muted {
  color: var(--hhr-color-muted);
}
</style>
