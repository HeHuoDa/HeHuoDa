<script setup lang="ts">
import { useTemplateRef } from "vue";
import { CalendarDays, RefreshCw, Sprout, ArrowUp } from "@lucide/vue";
import {
  statuses,
  formatTime,
  formatEvaluatedAt,
} from "@hehuoda/client-domain/competition-discovery";
import { useCompetitions } from "./competitions";
import logo from "../resources/drawable-nodpi/brand.png";

const list = useCompetitions();
const top = useTemplateRef<HTMLElement>("top");
void list.load();

async function backToTop() {
  await window.scrollTo({ top: 0 });
  top.value?.focus({ preventScroll: true });
}
</script>

<template>
  <div class="shell">
    <header id="top" ref="top" tabindex="-1">
      <img :src="logo" width="36" height="36" alt="" />
      <strong>禾伙搭</strong>
      <span class="preview">预览版</span>
    </header>
    <main>
      <div class="heading">
        <h1>比赛发现</h1>
        <button
          v-if="!list.disconnected"
          type="button"
          :disabled="list.loading"
          @click="list.load"
        >
          <RefreshCw :size="16" aria-hidden="true" />
          {{ list.failed ? "重试" : "刷新" }}
        </button>
      </div>
      <section v-if="list.disconnected" class="message">
        <Sprout aria-hidden="true" :size="36" />
        <h2>尚未连接测试服务</h2>
        <p>当前预览版未配置比赛数据地址。</p>
      </section>
      <p v-else-if="list.loading" role="status">正在加载比赛…</p>
      <p v-else-if="list.failed" role="alert">
        比赛加载失败，请检查网络后重试。
      </p>
      <p v-else-if="list.page?.items.length === 0" role="status">
        暂无公开比赛
      </p>
      <template v-else-if="list.page">
        <p class="count">
          共 {{ list.page.totalCompetitions }} 个比赛届次 · 显示前
          {{ list.page.items.length }} 个
        </p>
        <ol aria-label="公开比赛">
          <li v-for="entry in list.page.items" :key="entry.competition.id">
            <article>
              <div class="meta">
                <span>{{ entry.competition.edition }}</span>
                <span
                  class="badge"
                  :class="{ open: entry.primaryStatus === 'open' }"
                  >{{ statuses[entry.primaryStatus] }}</span
                >
              </div>
              <h2>{{ entry.competition.name }}</h2>
              <p v-if="entry.competition.organizer">
                {{ entry.competition.organizer }}
              </p>
              <div v-for="stage in entry.stages" :key="stage.id" class="stage">
                <CalendarDays aria-hidden="true" :size="16" />
                <span
                  >{{ stage.name }} · 报名截止
                  {{ formatTime(stage.deadline) }}</span
                >
              </div>
            </article>
          </li>
        </ol>
      </template>
    </main>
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
