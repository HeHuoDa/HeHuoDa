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
import {
  bindRouterHistoryTracker,
  type HistoryTracker,
} from "./navigation-history";

export function createClientRouter(
  history: RouterHistory = import.meta.env.MODE === "android"
    ? createWebHashHistory()
    : createWebHistory(),
) {
  let tracker: HistoryTracker | null = null;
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
    scrollBehavior(to, from) {
      if (to.name === "home" || to.name === "competition-detail") {
        // 列表与详情页为异步数据渲染：回退/前进与同页切换交由页面在内容就绪后恢复或定位滚动位置。
        if (tracker?.peekPendingScroll() || from.name === to.name) {
          return false;
        }
        return { left: 0, top: 0 };
      }
      const pending = tracker?.consumePendingScroll(tracker.currentKey());
      if (pending) {
        return { left: pending.scrollX, top: pending.scrollY };
      }
      return { left: 0, top: 0 };
    },
  });

  tracker = bindRouterHistoryTracker(routerRef);
  return routerRef;
}
