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
import {
  noticeLabels,
  sameParticipationScope,
  toggleStageExpansion,
} from "./competition-detail-model";

const props = defineProps<{
  competition: CompetitionDetail;
  initialExpandedIds: string[];
  targetStageId: string | null;
  hint: string;
}>();
const expandedIds = ref(props.initialExpandedIds);

function compactDate(stage: CompetitionStage) {
  if (stage.conflict) return "时间待核对";
  const start = stage.startsAt.value
    ? formatTime(stage.startsAt).split(/[ （]/)[0]
    : "";
  const end = stage.deadline.value
    ? formatTime(stage.deadline).split(/[ （]/)[0]
    : "";
  if (start && end && start !== end) {
    return `${start}–${start.slice(0, 5) === end.slice(0, 5) ? end.slice(5) : end}`;
  }
  const date = [stage.deadline, stage.eventAt, stage.startsAt].find(
    (time) => time.value,
  );
  return date ? formatTime(date).split("（")[0] : "时间待公布";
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
    ...(stage.startsAt.value || stage.conflict
      ? [["报名开始", registrationTime(stage.startsAt)]]
      : []),
    ["报名截止", registrationTime(stage.deadline)],
    ...(stage.materialsAt.value || stage.conflict
      ? [
          [
            "材料提交",
            materialDeadlineLabel(
              stage.materialsAt,
              props.competition.evaluatedAt,
            ),
          ],
        ]
      : []),
    ...(stage.eventAt.value ? [["比赛时间", formatTime(stage.eventAt)]] : []),
  ];
}

function hasDifferentScope(stage: CompetitionStage) {
  const firstStage = props.competition.stages[0];
  return firstStage && !sameParticipationScope(stage.scope, firstStage.scope);
}
</script>

<template>
  <view
    class="timeline"
    role="group"
    aria-labelledby="competition-timeline-heading"
  >
    <view class="timeline-head">
      <view class="timeline-heading-group">
        <view class="timeline-icon-calendar" aria-hidden="true" />
        <text
          id="competition-timeline-heading"
          class="timeline-heading"
          role="heading"
          aria-level="2"
          >赛段安排</text
        >
      </view>
      <text v-if="competition.stages.length" class="timeline-subtitle"
        >共 {{ competition.stages.length }} 个阶段</text
      >
    </view>
    <text
      v-if="hint"
      class="detail-location-feedback timeline-hint"
      role="status"
      >{{ hint }}</text
    >
    <text v-if="!competition.stages.length" class="timeline-empty"
      >赛段安排待公布，请核对官方通知。</text
    >
    <view v-else class="timeline-list">
      <view
        v-for="(stage, index) in competition.stages"
        :key="stage.id"
        class="timeline-stage"
        :data-status="stage.status"
        :class="{
          'is-open': expandedIds.includes(stage.id),
          'is-target': stage.id === targetStageId,
          'is-last': index === competition.stages.length - 1,
        }"
      >
        <view class="timeline-rail" aria-hidden="true">
          <text class="timeline-node">{{
            String(index + 1).padStart(2, "0")
          }}</text>
          <view
            v-if="index < competition.stages.length - 1"
            class="timeline-line"
          />
        </view>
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
                <text
                  class="timeline-badge"
                  :class="{
                    'is-open': stage.status === 'open',
                    'is-warning':
                      stage.status !== 'open' && stage.status !== 'closed',
                  }"
                  >{{ statuses[stage.status] }}</text
                >
              </view>
              <view class="timeline-meta">
                <text
                  v-if="!expandedIds.includes(stage.id)"
                  class="timeline-date"
                  >{{ compactDate(stage) }}</text
                >
                <view
                  class="timeline-arrow"
                  :class="{ 'is-rotated': expandedIds.includes(stage.id) }"
                  aria-hidden="true"
                />
              </view>
            </FormButton>
          </view>
          <view
            :id="`competition-stage-${index}`"
            class="timeline-panel"
            :class="{ 'is-open': expandedIds.includes(stage.id) }"
            :aria-hidden="!expandedIds.includes(stage.id)"
            :inert="expandedIds.includes(stage.id) ? undefined : ''"
          >
            <view class="timeline-clip">
              <view class="timeline-details">
                <view class="timeline-facts">
                  <template
                    v-for="[label, time] in timeRows(stage)"
                    :key="label"
                  >
                    <text class="timeline-label">{{ label }}</text>
                    <text
                      :class="{
                        'timeline-value--strong': label === '报名截止',
                      }"
                      >{{ time }}</text
                    >
                  </template>
                  <text class="timeline-label">报名方式</text
                  ><text>{{ stage.registration || "待公布" }}</text>
                  <template v-if="stage.timeNote"
                    ><text class="timeline-label">赛段说明</text
                    ><text>{{ stage.timeNote }}</text></template
                  >
                  <template v-if="hostText(stage)"
                    ><text class="timeline-label">组织承办</text
                    ><text>{{ hostText(stage) }}</text></template
                  >
                  <template v-if="hasDifferentScope(stage)">
                    <text class="timeline-label">参赛范围</text
                    ><text>{{ scopeLabel(stage.scope) }}</text>
                    <template v-if="stage.scope.note"
                      ><text class="timeline-label">参赛对象</text
                      ><text>{{ stage.scope.note }}</text></template
                    >
                  </template>
                  <template
                    v-if="
                      competition.notices.some(({ id }) =>
                        stage.sourceIds.includes(id),
                      )
                    "
                  >
                    <text class="timeline-label">相关说明</text>
                    <view class="timeline-links">
                      <CompetitionSourceAction
                        v-for="notice in competition.notices.filter(({ id }) =>
                          stage.sourceIds.includes(id),
                        )"
                        :key="notice.id"
                        :notice="notice"
                        compact
                        detail-action="link"
                        :link-label="`查看${noticeLabels[notice.kind]}（原文） ↗`"
                      />
                    </view>
                  </template>
                </view>
              </view>
            </view>
          </view>
        </view>
      </view>
    </view>
  </view>
