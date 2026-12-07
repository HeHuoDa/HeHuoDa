<script setup lang="ts">
import { provide, ref } from "vue";
import ProjectLogo from "../components/ProjectLogo.vue";
import { backOrHome } from "../navigation/navigate";
import { useSafeAreaStyle } from "../styles/safe-area";

/**
 * 认证品牌布局：紧凑顶栏、暖米白波浪背景、品牌标识、返回首页入口与居中白卡容器。
 * 保留 <AuthBrandLayout> 无参调用契约，页面标题由子面板注入或按当前路由兜底。
 */
const safeAreaStyle = useSafeAreaStyle();

function initialTitle(): string {
  try {
    const pages = getCurrentPages();
    const route = pages[pages.length - 1]?.route ?? "";
    if (route === "pages/auth/register") return "注册";
    if (route === "pages/campus/index") return "统一身份认证";
  } catch {
    /* 测试环境无页面栈时默认登录 */
  }
  return "登录";
}

const pageTitle = ref(initialTitle());
provide("hhr-auth-page-title", (title: string) => {
  if (title) pageTitle.value = title;
});

function handleTopBack() {
  backOrHome();
}

function onBackKeydown(event: {
  key: string;
  repeat?: boolean;
  preventDefault: () => void;
}) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    if (!event.repeat) handleTopBack();
  }
}
</script>

<template>
  <view class="auth-shell" :style="safeAreaStyle">
    <view class="auth-bg" aria-hidden="true">
      <view class="auth-wave auth-wave--top" />
      <view class="auth-wave auth-wave--bottom-left" />
      <view class="auth-wave auth-wave--bottom-right" />
    </view>

    <view class="auth-topbar">
      <view
        class="auth-topbar__back"
        role="button"
        tabindex="0"
        aria-label="返回"
        @click="handleTopBack"
        @keydown="onBackKeydown"
      >
        <view class="auth-topbar__chevron" aria-hidden="true" />
      </view>
      <text class="auth-topbar__title">{{ pageTitle }}</text>
      <view class="auth-topbar__spacer" aria-hidden="true" />
    </view>

    <view class="auth-main">
      <view class="auth-header">
        <navigator
          class="brand-link"
          url="/pages/index/index"
          open-type="switchTab"
          aria-label="禾伙搭，返回首页"
        >
          <view class="brand-row">
            <view class="brand-logo-tile">
              <ProjectLogo :size="38" />
            </view>
            <view class="brand-divider" aria-hidden="true" />
            <view class="brand-copy">
              <text class="brand-name">禾伙搭</text>
              <text class="brand-subtitle">校园比赛与项目组队平台</text>
            </view>
          </view>
        </navigator>
        <view class="auth-home-row">
          <navigator
            class="auth-home-link"
            url="/pages/index/index"
            open-type="switchTab"
            aria-label="返回首页"
          >
            <view class="auth-home-inner">
              <text class="auth-home-arrow" aria-hidden="true">←</text>
              <text>返回首页</text>
            </view>
          </navigator>
        </view>
      </view>

      <view class="auth-body">
        <slot />
      </view>
    </view>
  </view>
</template>

<style scoped>
.auth-shell {
  --auth-bg: #f7f8f3;
  --auth-brand: #246b45;
  --auth-title-ink: #1d3529;
  --auth-subtitle: #67756d;
  --auth-divider: #d6ddd1;

  position: relative;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 100%;
  min-height: 100vh;
  min-height: 100dvh;
  background-color: var(--auth-bg);
}

.auth-bg {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  z-index: 0;
}

.auth-wave {
  position: absolute;
  pointer-events: none;
  background-repeat: no-repeat;
  background-size: 100% 100%;
}

.auth-wave--top {
  top: 52px;
  right: 0;
  width: 300px;
  height: 220px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 300 220' fill='none'%3E%3Cdefs%3E%3ClinearGradient id='g1' x1='0.5' y1='0' x2='0.5' y2='1'%3E%3Cstop offset='0%25' stop-color='%23E8B44C' stop-opacity='0.24'/%3E%3Cstop offset='70%25' stop-color='%23E8B44C' stop-opacity='0.12'/%3E%3Cstop offset='100%25' stop-color='%23E8B44C' stop-opacity='0'/%3E%3C/linearGradient%3E%3ClinearGradient id='g2' x1='0.5' y1='0' x2='0.5' y2='1'%3E%3Cstop offset='0%25' stop-color='%23246B45' stop-opacity='0.14'/%3E%3Cstop offset='74%25' stop-color='%23246B45' stop-opacity='0.07'/%3E%3Cstop offset='100%25' stop-color='%23246B45' stop-opacity='0'/%3E%3C/linearGradient%3E%3C/defs%3E%3Cpath d='M300 22C236 52 200 100 116 126C60 144 26 174 0 218L300 218Z' fill='url(%23g1)'/%3E%3Cpath d='M300 0C248 36 228 84 170 114C122 140 84 174 52 218L300 218Z' fill='url(%23g2)'/%3E%3C/svg%3E");
}

