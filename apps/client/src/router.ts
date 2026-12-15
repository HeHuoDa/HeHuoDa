import {
  createRouter,
  createWebHashHistory,
  createWebHistory,
  type RouterHistory,
} from "vue-router";
import CompetitionList from "./CompetitionList.vue";

export function createClientRouter(
  history: RouterHistory = import.meta.env.MODE === "android"
    ? createWebHashHistory()
    : createWebHistory(),
) {
  return createRouter({
    history,
    routes: [{ path: "/", alias: "/home", component: CompetitionList }],
  });
}
