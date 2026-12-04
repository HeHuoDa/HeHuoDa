<script setup lang="ts">
import { ref } from "vue";
import type { CompetitionDetail, CompetitionStage } from "@hehuoda/api-types";
import {
  collegeNames,
  formatTime,
  materialDeadlineLabel,
  scopeLabel,
  statuses,
} from "@hehuoda/client-domain/competition-discovery";
import FormButton from "./FormButton.vue";
import CompetitionSourceAction from "./CompetitionSourceAction.vue";
import { toggleStageExpansion } from "./competition-detail-model";

const props = defineProps<{
  competition: CompetitionDetail;
  initialExpandedIds: string[];
}>();
const expandedIds = ref(props.initialExpandedIds);

function compactDate(stage: CompetitionStage) {
  if (stage.conflict) return "时间待核对";
  const dates = [stage.startsAt, stage.deadline]
    .filter((time) => time.value)
    .map((time) => formatTime(time).split(/[ （]/)[0]);
  if (dates.length) return [...new Set(dates)].join(" – ");
  return stage.eventAt.value
    ? `比赛 ${formatTime(stage.eventAt)}`
    : "时间待公布";
}

function hostText(stage: CompetitionStage) {
  const organizer = stage.organizer.trim();
  const knownOrganizers = [organizer, props.competition.organizer.trim()];
  const hosts = [...new Set(stage.hosts)]
    .map((host) => collegeNames([host]))
    .filter((name) => !knownOrganizers.includes(name));
  return [
    organizer && organizer !== knownOrganizers[1] ? organizer : "",
    ...new Set(hosts),
  ]
    .filter(Boolean)
    .join("、");
}

function timeRows(stage: CompetitionStage) {
  const registrationTime = (time: CompetitionStage["startsAt"]) =>
    stage.conflict ? "时间待核对" : formatTime(time);
  return [
    ["报名开始", registrationTime(stage.startsAt)],
    ["报名截止", registrationTime(stage.deadline)],
    [
      "材料提交",
      materialDeadlineLabel(stage.materialsAt, props.competition.evaluatedAt),
    ],
    ["比赛时间", formatTime(stage.eventAt)],
  ];
}
</script>

<template>
  <view
    class="timeline"
    role="group"
    aria-labelledby="competition-timeline-heading"
  >
    <text
      id="competition-timeline-heading"
      class="timeline-heading"
      role="heading"
      aria-level="2"
      >赛段安排</text
    >
    <text v-if="!competition.stages.length" class="timeline-empty"
      >赛段安排待公布，请核对官方通知。</text
    >
    <view
      v-for="(stage, index) in competition.stages"
      :key="stage.id"
      class="timeline-stage"
      :data-status="stage.status"
    >
      <text class="timeline-node" aria-hidden="true">{{
        String(index + 1).padStart(2, "0")
      }}</text>
      <view class="timeline-item">
        <view role="heading" aria-level="3">
          <FormButton
            variant="reveal"
            class="timeline-trigger"
            :aria-expanded="expandedIds.includes(stage.id)"
            :aria-controls="`competition-stage-${index}`"
            @click="expandedIds = toggleStageExpansion(expandedIds, stage.id)"
          >
            <view class="timeline-summary">
              <text class="timeline-name">{{ stage.name }}</text>
              <text class="timeline-badge">{{ statuses[stage.status] }}</text>
              <text class="timeline-date">{{ compactDate(stage) }}</text>
            </view>
            <view class="timeline-arrow" aria-hidden="true" />
          </FormButton>
        </view>
        <view
          :id="`competition-stage-${index}`"
          class="timeline-panel"
          :class="{ 'timeline-panel--open': expandedIds.includes(stage.id) }"
          :aria-hidden="!expandedIds.includes(stage.id)"
        >
          <view class="timeline-clip">
            <view class="timeline-details">
              <view class="timeline-facts">
                <template v-for="[label, time] in timeRows(stage)" :key="label">
                  <text class="timeline-label">{{ label }}</text
                  ><text>{{ time }}</text>
                </template>
                <text class="timeline-label">报名方式</text
                ><text>{{ stage.registration || "待公布" }}</text>
                <template v-if="stage.timeNote"
                  ><text class="timeline-label">赛段说明</text
                  ><text>{{ stage.timeNote }}</text></template
                >
                <template v-if="hostText(stage)"
                  ><text class="timeline-label">组织 / 承办</text
                  ><text>{{ hostText(stage) }}</text></template
                >
                <text class="timeline-label">参赛范围</text
                ><text>{{ scopeLabel(stage.scope) }}</text>
                <template v-if="stage.scope.note"
                  ><text class="timeline-label">参赛对象</text
                  ><text>{{ stage.scope.note }}</text></template
                >
              </view>
              <CompetitionSourceAction
                v-for="notice in competition.notices.filter(({ id }) =>
                  stage.sourceIds.includes(id),
                )"
                :key="notice.id"
                :notice="notice"
                compact
                detail-action="link"
                :link-label="`${notice.publisher}原文 ↗`"
              />
            </view>
          </view>
        </view>
      </view>
    </view>
  </view>