.auth-wave--bottom-left {
  bottom: 0;
  left: 0;
  width: 240px;
  height: 96px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 240 96' fill='none'%3E%3Cpath d='M0 32C48 44 88 74 148 80C188 84 218 90 240 96L0 96Z' fill='%23246B45' fill-opacity='0.09'/%3E%3Cpath d='M0 56C44 62 76 82 126 88C164 92 192 94 218 96L0 96Z' fill='%23E8B44C' fill-opacity='0.10'/%3E%3C/svg%3E");
}

.auth-wave--bottom-right {
  bottom: 0;
  right: 0;
  width: 240px;
  height: 96px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 240 96' fill='none'%3E%3Cpath d='M240 28C194 42 152 68 96 78C58 84 24 90 0 96L240 96Z' fill='%23E8B44C' fill-opacity='0.15'/%3E%3Cpath d='M240 48C198 60 164 80 112 88C74 93 38 95 16 96L240 96Z' fill='%23246B45' fill-opacity='0.09'/%3E%3C/svg%3E");
}

.auth-topbar {
  position: relative;
  z-index: 2;
  display: grid;
  grid-template-columns: 44px 1fr 44px;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  min-height: calc(44px + var(--hhr-safe-top, env(safe-area-inset-top, 0px)));
  padding: var(--hhr-safe-top, env(safe-area-inset-top, 0px)) 8px 0;
}

.auth-topbar__back {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 10px;
  cursor: pointer;
}

.auth-topbar__back:focus-visible {
  outline: 3px solid var(--hhr-color-focus);
  outline-offset: -2px;
}

.auth-topbar__chevron {
  width: 10px;
  height: 10px;
  border-left: 2px solid var(--auth-title-ink);
  border-bottom: 2px solid var(--auth-title-ink);
  transform: rotate(45deg);
  margin-left: 4px;
}

.auth-topbar__title {
  color: var(--auth-title-ink);
  font-size: 17px;
  font-weight: 700;
  line-height: 1.3;
  text-align: center;
  letter-spacing: 0.5px;
}

.auth-topbar__spacer {
  width: 44px;
  height: 44px;
}

.auth-main {
  position: relative;
  z-index: 1;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 400px;
  margin: 0 auto;
  padding: 2px 18px
    calc(18px + var(--hhr-safe-bottom, env(safe-area-inset-bottom, 0px)));
}

.auth-header {
  display: flex;
  flex-direction: column;
  padding-inline: 4px;
}

.brand-link {
  display: inline-block;
  align-self: flex-start;
}

.brand-row {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 12px;
  min-height: 48px;
}

.brand-logo-tile {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 50px;
  height: 50px;
  border: 1px solid rgba(214, 221, 209, 0.75);
  border-radius: 12px;
  background-color: var(--hhr-color-surface);
  box-shadow: 0 2px 10px rgba(36, 61, 50, 0.06);
}

.brand-divider {
  flex-shrink: 0;
  width: 1px;
  height: 32px;
  background-color: var(--auth-divider);
}

.brand-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.brand-name {
  color: var(--auth-brand);
  font-family: var(--hhr-font-display);
  font-size: 20px;
  font-weight: 700;
  line-height: 1.25;
  letter-spacing: 1px;
}

.brand-subtitle {
  margin-top: 2px;
  color: var(--auth-subtitle);
  font-size: 11.5px;
  line-height: 1.4;
}

.auth-home-row {
  display: flex;
  margin-top: 6px;
  margin-bottom: 8px;
}

.auth-home-link {
  position: relative;
  display: inline-block;
  color: var(--auth-brand);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.4;
}

.auth-home-inner {
  display: inline-flex;
  flex-direction: row;
  align-items: center;
  gap: 5px;
  min-height: 28px;
}

/* 扩大返回首页的触控范围至 ≥44px，同时保持视觉间距紧凑。 */
.auth-home-link::after {
  content: "";
  position: absolute;
  inset: -8px -12px;
}

.auth-home-arrow {
  font-size: 14px;
  line-height: 1;
}

.auth-body {
  min-width: 0;
  width: 100%;
}

@media (max-width: 359px) {
  .auth-main {
    padding-inline: 12px;
  }

  .auth-header {
    padding-inline: 2px;
  }
}

@media (min-width: 768px) {
  .auth-topbar {
    max-width: 440px;
    margin: 0 auto;
    padding-top: 12px;
  }

  .auth-main {
    max-width: 436px;
    margin-block: auto;
    padding: 8px 20px 36px;
  }

  .auth-wave--top {
    top: 0;
    right: 0;
    width: 420px;
    height: 300px;
  }

  .auth-wave--bottom-left,
  .auth-wave--bottom-right {
    width: 360px;
    height: 140px;
  }
}
</style>
