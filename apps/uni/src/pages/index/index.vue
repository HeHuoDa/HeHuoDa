<script setup lang="ts">
import { pageRouteQuery } from "../../navigation/h5-address";
import { computed, onScopeDispose, reactive, ref } from "vue";
import { onBackPress, onLoad } from "@dcloudio/uni-app";
import { usePageLifecycle } from "../../lifecycle/use-page-lifecycle";
import { useNetworkRecovery } from "../../lifecycle/use-network-recovery";
import { failureHint } from "../../lifecycle/failure-hint";
import { useNetworkStore } from "../../stores/network";
import { useSessionStore } from "../../stores/session";
import {
  formatEvaluatedAt,
  parseFilters,
  writeFilters,
} from "@hehuoda/client-domain/competition-discovery";
import type { CollegeSelection } from "@hehuoda/client-domain/college-selection";
import CompetitionEditionCard from "../../components/CompetitionEditionCard.vue";
import CompetitionFilterCard from "../../components/CompetitionFilterCard.vue";
import CollegeSelectSheet from "../../components/CollegeSelectSheet.vue";
import FormButton from "../../components/FormButton.vue";
import LoadingIndicator from "../../components/LoadingIndicator.vue";
import { competitionApi } from "../../api/competitions";
import {
  createDiscoveryController,
  initialDiscoveryState,
} from "../../stores/discovery-controller";
import { openPage } from "../../navigation/navigate";
import { copyRouteQuery } from "../../navigation/params";
import { useH5Query } from "../../navigation/use-h5-query";
import { currentH5Query } from "../../navigation/h5-address";
import { useNavigationStore } from "../../stores/navigation";
import { useAndroidBack } from "../../navigation/use-android-back";
import { useSafeAreaStyle } from "../../styles/safe-area";

// Android 硬件返回键：弹窗（学院多选面板）→ 原生栈 → 主 Tab。
const safeAreaStyle = useSafeAreaStyle();
useAndroidBack(onBackPress);

const state = reactive(initialDiscoveryState());
// 联网恢复或回前台时只对网络错误态重拉一次，已就绪的列表不重刷。
const recovery = useNetworkRecovery();
const controller = createDiscoveryController(
  state,
  competitionApi,
  recovery.gate,
);
// 「明确离线」与「请求失败/超时」必须给不同反馈：前者重试无用，
// 后者才需要请求编号与手动重试。
const network = useNetworkStore();
const failure = computed(() =>
  failureHint({ offline: network.offline, error: state.error }),
);
recovery.bind(() => controller.load());
const search = ref("");
const sheetOpen = ref(false);
const navigation = useNavigationStore();
const noColleges = computed(
  () => state.filters.hosts !== "all" && !state.filters.hosts.length,
);
const hasActiveFilter = computed(
  () =>
    state.filters.hosts !== "all" ||
    Boolean(state.filters.q) ||
    Boolean(state.filters.status),
);
function reset() {
  search.value = "";
  void controller.update(parseFilters({}));
}
function updateHosts(hosts: CollegeSelection) {
  sheetOpen.value = false;
  void controller.update({ hosts });
}
function openCompetition(id: string, stage?: string) {
  // 卡片主体进入概览；赛段胶囊附带 stage 定位。筛选条件随地址带到详情以便返回恢复。
  openPage("competition-detail", {
    ...writeFilters(currentH5Query(), state.filters),
    id,
    stage,
  });
}
onLoad((platformQuery) => {
  const query = pageRouteQuery(platformQuery ?? {});
  state.filters = parseFilters(query ?? {});
  search.value = state.filters.q;
});
usePageLifecycle({
  show() {
    const query = navigation.consumeTabQuery("home");
    if (query) {
      controller.cancel();
      state.filters = parseFilters(query);
      search.value = state.filters.q;
      void controller.load();
      return;
    }
    void controller.resume();
  },
  hide: controller.cancel,
});
const unregisterReset = useSessionStore().registerReset(
  Symbol("discovery"),
  () => {
    controller.cancel();
    state.response = null;
    state.status = "idle";
    sheetOpen.value = false;
  },
);
onScopeDispose(unregisterReset);
useH5Query(
  "home",
  () => copyRouteQuery(writeFilters({}, state.filters)),
  (query) => {
    controller.cancel();
    state.filters = parseFilters(query);
    search.value = state.filters.q;
    void controller.load();
  },
);
</script>

