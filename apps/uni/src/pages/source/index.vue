<script setup lang="ts">
import { pageRouteQuery } from "../../navigation/h5-address";
import { computed, nextTick, onScopeDispose, ref, watch } from "vue";
import {
  onBackPress,
  onLoad,
  onNavigationBarButtonTap,
  onReady,
  onUnload,
} from "@dcloudio/uni-app";
import CompetitionSourceAction from "../../components/CompetitionSourceAction.vue";
import FormButton from "../../components/FormButton.vue";
import {
  isTitleBarBack,
  useAndroidBack,
} from "../../navigation/use-android-back";
import { useSafeAreaStyle } from "../../styles/safe-area";
import { backOrHome, goBack } from "../../navigation/navigate";
import {
  createSourcePage,
  initialSourcePageState,
  OPEN_BROWSER_FAILED_NOTICE,
  type SourcePagePorts,
} from "../../source/webview-page";
// #ifdef APP-PLUS
import {
  createAndroidWebViewPorts,
  interceptWithRetry,
} from "../../source/webview-android";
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

/**
 * 原生层提示。
 *
 * Android `<web-view>` 是全屏原生控件，会盖住底层 Vue 视图，
 * 因此内置页激活时页面内的 `state.notice` / `state.copied` 用户看不到，
 * 这些反馈必须走 `uni.showToast` / `uni.showModal` 才能在原生层级可见。
 */
function notify(message: string) {
  uni.showToast({ title: message, icon: "none", duration: 2500 });
}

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
const page = createSourcePage(state.value, ports);

// #ifdef APP-PLUS
const native = createAndroidWebViewPorts();
ports.allowWebView = true;
ports.openInBrowser = (url) => native.openUrl(url);

/** 子 Webview 就绪前注册会失败，端口层负责短重试。 */
let unintercept: (() => void) | null = null;
let disposed = false;

function clearIntercept() {
  unintercept?.();
  unintercept = null;
}

/**
 * 绑定子跳转拦截。
 *
 * `overrideUrlLoading` 用 `mode: "allow" + match: "^https://"`，
 * 非 https 跳转由原生层拦下并回调这里，再用原生提示引导用户改用
 * 右上角「在系统浏览器中打开」。
 *
 * `children()` 在挂载瞬间可能为空，重试由端口层的 `interceptWithRetry` 负责，
 * 页面只记录取消函数；不自造第二套 JS 层拦截。
 */
function attachIntercept() {
  if (disposed || unintercept) return;
  unintercept = interceptWithRetry(native, (target) => {
    // 拦截判定仍走纯函数，保证与单测一致的 https-only 语义。
    const verdict = page.guardNavigation(target);
    if (verdict === "block") notify(state.value.notice);
  });
}
// #endif

const notice = computed(() => ({
  id: "source",
  title: state.value.title,
  publisher: "官方通知",
  url: state.value.url,
}));
const webViewActive = computed(() => state.value.mode === "webview");

onLoad((platformQuery) => {
  let { url, title } = pageRouteQuery(platformQuery ?? {});
  // #ifdef APP-PLUS
  // 部分 Android 运行时将 withQuery 写入的编码值原样交给 onLoad。
  // 只还原外层路由编码一次，保留原文地址内部的百分号转义。
  if (typeof url === "string" && /^https%3a%2f%2f/i.test(url)) {
    try {
      url = decodeURIComponent(url);
      if (typeof title === "string") title = decodeURIComponent(title);
    } catch {
      page.load();
      return;
    }
  }
  // #endif
  page.load({ url, title });
});

onReady(() => {
  // #ifdef APP-PLUS
  if (webViewActive.value) void nextTick(() => attachIntercept());
  // #endif
});

// #ifdef APP-PLUS
// 进入 / 退出内置页时同步拦截生命周期，避免在面板态白挂监听。
watch(webViewActive, (active) => {
  if (active) void nextTick(() => attachIntercept());
  else clearIntercept();
});
onUnload(() => {
  disposed = true;
  clearIntercept();
});
onScopeDispose(() => {
  disposed = true;
  clearIntercept();
});
// #endif

/**
 * 返回键：区分“顶栏返回箭头”与“物理返回键 / 手势”。
 *
 * - 顶栏箭头（`from === "navigateBack"`）：用户明确要退出本页，直接关页；
 * - 物理返回键：内置页有网页历史则网页后退，否则关页返回上页。
 *
 * `canBack` 是异步回调接口，因此这里同步 `return true` 消费事件，
 * 再在回调里决定网页后退还是关页。
 */
useAndroidBack(onBackPress, {
  // #ifdef APP-PLUS
  before: (options) => {
    if (!webViewActive.value) return false;
    // 顶栏返回箭头：不拦，交回原生关页（四级优先级里 navigate-back 也放行）。
    if (isTitleBarBack(options)) return false;
    native.canGoBack((canBack) => {
      if (canBack) {
        native.goBack();
        return;
      }
      // 无网页历史：关闭内置页并返回上页（栈深 1 时统一回落首页）。
      page.exitWebView();
      clearIntercept();
      backOrHome();
    });
    return true;
  },
  // #endif
});

/** 原生导航栏右上角菜单：系统浏览器打开 / 复制官方链接。 */
onNavigationBarButtonTap(() => {
  uni.showActionSheet({
    itemList: ["在系统浏览器中打开", "复制官方链接"],
    success: (result) => {
      if (result.tapIndex === 0) void openInBrowser();
      else void copy();
    },
  });
});

async function copy() {
  await page.copy();
  // #ifdef APP-PLUS
  // 内置页盖住 Vue 视图：复制结果必须走原生提示才可见。
  if (webViewActive.value) {
    const copied = state.value.copied;
    notify(
      copied?.status === "copied"
        ? "官方链接已复制"
        : "复制失败，请长按地址手动复制",
    );
  }
  // #endif
}

async function openInBrowser() {
  await page.openInBrowser();
  // #ifdef APP-PLUS
  if (webViewActive.value && state.value.notice === OPEN_BROWSER_FAILED_NOTICE)
    notify(OPEN_BROWSER_FAILED_NOTICE);
  // #endif
}

function closeWebView() {
  // 顶栏返回按钮直接关闭当前页，不做网页后退。
  page.exitWebView();
  // #ifdef APP-PLUS
  clearIntercept();
  // #endif
  goBack(1);
}

function handleError() {
  page.fail();
  // #ifdef APP-PLUS
  clearIntercept();
  // #endif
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
          @click="openInBrowser"
          >在系统浏览器中打开</FormButton
        >
        <FormButton
          v-if="state.url"
          variant="secondary"
          :loading="state.copying"
          @click="copy"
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
