import { defineStore } from "pinia";
import { ref } from "vue";
import type { GroupedCompetitionList } from "@hehuoda/api-types";
import { GROUPED_PAGE_SIZE } from "@hehuoda/client-domain/competition-discovery";
import { isGroupedCompetitionList } from "@hehuoda/client-domain/competition-response";

const path = "/competitions/grouped?page=1&pageSize=" + GROUPED_PAGE_SIZE;
const timeout = 5000;

async function readList(): Promise<unknown> {
  let status: number;
  let data: unknown;
  if (import.meta.env.MODE === "android") {
    const base = import.meta.env.VITE_PREVIEW_API_BASE;
    if (!base) throw new Error("未配置测试服务");
    const { CapacitorHttp } = await import("@capacitor/core");
    const response = await CapacitorHttp.get({
      url: base + path,
      disableRedirects: true,
      connectTimeout: timeout,
      readTimeout: timeout,
      responseType: "json",
    });
    status = response.status;
    data = response.data;
  } else {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch("/api/v1" + path, {
        credentials: "omit",
        redirect: "error",
        signal: controller.signal,
      });
      status = response.status;
      data = status === 200 ? await response.json() : null;
    } finally {
      clearTimeout(timer);
    }
  }
  if (status !== 200) throw new Error("读取失败");
  return data;
}

export const useCompetitions = defineStore("competitions", () => {
  const page = ref<GroupedCompetitionList | null>(null);
  const loading = ref(false);
  const failed = ref(false);
  const disconnected =
    import.meta.env.MODE === "android" &&
    !import.meta.env.VITE_PREVIEW_API_BASE;
  async function load() {
    if (loading.value || disconnected) return;
    loading.value = true;
    failed.value = false;
    try {
      const result = await readList();
      if (!isGroupedCompetitionList(result) || result.page !== 1)
        throw new Error("比赛数据异常");
      page.value = result;
    } catch {
      failed.value = true;
    } finally {
      loading.value = false;
    }
  }
  return { page, loading, failed, disconnected, load };
});
