import {
  createRouter,
  createWebHashHistory,
  createWebHistory,
  type RouterHistory,
} from "vue-router";
import CompetitionDetail from "./CompetitionDetail.vue";
import CompetitionFavorites from "./CompetitionFavorites.vue";
import CompetitionList from "./CompetitionList.vue";
import CompetitionSource from "./CompetitionSource.vue";
import { bindRouterHistoryTracker } from "./navigation-history";

export function createClientRouter(
  history: RouterHistory = import.meta.env.MODE === "android"
    ? createWebHashHistory()
    : createWebHistory(),
) {
  const routerRef = createRouter({
    history,
    routes: [
      { path: "/", alias: "/home", name: "home", component: CompetitionList },
      {
        path: "/pages/index/index",
        redirect: (to) => ({ name: "home", query: to.query }),
      },
      {
        path: "/home/competitions/:id",
        name: "competition-detail",
        component: CompetitionDetail,
        meta: { hideTabBar: true },
      },
      {
        path: "/pages/home/competition",
        redirect: (to) => {
          const id = Array.isArray(to.query.id) ? to.query.id[0] : to.query.id;
          if (typeof id === "string" && id.trim()) {
            const query = { ...to.query };
            delete query.id;
            return {
              name: "competition-detail",
              params: { id: id.trim() },
              query,
            };
          }
          return { name: "home" };
        },
      },
      {
        path: "/my/favorites",
        alias: "/pages/my/favorites",
        name: "favorites",
        component: CompetitionFavorites,
        meta: { hideTabBar: true },
      },
      {
        path: "/source",
        alias: "/pages/source/index",
        name: "source",
        component: CompetitionSource,
        meta: { hideTabBar: true },
      },
      {
        path: "/login",
        name: "login",
        component: () => import("./pages/LoginPage.vue"),
        meta: { hideTabBar: true },
      },
      {
        path: "/campus",
        name: "campus",
        component: () => import("./pages/CampusAuthPage.vue"),
        meta: { hideTabBar: true },
      },
      {
        path: "/profile",
        name: "profile",
        component: () => import("./pages/ProfilePage.vue"),
      },
    ],
    scrollBehavior() {
      // 禁用原生自动恢复并交由 navigation-history 在异步内容就绪后恢复滚动位置。
      return false;
    },
  });

  bindRouterHistoryTracker(routerRef);
  return routerRef;
}
