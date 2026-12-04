<script setup lang="ts">
import { computed, ref } from "vue";
import type { CompetitionDetail } from "@hehuoda/api-types";
import { scopeLabel } from "@hehuoda/client-domain/competition-discovery";
import FormButton from "./FormButton.vue";
import { parseTrackRequirements } from "./competition-detail-model";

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
</script>

<template>
  <view class="requirements">
    <text class="requirements-heading" role="heading" aria-level="2"
      >参赛要求</text
    >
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
        :variant="item.id === track?.id ? 'soft' : 'secondary'"
        :aria-pressed="item.id === track?.id"
        @click="trackId = item.id"
        >{{ item.name }}</FormButton
      >
    </view>
    <text v-else-if="track" class="requirements-track-name">{{
      track.name
    }}</text>
    <template v-if="requirements">
      <view v-if="requirements.metrics.length" class="requirements-metrics">
        <view
          v-for="metric in requirements.metrics"
          :key="metric.label"
          class="requirements-metric"
        >
          <text class="requirements-value">{{ metric.value }}</text>
          <text class="requirements-label">{{ metric.label }}</text>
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
          <text aria-hidden="true">•</text><text>{{ line }}</text>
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
      <text v-if="competition.stages.length > 1" class="requirements-label"
        >{{ firstStage.name }}的参赛资格</text
      >
      <text>参赛范围：{{ scopeLabel(firstStage.scope) }}</text>
      <text v-if="firstStage.scope.note"
        >参赛对象：{{ firstStage.scope.note }}</text
      >
    </view>
  </view>
</template>

<style scoped>
.requirements-heading {
  display: block;
  font-size: 17px;
  font-weight: 700;
  line-height: 1.4;
}
.requirements-tracks,
.requirements-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.requirements-track {
  width: auto;
  max-width: 100%;
  padding: 6px 12px;
  border-radius: 999px;
  font-size: 14px;
}
.requirements-track-name,
.requirements-empty {
  display: block;
  margin-top: 8px;
  overflow-wrap: anywhere;
}
.requirements-track-name,
.requirements-value {
  color: var(--hhr-color-brand);
  font-weight: 700;
}
.requirements-metric {
  flex: 1 1 96px;
  min-width: 0;
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--hhr-color-brand-soft);
  overflow-wrap: anywhere;
}
.requirements-value,
.requirements-label {
  display: block;
}
.requirements-value {
  font-size: 16px;
}
.requirements-label {
  font-size: 12px;
}
.requirements-rules,
.requirements-scope {
  display: grid;
  gap: 5px;
  margin-top: 10px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.requirements-rule {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 8px;
}
.requirements-rule > :first-child {
  color: var(--hhr-color-brand);
}
.requirements-scope {
  padding-top: 10px;
  border-top: 1px solid var(--hhr-color-line);
}
.requirements-empty,
.requirements-scope {
  color: var(--hhr-color-muted);
}
</style>
