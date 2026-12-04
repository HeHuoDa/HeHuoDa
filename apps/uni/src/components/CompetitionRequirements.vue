<script setup lang="ts">
import { computed, ref } from "vue";
import type { CompetitionDetail } from "@hehuoda/api-types";
import { scopeLabel } from "@hehuoda/client-domain/competition-discovery";
import AppIcon from "./AppIcon.vue";
import FormButton from "./FormButton.vue";
import {
  parseTrackRequirements,
  sameParticipationScope,
} from "./competition-detail-model";

const props = defineProps<{ competition: CompetitionDetail }>();
const trackId = ref("");
const track = computed(
  () =>
    props.competition.tracks.find(({ id }) => id === trackId.value) ??
    props.competition.tracks[0],
);
const requirements = computed(
  () => track.value && parseTrackRequirements(track.value),
);
const firstStage = computed(() => props.competition.stages[0]);
const hasDifferentScope = computed(
  () =>
    firstStage.value &&
    props.competition.stages.some(
      (stage) => !sameParticipationScope(stage.scope, firstStage.value!.scope),
    ),
);
</script>

<template>
  <view class="requirements">
    <view class="requirements-head">
      <view class="requirements-heading-group">
        <AppIcon name="user" :size="15" />
        <text class="requirements-heading" role="heading" aria-level="2"
          >参赛要求</text
        >
      </view>
      <text
        v-if="track && competition.tracks.length === 1"
        class="requirements-subtitle"
        >{{ track.name }}</text
      >
    </view>
    <view
      v-if="competition.tracks.length > 1"
      class="requirements-tracks"
      role="group"
      aria-label="选择赛道"
    >
      <FormButton
        v-for="item in competition.tracks"
        :key="item.id"
        class="requirements-track"
        :class="{ 'is-active': item.id === track?.id }"
        variant="reveal"
        :aria-pressed="item.id === track?.id"
        @click="trackId = item.id"
        >{{ item.name }}</FormButton
      >
    </view>
    <template v-if="requirements">
      <view v-if="requirements.metrics.length" class="requirements-metrics">
        <view
          v-for="metric in requirements.metrics"
          :key="metric.label"
          class="requirements-metric"
        >
          <AppIcon
            v-if="
              metric.label === '每支队伍' ||
              metric.label === '个人参赛' ||
              metric.label === '参赛规模'
            "
            name="user"
            :size="15"
            color="var(--hhr-color-brand)"
          />
          <view
            v-else-if="metric.label === '队长'"
            class="requirements-icon-crown"
            aria-hidden="true"
          />
          <view v-else class="requirements-icon-layers" aria-hidden="true" />
          <view class="requirements-metric-body">
            <text class="requirements-value">{{ metric.value }}</text>
            <text class="requirements-label">{{ metric.label }}</text>
          </view>
        </view>
      </view>
      <view
        v-if="requirements.bullets.length"
        class="requirements-rules"
        role="list"
      >
        <view
          v-for="line in requirements.bullets"
          :key="line"
          class="requirements-rule"
          role="listitem"
        >
          <view class="requirements-bullet" aria-hidden="true" />
          <text class="requirements-rule-text">{{ line }}</text>
        </view>
      </view>
    </template>
    <text
      v-if="
        !requirements ||
        (!requirements.bullets.length && !requirements.metrics.length)
      "
      class="requirements-empty"
      >赛道与人数要求待公布，请核对官方通知。</text
    >
    <view v-if="firstStage" class="requirements-scope">
      <text v-if="hasDifferentScope" class="requirements-subtitle"
        >{{ firstStage.name }}的参赛资格</text
      >
      <view class="requirements-scope-item">
        <view class="requirements-icon-target" aria-hidden="true" />
        <text class="requirements-scope-k">参赛范围：</text>
        <text class="requirements-scope-v">{{
          scopeLabel(firstStage.scope)
        }}</text>
      </view>
      <view v-if="firstStage.scope.note" class="requirements-scope-item">
        <view class="requirements-icon-cap" aria-hidden="true" />
        <text class="requirements-scope-k">参赛对象：</text>
        <text class="requirements-scope-v">{{ firstStage.scope.note }}</text>
      </view>
    </view>
  </view>