</template>

<style scoped>
.timeline-heading {
  display: block;
  font-size: 17px;
  font-weight: 700;
  line-height: 1.4;
}
.timeline-empty {
  display: block;
  margin-top: 8px;
  color: var(--hhr-color-muted);
}
.timeline-stage {
  position: relative;
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr);
  gap: 10px;
  padding-top: 10px;
  --timeline-badge-bg: var(--hhr-color-accent-soft);
  --timeline-badge-ink: var(--hhr-color-status-amber);
}
.timeline-stage:not(:last-child)::before {
  content: "";
  position: absolute;
  left: 13px;
  top: 25px;
  bottom: -25px;
  border-left: 2px solid var(--hhr-color-line);
}
.timeline-stage[data-status="open"] {
  --timeline-badge-bg: var(--hhr-color-brand-soft);
  --timeline-badge-ink: var(--hhr-color-brand);
}
.timeline-stage[data-status="closed"] {
  --timeline-badge-bg: var(--hhr-color-page);
  --timeline-badge-ink: var(--hhr-color-muted);
}
.timeline-node,
.timeline-badge {
  border-radius: 999px;
  background: var(--timeline-badge-bg);
  color: var(--timeline-badge-ink);
  font-size: 12px;
  font-weight: 700;
}
.timeline-node {
  position: relative;
  align-self: start;
  line-height: 28px;
  text-align: center;
  margin-top: 4px;
}
.timeline-stage[data-status="open"] .timeline-node {
  color: var(--hhr-color-surface);
  background: var(--hhr-color-brand);
}
.timeline-item {
  min-width: 0;
  border-bottom: 1px solid var(--hhr-color-line);
  padding-bottom: 7px;
}
.timeline-stage:last-child .timeline-item {
  border: 0;
  padding-bottom: 0;
}
.timeline-trigger {
  width: 100%;
  justify-content: space-between;
  margin: 0;
  padding: 0 4px 0 0;
  gap: 8px;
  text-align: left;
  color: var(--hhr-color-ink);
}
.timeline-summary {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  min-width: 0;
}
.timeline-name {
  min-width: 0;
  font-size: 14px;
  font-weight: 700;
  overflow-wrap: anywhere;
}
.timeline-badge {
  padding: 2px 6px;
}
.timeline-date {
  flex-basis: 100%;
  font-size: 12px;
  color: var(--hhr-color-muted);
  overflow-wrap: anywhere;
}
.timeline-arrow {
  width: 8px;
  height: 8px;
  flex: 0 0 auto;
  border: solid var(--hhr-color-brand);
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
}
.timeline-trigger[aria-expanded="true"] .timeline-arrow {
  transform: rotate(225deg);
}
.timeline-panel {
  display: grid;
  grid-template-rows: 0fr;
}
.timeline-panel--open {
  grid-template-rows: 1fr;
}
.timeline-clip {
  min-height: 0;
  overflow: hidden;
  visibility: hidden;
}
.timeline-panel--open .timeline-clip {
  visibility: visible;
}
.timeline-details {
  margin-top: 8px;
  padding: 10px;
  border: 1px solid var(--hhr-color-line);
  border-radius: 10px;
  background: var(--hhr-color-brand-soft);
  overflow-wrap: anywhere;
}
.timeline-facts {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 5px 8px;
  white-space: pre-line;
}
.timeline-label {
  color: var(--hhr-color-muted);
}
@media (prefers-reduced-motion: no-preference) {
  .timeline-panel {
    transition: grid-template-rows 220ms ease;
  }
  .timeline-arrow {
    transition: transform 220ms ease;
  }
}
</style>
