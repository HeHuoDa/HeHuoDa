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
const noticeLabels = {
  registration: "报名通知",
  supplement: "补充通知",
  award: "获奖公示",
  news: "新闻回顾",
};
const stage = ref<unknown>();
const stageExpansion = computed(() =>
  competition.value
    ? initialStageExpansion(competition.value, stage.value)
    : { ids: [], message: "" },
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
      <view class="detail-navigation"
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
          <view class="detail-overview-content">
            <view class="detail-meta">
              <text class="detail-badge">{{ competition.category }}</text>
              <text
                v-if="competition.edition"
                class="detail-note detail-edition"
                >{{ competition.edition }}</text
              >
              <text
                class="detail-badge detail-status"
                :data-status="primaryStatus"
                >{{ statuses[primaryStatus] }}</text
              >
            </view>
            <text class="detail-title" role="heading" aria-level="1">{{
              competition.name
            }}</text>
            <text v-if="competition.organizer" class="detail-paragraph"
              >主办 / 组织单位：{{ competition.organizer }}</text
            >
            <view class="detail-campus" aria-hidden="true" />
          </view>
          <view class="detail-actions">
            <FormButton
              :variant="
                session.isFavorite(competition.id) ? 'soft' : 'secondary'
              "
              :aria-pressed="session.isFavorite(competition.id)"
              @click="toggleFavorite"
              >{{
                session.isFavorite(competition.id) ? "已收藏比赛" : "收藏比赛"
              }}</FormButton
            >
            <CompetitionSourceAction
              v-if="primaryNotice && primarySource"
              :notice="primaryNotice"
              compact
              detail-action="link"
              link-label="查看官方通知 ↗"
              class="detail-notice-link"
            />
          </view>
          <FormButton
            variant="reveal"
            class="detail-favorites"
            @click="openFavorites"
            >查看我的收藏</FormButton
          >
          <!-- #ifdef H5 -->
          <!-- DCloud H5 的原生导航图标不可聚焦，提供同一动作的键盘入口。 -->
          <FormButton
            variant="reveal"
            class="detail-share"
            @click="shareCompetition"
            >分享比赛</FormButton
          >
          <!-- #endif -->
          <text class="detail-note">收藏仅在当前会话保留。</text>
          <text v-if="favoriteFeedback" class="detail-note" role="status">{{
            favoriteFeedback
          }}</text>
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
        <text
          v-if="stageExpansion.message"
          class="detail-location-feedback"
          role="status"
          >{{ stageExpansion.message }}</text
        >
        <view class="detail-panel">
          <view class="detail-source-header">
            <view class="detail-source-meta">
              <text class="detail-heading" role="heading" aria-level="2">{{
                primarySource && primaryNotice?.checkedAt
                  ? "官方来源已核验"
                  : "官方来源"
              }}</text>
              <text v-if="primaryNotice" class="detail-paragraph">{{
                primaryNotice.publisher
              }}</text>
              <text v-if="primarySource" class="detail-note">{{
                primarySource.hostname
              }}</text>
            </view>
            <CompetitionSourceAction
              v-if="primaryNotice && primarySource"
              :notice="primaryNotice"
              compact
              detail-action="copy"
              class="detail-source-copy"
            />
          </view>
          <text v-if="!primarySource" class="detail-paragraph muted">{{
            competition.origin === "demo"
              ? "此记录为虚构交互样例，没有官方来源或真实报名入口。"
              : "暂无可打开的官方原文，请向组织单位核对报名安排。"
          }}</text>
          <text class="detail-disclaimer"
            >平台展示不等于官方报名。报名资格、名额和最新安排以官方通知为准。</text
          >
          <text class="detail-note"
            >信息来源：{{ originLabels[competition.origin] }}</text
          >
          <text class="detail-note"
            >状态计算时间：{{
              formatEvaluatedAt(competition.evaluatedAt)
            }}（北京时间）</text
          >
          <view v-if="extraNotices.length" class="detail-extra-sources">
            <text class="detail-note">其他官方通知</text>
            <CompetitionSourceAction
              v-for="notice in extraNotices"
              :key="notice.id"
              :notice="notice"
              compact
              detail-action="link"
              :link-label="`${noticeLabels[notice.kind]} · ${notice.title} ↗`"
            />
          </view>
        </view>
        <CompetitionRequirements
          :competition="competition"
          class="detail-panel"
        />
        <CompetitionTimeline
          :competition="competition"
          :initial-expanded-ids="stageExpansion.ids"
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
  padding: 12px 16px calc(16px + var(--detail-safe-bottom));
  font-family: var(--hhr-font-body);
  font-size: 14px;
  line-height: 1.55;
}
.detail-page--apply {
  padding-bottom: calc(80px + var(--detail-safe-bottom));
}
.detail-inner {
  display: grid;
  gap: 12px;
  max-width: 680px;
  margin: 0 auto;
}
.detail-navigation :deep(.hhr-button),
.detail-favorites,
.detail-share {
  width: auto;
  display: inline-flex;
  padding: 0;
  margin: 0;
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
.detail-panel {
  box-sizing: border-box;
  min-width: 0;
  padding: 16px;
  border: 1px solid var(--hhr-color-line);
  border-radius: 16px;
  background: var(--hhr-color-surface);
}
.detail-overview-content {
  position: relative;
  isolation: isolate;
}
.detail-campus {
  position: absolute;
  z-index: -1;
  right: 0;
  bottom: 0;
  width: 72px;
  height: 46px;
  background: var(--hhr-color-brand);
  opacity: 0.09;
  pointer-events: none;
  clip-path: polygon(
    0 100%,
    0 54%,
    22% 54%,
    22% 40%,
    36% 40%,
    36% 24%,
    50% 0,
    64% 24%,
    64% 40%,
    78% 40%,
    78% 54%,
    100% 54%,
    100% 100%
  );
}
.detail-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  margin-bottom: 10px;
}
.detail-edition {
  flex: 1 1 auto;
}
.detail-badge {
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
  font-size: 12px;
  font-weight: 600;
}
.detail-status {
  background: var(--hhr-color-accent-soft);
  color: var(--hhr-color-status-amber);
}
.detail-status[data-status="closed"] {
  background: var(--hhr-color-page);
  color: var(--hhr-color-muted);
}
.detail-status[data-status="open"] {
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
}
.detail-title,
.detail-heading,
.detail-paragraph,
.detail-note,
.detail-disclaimer,
.detail-manual-link {
  display: block;
  overflow-wrap: anywhere;
}
.detail-title {
  font-size: 20px;
  font-weight: 700;
  line-height: 1.4;
}
.detail-heading {
  font-size: 17px;
  font-weight: 700;
  line-height: 1.4;
}
.detail-paragraph,
.detail-note {
  margin-top: 4px;
}
.detail-note {
  font-size: 12px;
  color: var(--hhr-color-muted);
}
.detail-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
  gap: 8px;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--hhr-color-line);
}
.detail-actions :deep(.hhr-button) {
  padding: 8px;
}
.detail-notice-link :deep(.source-link),
.detail-apply :deep(.source-link),
.detail-apply :deep(.hhr-button) {
  box-sizing: border-box;
  display: flex;
  justify-content: center;
  align-items: center;
  width: 100%;
  margin: 0;
  min-height: 44px;
  padding: 8px;
  border-radius: 9px;
  background: var(--hhr-color-brand);
  color: var(--hhr-color-surface);
  font: 600 14px/1.5 var(--hhr-font-body);
  text-align: center;
  text-decoration: none;
}
.detail-notice-link :deep(.hhr-button) {
  width: 100%;
  margin: 0;
}
.detail-source-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 4px 12px;
}
.detail-source-meta {
  flex: 1 1 145px;
  min-width: 0;
}
.detail-source-copy :deep(.source-button) {
  margin: 0;
}
.detail-source-copy:has(.source-url) {
  width: 100%;
}
.detail-disclaimer,
.detail-location-feedback {
  display: block;
  padding: 8px 10px;
  border-radius: 8px;
  color: var(--hhr-color-status-amber);
  background: var(--hhr-color-accent-soft);
}
.detail-disclaimer {
  margin: 10px 0;
  font-size: 12px;
}
.detail-extra-sources {
  margin-top: 8px;
  border-top: 1px solid var(--hhr-color-line);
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
  max-width: 648px;
  margin: 0 auto;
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