</template>

<style scoped>
.requirements-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.requirements-heading-group {
  display: flex;
  align-items: center;
  gap: 7px;
}
.requirements-heading {
  font-size: 17px;
  font-weight: 700;
  color: var(--hhr-color-ink);
}
.requirements-subtitle {
  font-size: 12px;
  color: var(--hhr-color-muted);
}
.requirements-tracks {
  margin-top: 10px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.requirements-track {
  min-height: 44px;
  padding: 0 11px;
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  border: 1px solid var(--hhr-color-line);
  background: var(--hhr-color-page);
  color: var(--hhr-color-muted);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.requirements-track.is-active {
  border-color: var(--hhr-color-brand);
  background: var(--hhr-color-brand-soft);
  color: var(--hhr-color-brand);
}
.requirements-metrics {
  margin-top: 12px;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(92px, 1fr));
  gap: 8px;
}
.requirements-metric {
  padding: 10px 8px;
  border-radius: 12px;
  background: var(--hhr-color-brand-soft);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.requirements-metric-body {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.requirements-value {
  font-size: 16px;
  font-weight: 700;
  line-height: 1.2;
  color: var(--hhr-color-ink);
  overflow-wrap: anywhere;
}
.requirements-label {
  margin-top: 2px;
  font-size: 11px;
  color: var(--hhr-color-muted);
  overflow-wrap: anywhere;
}
.requirements-rules {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.requirements-rule {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.requirements-bullet {
  margin-top: 7px;
  width: 5px;
  height: 5px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--hhr-color-brand);
}
.requirements-rule-text {
  font-size: 13.5px;
  line-height: 1.55;
  color: var(--hhr-color-ink);
}
.requirements-empty {
  display: block;
  margin-top: 10px;
  font-size: 13px;
  color: var(--hhr-color-muted);
}
.requirements-scope {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--hhr-color-line);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.requirements-scope-item {
  display: inline-flex;
  align-items: flex-start;
  gap: 5px;
  min-width: 0;
  font-size: 12px;
  line-height: 1.5;
}
.requirements-scope-k {
  flex-shrink: 0;
  color: var(--hhr-color-muted);
}
.requirements-scope-v {
  color: var(--hhr-color-ink);
  font-weight: 500;
}

.requirements-track {
  width: auto;
  max-width: 100%;
  margin: 0;
  justify-content: center;
}
.requirements-scope-v,
.requirements-rule-text {
  min-width: 0;
  overflow-wrap: anywhere;
}
.requirements-scope-item > :first-child {
  margin-top: 2px;
}
.requirements-icon-layers {
  position: relative;
  width: 14px;
  height: 14px;
  flex: 0 0 auto;
}
.requirements-icon-layers::before,
.requirements-icon-layers::after {
  position: absolute;
  left: 2px;
  width: 9px;
  height: 9px;
  border: 1.4px solid var(--hhr-color-brand);
  border-radius: 2px;
  transform: rotate(45deg) skew(-10deg, -10deg);
  content: "";
}
.requirements-icon-layers::after {
  top: 5px;
}
.requirements-icon-crown {
  width: 15px;
  height: 12px;
  flex-shrink: 0;
  background: var(--hhr-color-brand);
  clip-path: polygon(
    0% 25%,
    25% 60%,
    50% 10%,
    75% 60%,
    100% 25%,
    90% 90%,
    10% 90%
  );
}
.requirements-icon-target {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  border-radius: 50%;
  border: 1.4px solid var(--hhr-color-brand);
  box-shadow:
    inset 0 0 0 2.5px var(--hhr-color-surface),
    inset 0 0 0 5px var(--hhr-color-brand);
}
.requirements-icon-cap {
  width: 13px;
  height: 9px;
  flex-shrink: 0;
  border: 1.4px solid var(--hhr-color-brand);
  border-radius: 2px;
  transform: skewX(-16deg);
}
</style>
