<script setup lang="ts">
import { pageRouteQuery } from "../../navigation/h5-address";
import { computed, ref } from "vue";
import {
  onBackPress,
  onLoad,
  onNavigationBarButtonTap,
} from "@dcloudio/uni-app";
import CompetitionSourceAction from "../../components/CompetitionSourceAction.vue";
import FormButton from "../../components/FormButton.vue";
import { useAndroidBack } from "../../navigation/use-android-back";
import { useSafeAreaStyle } from "../../styles/safe-area";
import { backOrHome, goBack } from "../../navigation/navigate";
import {
  createSourcePage,
  initialSourcePageState,
  type SourcePagePorts,
} from "../../source/webview-page";
// #ifdef APP-PLUS
import { createAndroidWebViewPorts } from "../../source/webview-android";
// #endif

/**
 * 官方来源直达页。
 *
 * - H5（`#ifdef H5`）：保持既有面板，用安全外链 `<a>` 新窗口打开，不挂 `<web-view>`；
 * - Android（`#ifdef APP-PLUS`）：地址经 `resolvePublicSourceUrl` 复核后挂载全屏
 *   `<web-view>`，原生导航栏右上角提供「在系统浏览器中打开 / 复制官方链接」，
 *   子跳转只放行 `https://`，加载失败或地址非法时卸载并回退到复制面板。
 *
 * 地址永远按公开 HTTPS 规则重新判定，路由参数不能当作允许标记。
 */
const state = ref(initialSourcePageState());
const safeAreaStyle = useSafeAreaStyle();

const platform = { app: false };
// #ifdef APP-PLUS
platform.app = true;
// #endif

/** 原生能力端口；H5 分支不加载任何 `plus.*`。 */
function createPorts(): SourcePagePorts {
  const ports: SourcePagePorts = {
    allowWebView: false,
    writeClipboard: (url) =>
      new Promise<void>((resolve, reject) => {
        uni.setClipboardData({
          data: url,
          success: () => resolve(),
          fail: reject,
        });
      }),
    openInBrowser: () => Promise.resolve(false),
  };
  // #ifdef APP-PLUS
  const native = createAndroidWebViewPorts();
  ports.allowWebView = true;
  ports.openInBrowser = (url) => native.openUrl(url);
  // #endif
  return ports;
}
const ports = createPorts();
const page = createSourcePage(state.value, ports);

const notice = computed(() => ({
  id: "source",
  title: state.value.title,
  publisher: "官方通知",
  url: state.value.url,
}));
const webViewActive = computed(() => state.value.mode === "webview");

onLoad((platformQuery) => {
  const query = pageRouteQuery(platformQuery ?? {});
  // 不做额外 decode，不接收重复参数数组，更不相信调用方的允许标识。
  page.load({ url: query?.url, title: query?.title });
});

/**
 * 硬件返回键：内置 `<web-view>` 激活时优先网页后退，
 * 没有历史或未激活时交给统四级优先级（原生栈回退 → 主 Tab）。
 */
useAndroidBack(onBackPress, {
  // #ifdef APP-PLUS
  before: () => {
    if (!webViewActive.value) return false;
    const native = createAndroidWebViewPorts();
    if (native.canGoBack()) {
      native.goBack();
      return true;
    }
    // 无网页历史：关闭当前页返回上页（栈深 1 时统一回落首页）。
    page.exitWebView();
    backOrHome();
    return true;
  },
  // #endif
});

/** 原生导航栏右上角菜单：系统浏览器打开 / 复制官方链接。 */
onNavigationBarButtonTap(() => {
  uni.showActionSheet({
    itemList: ["在系统浏览器中打开", "复制官方链接"],
    success: (result) => {
      if (result.tapIndex === 0) void page.openInBrowser();
      else void page.copy();
    },
  });
});

function closeWebView() {
  // 顶栏返回按钮直接关闭当前页，不做网页后退。
  page.exitWebView();
  goBack(1);
}

function handleError() {
  page.fail();
}
</script>

<template>
  <view class="hhr-page source-page" :style="safeAreaStyle">
    <!-- #ifdef APP-PLUS -->
    <web-view
      v-if="webViewActive"
      :src="state.url"
      class="source-webview"
      @error="handleError"
    />
    <!-- #endif -->
    <view v-if="!webViewActive" class="hhr-page__inner hhr-panel p-6">
      <view class="source-header">
        <text class="source-title">{{ state.title }}</text>
        <!-- #ifdef APP-PLUS -->
        <FormButton
          variant="secondary"
          class="source-close"
          @click="closeWebView"
          >关闭本页</FormButton
        >
        <!-- #endif -->
      </view>
      <text v-if="state.notice" class="source-notice" role="status">{{
        state.notice
      }}</text>
      <text v-else class="source-explanation"
        >此地址不在应用内嵌入打开，请使用下方原文入口或复制链接到浏览器核对。</text
      >
      <!-- #ifdef APP-PLUS -->
      <view class="source-actions">
        <FormButton
          v-if="state.url"
          :loading="state.opening"
          @click="page.openInBrowser()"
          >在系统浏览器中打开</FormButton
        >
        <FormButton
          v-if="state.url"
          variant="secondary"
          :loading="state.copying"
          @click="page.copy()"
          >复制官方链接</FormButton
        >
      </view>
      <text v-if="state.copied" class="source-copied" role="status">{{
        state.copied.message
      }}</text>
      <!-- 手动复制兜底：复制失败或未授权时仍可长按选中地址。 -->
      <text v-if="state.url" selectable class="source-manual">{{
        state.url
      }}</text>
      <!-- #endif -->
      <!-- #ifdef H5 -->
      <CompetitionSourceAction :notice="notice" copy-only />
      <!-- #endif -->
    </view>
  </view>
</template>

<style scoped>
.source-page {
  padding: 24px 20px
    calc(24px + var(--hhr-safe-bottom, env(safe-area-inset-bottom, 0px)));
}
.source-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.source-title {
  display: block;
  min-width: 0;
  font-size: 20px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.source-close {
  width: auto;
  flex-shrink: 0;
}
.source-explanation {
  display: block;
  margin: 0.75rem 0;
  color: var(--hhr-color-muted);
  font-size: 14px;
}
.source-notice {
  display: block;
  margin: 0.75rem 0;
  padding: 10px 12px;
  border-radius: var(--hhr-radius-control);
  background: var(--hhr-color-accent-soft);
  color: var(--hhr-color-accent-ink);
  font-size: 13px;
  line-height: 1.6;
}
.source-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 12px;
}
.source-actions :deep(.hhr-button) {
  width: auto;
  flex: 1 1 140px;
}
.source-copied {
  display: block;
  margin-top: 12px;
  color: var(--hhr-color-brand);
  font-size: 13px;
}
.source-manual {
  display: block;
  margin-top: 12px;
  color: var(--hhr-color-muted);
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
  word-break: break-all;
  user-select: text;
}
.source-webview {
  width: 100%;
  height: 100%;
}
</style>
