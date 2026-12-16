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
      },
      {
        path: "/source",
        alias: "/pages/source/index",
        name: "source",
        component: CompetitionSource,
      },
    ],
    scrollBehavior(_to, _from, savedPosition) {
      bindRouterHistoryTracker(routerRef).recordSavedPosition(savedPosition);
      // 异步列表与详情在内容渲染完成后由 navigation-history 恢复滚动位置，避免加载态高度截断滚动。
      return false;
    },
  });

  bindRouterHistoryTracker(routerRef);
  return routerRef;
}
