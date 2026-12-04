<script setup lang="ts">
/**
 * 按比赛届次聚合的卡片（#254）：顶部状态徽标按 open / 暖琥珀 / closed 区分，
 * 卡片主体进入详情概览，赛段胶囊定位到具体赛段，两者使用不同的无障碍名称。
 */
import { computed } from "vue";
import type { GroupedCompetitionEntry } from "@hehuoda/api-types";
import {
  collegeNames,
  formatTime,
  statuses,
  type Status,
} from "@hehuoda/client-domain/competition-discovery";

const props = defineProps<{ item: GroupedCompetitionEntry }>();
const emit = defineEmits<{
  open: [competitionId: string, stageId?: string];
}>();
const originLabels = {
  official: "官方通知",
  historical: "官方历史信息",
  demo: "虚构交互样例",
} as const;
const hosts = computed(() => [
  ...new Set(props.item.stages.flatMap((stage) => stage.hosts)),
]);
// open 品牌绿；upcoming / unknown / conflict 暖琥珀；closed 中性灰。
function variant(status: Status) {
  return status === "open"
    ? "is-open"
    : status === "closed"
      ? "is-closed"
      : "is-warning";
}
function chipMeta(stage: GroupedCompetitionEntry["stages"][number]) {
  const deadline = stage.conflict
    ? "时间待核对"
    : formatTime(stage.deadline).replace(/（.*?）/, "");
  return `${statuses[stage.status]} · ${deadline}`;
}
function keydown(
  event: { key: string; repeat?: boolean; preventDefault: () => void },
  action: () => void,
) {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  if (!event.repeat) action();
}
</script>

<template>
  <view
    class="hhr-card edition-card"
    :data-competition-id="item.competition.id"
    @click="emit('open', item.competition.id)"
  >
    <view class="edition-card__top">
      <view class="edition-card__badges">
        <text
          class="hhr-badge edition-card__status"
          :class="variant(item.primaryStatus)"
          :data-status="item.primaryStatus"
          >{{ statuses[item.primaryStatus] }}</text
        >
        <text class="hhr-badge hhr-badge--muted">{{
          item.competition.category
        }}</text>
      </view>
      <text class="edition-card__meta"
        >{{ item.competition.edition }} ·
        {{ originLabels[item.competition.origin] }}</text
      >
    </view>
    <view
      class="edition-card__title"
      role="button"
      tabindex="0"
      :aria-label="`查看${item.competition.name}详情`"
      @click.stop="emit('open', item.competition.id)"
      @keydown="keydown($event, () => emit('open', item.competition.id))"
      >{{ item.competition.name }} ›</view
    >
    <text class="edition-card__hosts"
      >承办：{{ collegeNames(hosts) }} · {{ item.stages.length }} 个赛段</text
    >
    <view class="edition-card__stages">
      <view
        v-for="stage in item.stages"
        :key="stage.id"
        class="stage-chip"
        :class="variant(stage.status)"
        role="button"
        tabindex="0"
        :data-stage-id="stage.id"
        :aria-label="`查看${item.competition.name}${stage.name}赛段，${statuses[stage.status]}`"
        @click.stop="emit('open', item.competition.id, stage.id)"
        @keydown="
          keydown($event, () => emit('open', item.competition.id, stage.id))
        "
      >
        <text class="stage-chip__name">{{ stage.name }}</text>
        <text class="stage-chip__meta">{{ chipMeta(stage) }}</text>
      </view>
    </view>
  </view>
</template>

<style scoped>
/* 固定 px 间距沿 ADR 0013；状态色只消费 --hhr-* 语义变量。 */
.edition-card {
  padding: 14px 16px;
  cursor: pointer;
}
.edition-card:focus-visible {
  outline: 2px solid var(--hhr-color-brand);
}
.edition-card__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.edition-card__badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.edition-card__status {
  padding: 2px 8px;
  font-weight: 700;
}
.edition-card__status.is-open {
  background: var(--hhr-color-brand);
  color: var(--hhr-color-surface);
}
.edition-card__status.is-warning {
  background: var(--hhr-color-accent-soft);
  color: var(--hhr-color-status-amber);
}
.edition-card__status.is-closed {
  background: var(--hhr-color-page);
  color: var(--hhr-color-muted);
}
.edition-card__meta {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--hhr-color-muted);
}
.edition-card__title {
  display: block;
  margin-top: 8px;
  font-family: var(--hhr-font-body);
  font-size: 17px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--hhr-color-ink);
}
.edition-card__title:focus-visible,
.stage-chip:focus-visible {
  outline: 2px solid var(--hhr-color-brand);
  outline-offset: 1px;
}
.edition-card__hosts {
  display: block;
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--hhr-color-muted);
}
.edition-card__stages {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}
.stage-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 4px 10px;
  border: 1px solid var(--hhr-color-line);
  border-radius: 8px;
  background: var(--hhr-color-page);
  color: var(--hhr-color-ink);
  font-size: 12px;
  cursor: pointer;
}
.stage-chip.is-open {
  border-color: var(--hhr-color-brand);
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
}
.stage-chip.is-warning {
  background: var(--hhr-color-accent-soft);
  color: var(--hhr-color-status-amber);
}
.stage-chip.is-closed {
  color: var(--hhr-color-muted);
}
.stage-chip__name {
  font-weight: 600;
}
.stage-chip__meta {
  font-size: 11px;
}
</style>