<template>
  <view class="hhr-page hhr-page--tab discovery-page" :style="safeAreaStyle">
    <view class="discovery-inner">
      <view class="discovery-hero">
        <text class="discovery-title" role="heading" aria-level="1"
          >发现比赛，找到同路人</text
        >
        <text class="discovery-sub"
          >按比赛届次聚合呈现，可直接筛选承办学院与报名状态。</text
        >
      </view>
      <CompetitionFilterCard
        v-model:search="search"
        :hosts="state.filters.hosts"
        :status="state.filters.status"
        :committed="state.filters.q"
        @update:hosts="updateHosts"
        @update:status="controller.update({ status: $event })"
        @search="controller.update({ q: $event })"
        @open-colleges="sheetOpen = true"
      />
      <view class="discovery-results" role="region" aria-label="比赛发现">
        <view class="discovery-results-header">
          <text class="discovery-section-heading" role="heading" aria-level="2"
            >比赛一览</text
          >
          <view class="discovery-results-meta">
            <text
              v-if="state.status === 'loading' || state.response"
              class="discovery-count"
              role="status"
              aria-live="polite"
              >{{
                state.status === "loading"
                  ? "统计中…"
                  : `${state.response?.totalCompetitions} 项比赛 · ${state.response?.totalStages} 个赛段`
              }}</text
            >
            <FormButton
              v-if="hasActiveFilter"
              variant="reveal"
              class="discovery-reset"
              @click="reset"
              >重置</FormButton
            >
          </view>
        </view>
        <view
          v-if="state.status === 'loading' || state.status === 'idle'"
          class="hhr-panel discovery-feedback"
          role="status"
        >
          <LoadingIndicator label="正在加载比赛" />
          <text>{{
            state.directoryStatus === "loading"
              ? "正在加载学院目录…"
              : "正在加载比赛…"
          }}</text>
        </view>
        <view
          v-else-if="state.status === 'error'"
          class="hhr-panel discovery-feedback"
          role="alert"
        >
          <text class="discovery-feedback-title">{{ failure.title }}</text>
          <text>{{ failure.message }}</text>
          <text
            v-if="failure.showRequestId && state.requestId"
            class="discovery-request-id"
            >请求编号：{{ state.requestId }}</text
          >
          <FormButton
            v-if="failure.retryable"
            variant="secondary"
            class="discovery-action"
            @click="controller.load()"
            >重试加载</FormButton
          >
        </view>
        <view
          v-else-if="!state.response?.items.length"
          class="hhr-panel discovery-feedback"
          role="status"
        >
          <text class="discovery-feedback-title">{{
            noColleges ? "尚未选择学院" : "暂时没有匹配的比赛"
          }}</text>
          <text class="discovery-feedback-description">{{
            noColleges
              ? "已取消全部学院，可在上方院徽栏点「全部」或打开完整面板重新选择。"
              : "试试其他学院、状态或关键词，也可以重置全部筛选。"
          }}</text>
          <FormButton
            variant="secondary"
            class="discovery-action"
            @click="noColleges ? updateHosts('all') : reset()"
            >{{ noColleges ? "选回全部学院" : "重置全部筛选" }}</FormButton
          >
        </view>
        <view v-else class="discovery-cards">
          <CompetitionEditionCard
            v-for="item in state.response.items"
            :key="item.competition.id"
            :item="item"
            @open="openCompetition"
          />
        </view>
        <view
          v-if="state.response?.items.length"
          class="discovery-pagination"
          role="navigation"
          aria-label="比赛分页"
        >
          <FormButton
            variant="secondary"
            :disabled="state.filters.page <= 1"
            @click="controller.page(state.filters.page - 1)"
            >上一页</FormButton
          >
          <text
            >第 {{ state.filters.page }} /
            {{ state.response.totalPages }} 页</text
          >
          <FormButton
            variant="secondary"
            :disabled="!state.response.hasMore"
            @click="controller.page(state.filters.page + 1)"
            >下一页</FormButton
          >
        </view>
        <text class="discovery-disclaimer"
          >状态计算时间：{{
            state.response
              ? formatEvaluatedAt(state.response.evaluatedAt)
              : "待获取"
          }}（北京时间）。报名时段内不保证名额或资格通过，最新安排以官方通知为准。</text
        >
      </view>
      <CollegeSelectSheet
        :open="sheetOpen"
        :selection="state.filters.hosts"
        @close="sheetOpen = false"
        @confirm="updateHosts"
      />
    </view>
  </view>
</template>

<style scoped>
/* 固定 px 间距沿 ADR 0013，避免 uni H5 根字号缩放改变手机首屏布局。 */
.discovery-page {
  padding-top: 14px;
  padding-right: 16px;
  padding-left: 16px;
}
.discovery-inner {
  max-width: 480px;
  margin: 0 auto;
}
.discovery-hero {
  margin-bottom: 8px;
}
.discovery-title {
  display: block;
  font-family: var(--hhr-font-display);
  font-size: 22px;
  font-weight: 600;
  line-height: 1.3;
  color: var(--hhr-color-ink);
}
.discovery-sub {
  display: block;
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--hhr-color-muted);
}
.discovery-results {
  min-width: 0;
  margin-top: 12px;
}
.discovery-results-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.discovery-section-heading {
  font-family: var(--hhr-font-display);
  font-size: 18px;
  font-weight: 600;
  color: var(--hhr-color-ink);
}
.discovery-results-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.discovery-count {
  font-size: 12px;
  color: var(--hhr-color-brand);
}
.discovery-results-meta :deep(.hhr-button) {
  position: relative;
  min-height: 28px;
  margin: 0;
  padding: 0 8px;
  font-size: 12px;
}
/* 外观 28px，伪元素把触控区扩到 44px，不撑高结果标题行。 */
.discovery-results-meta :deep(.hhr-button)::after {
  content: "";
  position: absolute;
  inset: -8px -6px;
}
.discovery-feedback {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 24px 16px;
  font-size: 14px;
  text-align: center;
}
.discovery-feedback > text {
  display: block;
}
.discovery-feedback-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--hhr-color-ink);
}
.discovery-feedback-description {
  font-size: 13px;
  color: var(--hhr-color-muted);
}
.discovery-request-id {
  font-size: 12px;
  color: var(--hhr-color-muted);
  overflow-wrap: anywhere;
}
.discovery-feedback :deep(.discovery-action) {
  width: auto;
  min-height: 44px;
  margin-top: 8px;
  padding: 0 16px;
  font-size: 13px;
}
.discovery-cards {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.discovery-pagination {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 16px;
  font-size: 12px;
  color: var(--hhr-color-muted);
}
.discovery-pagination :deep(.hhr-button) {
  width: auto;
  min-height: 44px;
  margin: 0;
  padding: 0 14px;
  font-size: 13px;
}
.discovery-disclaimer {
  display: block;
  margin-top: 14px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--hhr-color-muted);
}
</style>
