<script setup lang="ts">
import { computed, getCurrentInstance, ref } from "vue";
import type { Router } from "vue-router";
import { ArrowLeft, Copy, ExternalLink } from "@lucide/vue";
import logo from "../resources/drawable-nodpi/brand.png";
import { getRouterHistoryTracker } from "./navigation-history";
import {
  copyValidatedSourceUrl,
  isAndroidNativeReader,
  openValidatedSource,
  type SourceCopyResult,
} from "./source-actions";
import { decodeSourceRouteParam, resolvePublicSourceUrl } from "./source-url";
import "./discovery.css";

const instance = getCurrentInstance();
const router = instance?.appContext.config.globalProperties.$router as
  | Router
  | undefined;
const tracker = getRouterHistoryTracker(router);
const androidReader = isAndroidNativeReader();

const rawUrl = computed(() => {
  const q = router?.currentRoute.value.query.url;
  return Array.isArray(q) ? q[0] : q;
});
const rawTitle = computed(() => {
  const q = router?.currentRoute.value.query.title;
  return Array.isArray(q) ? q[0] : q;
});

const decodedUrl = computed(() => decodeSourceRouteParam(rawUrl.value));
const validated = computed(() => resolvePublicSourceUrl(decodedUrl.value));
const title = computed(() => {
  const t = typeof rawTitle.value === "string" ? rawTitle.value.trim() : "";
  if (!t) return "官方原文";
  try {
    return /^https?%3a/i.test(t) || /%[0-9a-f]{2}/i.test(t)
      ? decodeURIComponent(t)
      : t;
  } catch {
    return t;
  }
});

const copyResult = ref<SourceCopyResult | null>(null);
const openFeedback = ref("");

async function copyUrl() {
  if (!validated.value) return;
  copyResult.value = await copyValidatedSourceUrl(validated.value.url);
}

async function openReader() {
  if (!validated.value) return;
  openFeedback.value = "";
  const res = await openValidatedSource(validated.value.url, title.value);
  if (res.status !== "opened" && res.message) {
    openFeedback.value = res.message;
  }
}

function goBack() {
  if (!router) return;
  if (tracker?.canGoBack()) {
    router.back();
  } else {
    void router.push({ name: "home" });
  }
}
</script>

<template>
  <div class="shell">
    <header class="hhr-compact-header">
      <button type="button" class="back-btn" @click="goBack">
        <ArrowLeft :size="18" aria-hidden="true" />
        <span>返回</span>
      </button>
      <img :src="logo" width="30" height="30" alt="" />
      <strong>官方原文</strong>
    </header>

    <main>
      <section class="hhr-panel source-card">
        <h1 class="source-title">{{ title }}</h1>

        <template v-if="validated">
          <p class="source-host">已校验公开地址：{{ validated.hostname }}</p>
          <div class="source-actions">
            <button
              v-if="androidReader"
              type="button"
              class="hhr-btn hhr-btn--primary"
              @click="openReader"
            >
              <ExternalLink :size="16" aria-hidden="true" />
              <span>在应用内打开原文</span>
            </button>
            <a
              v-else
              :href="validated.url"
              target="_blank"
              rel="noopener noreferrer"
              class="hhr-btn hhr-btn--primary"
            >
              <ExternalLink :size="16" aria-hidden="true" />
              <span>在新窗口打开原文</span>
            </a>
            <button
              type="button"
              class="hhr-btn hhr-btn--secondary"
              @click="copyUrl"
            >
              <Copy :size="16" aria-hidden="true" />
              <span>复制官方链接</span>
            </button>
          </div>
          <p v-if="openFeedback" class="source-feedback" role="status">
            {{ openFeedback }}
          </p>
          <div v-if="copyResult" class="source-feedback" role="status">
            <p>{{ copyResult.message }}</p>
            <p
              v-if="copyResult.status === 'manual' && copyResult.url"
              class="manual-url"
            >
              {{ copyResult.url }}
            </p>
          </div>
        </template>

        <div v-else class="hhr-notice-bar" role="alert">
          来源地址无效，无法打开或复制。仅支持公开 HTTPS 官方地址。
        </div>
      </section>
    </main>
  </div>
</template>

<style scoped>
.back-btn {
  min-height: 44px;
  padding: 0 8px 0 0;
  color: var(--hhr-color-brand);
}

.source-card {
  padding: 18px 16px;
}

.source-title {
  margin: 0 0 8px;
  font-size: 18px;
  font-weight: 700;
  color: var(--hhr-color-ink);
}

.source-host {
  font-size: 13px;
  color: var(--hhr-color-muted);
  margin-bottom: 14px;
}

.source-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.source-actions > a,
.source-actions > button {
  flex: 1 1 150px;
}

.source-feedback {
  margin-top: 10px;
  font-size: 13px;
  color: var(--hhr-color-brand);
}

.manual-url {
  margin-top: 4px;
  word-break: break-all;
  user-select: text;
}
</style>
