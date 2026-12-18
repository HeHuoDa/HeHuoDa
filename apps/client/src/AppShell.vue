<script setup lang="ts">
import { computed, onBeforeMount, onBeforeUnmount, onMounted } from "vue";
import { useRoute, RouterView } from "vue-router";
import { Compass, UserRound } from "@lucide/vue";
import { useAuthStore } from "./stores/auth";
import "./auth/auth-ui.css";

const route = useRoute();
const auth = useAuthStore();

const hideTabBar = computed(() => route.meta.hideTabBar === true);
const activeTab = computed(() =>
  route.path.startsWith("/profile") ? "profile" : "home",
);

let unbindLifecycle: (() => void) | null = null;

onBeforeMount(() => {
  void auth.restore();
});

onMounted(() => {
  unbindLifecycle = auth.bindLifecycleListeners();
});

onBeforeUnmount(() => {
  unbindLifecycle?.();
});
</script>

<template>
  <div
    class="hhr-app-shell"
    :class="{ 'hhr-app-shell--with-tabs': !hideTabBar }"
  >
    <RouterView />

    <nav
      v-if="!hideTabBar"
      class="hhr-tabbar"
      aria-label="主导航"
    >
      <div class="hhr-tabbar__inner">
        <RouterLink
          to="/"
          class="hhr-tabbar__item"
          :class="{ 'is-active': activeTab === 'home' }"
          :aria-current="activeTab === 'home' ? 'page' : undefined"
        >
          <Compass :size="20" aria-hidden="true" />
          <span>比赛</span>
        </RouterLink>
        <RouterLink
          to="/profile"
          class="hhr-tabbar__item"
          :class="{ 'is-active': activeTab === 'profile' }"
          :aria-current="activeTab === 'profile' ? 'page' : undefined"
        >
          <UserRound :size="20" aria-hidden="true" />
          <span>我的</span>
        </RouterLink>
      </div>
    </nav>
  </div>
</template>
