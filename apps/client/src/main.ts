import { createApp } from "vue";
import { createPinia } from "pinia";
import {
  createRouter,
  createWebHistory,
  createWebHashHistory,
  RouterView,
} from "vue-router";
import CompetitionList from "./CompetitionList.vue";
import "./style.css";

const router = createRouter({
  history:
    import.meta.env.MODE === "android"
      ? createWebHashHistory()
      : createWebHistory(),
  routes: [{ path: "/", alias: "/home", component: CompetitionList }],
});
createApp(RouterView).use(createPinia()).use(router).mount("#app");
