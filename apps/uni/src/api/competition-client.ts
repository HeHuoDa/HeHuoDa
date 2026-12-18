import {
  parseFilters,
  GROUPED_PAGE_SIZE,
  type Filters,
} from "@hehuoda/client-domain/competition-discovery";
import {
  isCollegeDirectory,
  isCompetitionDetail,
  isGroupedCompetitionList,
} from "@hehuoda/client-domain/competition-response";
import { createHttpClient } from "./http.ts";

export { isCollegeDirectory, isCompetitionDetail, isGroupedCompetitionList };

type HttpClient = ReturnType<typeof createHttpClient>;

/** 不使用 URLSearchParams，H5 与 Android 通过相同 uni.request 入口发送。 */
export function createCompetitionApi(http: HttpClient) {
  return {
    detail(id: string) {
      return http.get(
        `/competitions/${encodeURIComponent(id)}`,
        isCompetitionDetail,
      );
    },
    colleges: () => http.get("/colleges", isCollegeDirectory),
    listGrouped(filters: Filters) {
      const f = parseFilters({
        hosts: filters.hosts === "all" ? "all" : filters.hosts.join(","),
        q: filters.q,
        status: filters.status,
        page: String(filters.page),
      });
      const pairs: [string, string][] = [
        ["hosts", f.hosts === "all" ? "all" : f.hosts.join(",")],
      ];
      if (f.q) pairs.push(["q", f.q]);
      if (f.status) pairs.push(["status", f.status]);
      pairs.push(
        ["page", String(f.page)],
        ["pageSize", String(GROUPED_PAGE_SIZE)],
      );
      return http.get(
        "/competitions/grouped?" +
          pairs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&"),
        isGroupedCompetitionList,
      );
    },
  };
}
