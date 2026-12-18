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
    routes: [
      { path: "/", alias: "/home", component: CompetitionList },
      {
        path: "/login",
        component: () => import("./pages/LoginPage.vue"),
        meta: { hideTabBar: true },
      },
      {
        path: "/campus",
        component: () => import("./pages/CampusAuthPage.vue"),
        meta: { hideTabBar: true },
      },
      {
        path: "/profile",
        component: () => import("./pages/ProfilePage.vue"),
      },
    ],
  });
}
