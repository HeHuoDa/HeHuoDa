<script setup lang="ts">
import { ArrowLeft } from "@lucide/vue";
import { useRouter } from "vue-router";
import logo from "../../resources/drawable-nodpi/brand.png";
import { resolveReturnTarget } from "../auth/return-target";

const props = withDefaults(
  defineProps<{
    title?: string;
    returnTo?: string;
  }>(),
  {
    title: "登录",
    returnTo: "",
  },
);

const router = useRouter();

function goBack() {
  const target = resolveReturnTarget(props.returnTo);
  if (target) {
    void router.replace(target);
    return;
  }
  if (typeof window !== "undefined" && window.history.length > 1) {
    router.back();
    return;
  }
  void router.replace("/");
}
</script>

<template>
  <div class="hhr-auth-shell">
    <div class="hhr-auth-bg" aria-hidden="true">
      <div class="hhr-auth-wave-top" />
      <div class="hhr-auth-wave-bottom" />
    </div>

    <div class="hhr-auth-topbar">
      <button
        type="button"
        class="hhr-auth-back"
        aria-label="返回"
        @click="goBack"
      >
        <ArrowLeft :size="20" aria-hidden="true" />
      </button>
      <span class="hhr-auth-topbar__title">{{ title }}</span>
      <span aria-hidden="true" />
    </div>

    <main class="hhr-auth-main">
      <RouterLink to="/" class="hhr-brand-link" aria-label="禾伙搭，返回首页">
        <span class="hhr-brand-tile">
          <img :src="logo" width="32" height="32" alt="" />
        </span>
        <span class="hhr-brand-divider" aria-hidden="true" />
        <span class="hhr-brand-copy">
          <span class="hhr-brand-name">禾伙搭</span>
          <span class="hhr-brand-sub">校园比赛与项目组队平台</span>
        </span>
      </RouterLink>

      <slot />
    </main>
  </div>
</template>
