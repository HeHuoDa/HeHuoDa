import { defineStore } from "pinia";
import { computed, ref } from "vue";

/**
 * 游客临时收藏：仅驻留当前内存会话，按比赛届次 ID 去重，最近收藏在前。
 * 不写入 localStorage / sessionStorage，不调用后端接口，不依赖认证模块。
 */
export const useFavorites = defineStore("favorites", () => {
  const ids = ref<string[]>([]);

  const count = computed(() => ids.value.length);

  function isFavorite(competitionId: string): boolean {
    return ids.value.includes(competitionId);
  }

  function add(competitionId: string) {
    const trimmed = competitionId.trim();
    if (!trimmed) return;
    ids.value = [trimmed, ...ids.value.filter((id) => id !== trimmed)];
  }

  function remove(competitionId: string) {
    ids.value = ids.value.filter((id) => id !== competitionId);
  }

  function toggle(competitionId: string): boolean {
    if (isFavorite(competitionId)) {
      remove(competitionId);
      return false;
    }
    add(competitionId);
    return true;
  }

  function clear() {
    ids.value = [];
  }

  return {
    ids,
    count,
    isFavorite,
    add,
    remove,
    toggle,
    clear,
  };
});