</template>

<style scoped>
.timeline-head,
.timeline-heading-group {
  display: flex;
  align-items: center;
  gap: 7px;
}
.timeline-head {
  justify-content: space-between;
}
.timeline-heading {
  font-size: 17px;
  font-weight: 700;
}
.timeline-subtitle {
  font-size: 12px;
  color: var(--hhr-color-muted);
}
.timeline-empty {
  display: block;
  margin-top: 8px;
  color: var(--hhr-color-muted);
}
.timeline-icon-calendar {
  width: 14px;
  height: 13px;
  flex-shrink: 0;
  border: 1.5px solid var(--hhr-color-ink);
  border-top-width: 4px;
  border-radius: 3px;
}

.timeline-hint {
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--hhr-color-accent-soft);
  color: var(--hhr-color-status-amber);
  font-size: 12px;
}
.timeline-list {
  margin-top: 14px;
  display: flex;
  flex-direction: column;
}
.timeline-stage {
  display: flex;
  align-items: stretch;
  gap: 10px;
}
.timeline-stage:not(.is-last) {
  padding-bottom: 10px;
}
.timeline-rail {
  width: 26px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
}
.timeline-node {
  margin-top: 8px;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border-radius: 50%;
  border: 1.5px solid var(--hhr-color-line);
  background: var(--hhr-color-surface);
  color: var(--hhr-color-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.timeline-stage[data-status="open"] .timeline-node,
.timeline-stage.is-target .timeline-node {
  border-color: var(--hhr-color-brand);
  background: var(--hhr-color-brand);
  color: var(--hhr-color-surface);
}
.timeline-stage.is-open:not([data-status="open"], .is-target) .timeline-node {
  border-color: var(--hhr-color-brand);
  color: var(--hhr-color-brand);
}
.timeline-line {
  flex: 1;
  width: 2px;
  margin-top: 4px;
  margin-bottom: -14px;
  background: var(--hhr-color-line);
}
.timeline-stage[data-status="open"] .timeline-line {
  background: color-mix(
    in oklab,
    var(--hhr-color-brand) 38%,
    var(--hhr-color-line)
  );
}
.timeline-item {
  flex: 1;
  min-width: 0;
  border-radius: 12px;
  border: 1px solid var(--hhr-color-line);
  background: var(--hhr-color-page);
  overflow: hidden;
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease;
}
.timeline-stage.is-open .timeline-item {
  border-color: color-mix(
    in oklab,
    var(--hhr-color-brand) 28%,
    var(--hhr-color-line)
  );
  background: var(--hhr-color-brand-soft);
}
.timeline-stage.is-target .timeline-item {
  border-color: var(--hhr-color-brand);
}
.timeline-trigger {
  width: 100%;
  margin: 0;
  text-align: left;
  font-weight: 400;
  min-height: 44px;
  padding: 10px 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
}
.timeline-trigger:focus-visible {
  outline: 2px solid var(--hhr-color-brand);
  outline-offset: -2px;
}
.timeline-summary {
  flex: 1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 6px;
  min-width: 0;
}
.timeline-name {
  font-size: 14.5px;
  font-weight: 700;
  color: var(--hhr-color-ink);
}
.timeline-badge {
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 600;
  background: var(--hhr-color-surface);
  color: var(--hhr-color-muted);
}
.timeline-badge.is-open {
  background: var(--hhr-color-brand);
  color: var(--hhr-color-surface);
}
.timeline-badge.is-warning {
  background: var(--hhr-color-accent-soft);
  color: var(--hhr-color-status-amber);
}
.timeline-meta {
  flex-shrink: 1;
  min-width: 0;
  max-width: 55%;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.timeline-date {
  font-size: 11.5px;
  color: var(--hhr-color-muted);
  text-align: right;
  overflow-wrap: anywhere;
}
.timeline-arrow {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-right: 1.6px solid var(--hhr-color-muted);
  border-bottom: 1.6px solid var(--hhr-color-muted);
  transform: rotate(45deg);
  transition: transform 0.22s ease;
}
.timeline-arrow.is-rotated {
  transform: rotate(-135deg);
}

/* CSS Grid 内在高度手风琴动画 */
.timeline-panel {
  display: grid;
  grid-template-rows: 0fr;
  visibility: hidden;
  transition:
    grid-template-rows 0.24s ease,
    visibility 0.24s;
  transition-behavior: allow-discrete;
}
.timeline-panel.is-open {
  grid-template-rows: 1fr;
  visibility: visible;
}
.timeline-clip {
  min-height: 0;
  overflow: hidden;
}
@media (prefers-reduced-motion: reduce) {
  .timeline-arrow,
  .timeline-panel,
  .timeline-item {
    transition: none !important;
  }
}
.timeline-details {
  padding: 10px 12px 12px;
  border-top: 1px solid var(--hhr-color-line);
  border-top: 1px solid
    color-mix(in oklab, var(--hhr-color-brand) 14%, var(--hhr-color-line));
  background: var(--hhr-color-page);
  background: color-mix(
    in oklab,
    var(--hhr-color-surface) 70%,
    var(--hhr-color-brand-soft)
  );
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.timeline-facts {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  gap: 8px;
  font-size: 13px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.timeline-label {
  color: var(--hhr-color-muted);
}
.timeline-value {
  color: var(--hhr-color-ink);
}
.timeline-value--strong {
  font-weight: 600;
}
.timeline-links {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.timeline-link {
  color: var(--hhr-color-brand);
  font-weight: 600;
  text-decoration: underline;
  cursor: pointer;
}

.timeline-hint {
  display: block;
}
.timeline-facts > * {
  min-width: 0;
}
.timeline-facts {
  white-space: pre-line;
}
.timeline-links :deep(.source-button) {
  padding: 0;
  margin: 0;
  text-align: left;
}
.timeline-links :deep(.source-link) {
  padding: 0;
  word-break: normal;
}
.timeline-links :deep(.source-action:only-child .source-link),
.timeline-links :deep(.source-action:only-child .source-button) {
  position: relative;
  min-height: 24px;
}
.timeline-links :deep(.source-action:only-child .source-link)::before,
.timeline-links :deep(.source-action:only-child .source-button)::before {
  position: absolute;
  inset: -10px 0;
  content: "";
}
.timeline-label {
  padding-top: 1px;
}
</style>
