import type {
  College,
  CompetitionDetail,
  GroupedCompetitionList,
} from "@hehuoda/api-types";
import {
  parseFilters,
  GROUPED_PAGE_SIZE,
  statuses,
  type Filters,
} from "@hehuoda/client-domain/competition-discovery";
import { createHttpClient } from "./http.ts";

type HttpClient = ReturnType<typeof createHttpClient>;
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const strings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");
const integer = (v: unknown, min = 0): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min;
const date = (v: unknown): v is string =>
  typeof v === "string" && Number.isFinite(Date.parse(v));
const text = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0;
function time(v: unknown): boolean {
  if (!object(v)) return false;
  return v.precision === "unknown"
    ? v.value === null
    : v.precision === "date"
      ? typeof v.value === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(v.value) &&
        date(v.value)
      : v.precision === "instant" && date(v.value);
}
function competition(c: unknown): boolean {
  return (
    object(c) &&
    text(c.id) &&
    text(c.name) &&
    [c.edition, c.category, c.organizer].every((x) => typeof x === "string") &&
    ["official", "historical", "demo"].includes(String(c.origin))
  );
}
function stage(s: unknown): boolean {
  return (
    object(s) &&
    text(s.id) &&
    text(s.name) &&
    strings(s.hosts) &&
    object(s.scope) &&
    ["all", "colleges", "complex", "unknown"].includes(String(s.scope.kind)) &&
    strings(s.scope.colleges) &&
    typeof s.scope.note === "string" &&
    typeof s.status === "string" &&
    Object.prototype.hasOwnProperty.call(statuses, s.status) &&
    typeof s.conflict === "boolean" &&
    time(s.deadline) &&
    time(s.materialsAt)
  );
}
export function isCollegeDirectory(v: unknown): v is College[] {
  return (
    Array.isArray(v) &&
    v.every(
      (c) =>
        object(c) &&
        typeof c.id === "string" &&
        typeof c.name === "string" &&
        integer(c.order),
    )
  );
}
/** #251 聚合接口：每页按比赛届次计数，每组携带全部命中赛段与代表状态。 */
export function isGroupedCompetitionList(
  v: unknown,
): v is GroupedCompetitionList {
  if (
    !object(v) ||
    !Array.isArray(v.items) ||
    !integer(v.page, 1) ||
    v.pageSize !== GROUPED_PAGE_SIZE ||
    !integer(v.totalStages) ||
    !integer(v.totalCompetitions) ||
    !integer(v.totalPages, 1) ||
    !date(v.evaluatedAt)
  )
    return false;
  const pageSize: number = v.pageSize;
  const groups = v.items.filter(
    (g): g is Record<string, unknown> =>
      object(g) &&
      competition(g.competition) &&
      Array.isArray(g.stages) &&
      g.stages.length > 0 &&
      g.stages.every(stage) &&
      typeof g.primaryStatus === "string" &&
      Object.prototype.hasOwnProperty.call(statuses, g.primaryStatus) &&
      // 代表状态由服务端按赛段优先级得出，必须真实存在于该组赛段。
      g.stages.some((s) => object(s) && s.status === g.primaryStatus) &&
      g.totalMatchedStages === g.stages.length,
  );
  if (groups.length !== v.items.length) return false;
  const ids = groups.map((g) =>
    object(g.competition) ? g.competition.id : null,
  );
  if (new Set(ids).size !== ids.length) return false;
  const totalCompetitions: number = v.totalCompetitions;
  const totalStages: number = v.totalStages;
  const totalPages: number = v.totalPages;
  const page: number = v.page;
  return (
    totalStages >= totalCompetitions &&
    groups.reduce((sum, g) => sum + (g.totalMatchedStages as number), 0) <=
      totalStages &&
    totalPages === Math.max(1, Math.ceil(totalCompetitions / pageSize)) &&
    page <= totalPages &&
    v.hasMore === page < totalPages &&
    groups.length ===
      Math.min(pageSize, Math.max(0, totalCompetitions - (page - 1) * pageSize))
  );
}
export function isCompetitionDetail(v: unknown): v is CompetitionDetail {
  if (
    !object(v) ||
    !Array.isArray(v.stages) ||
    !Array.isArray(v.tracks) ||
    !Array.isArray(v.notices) ||
    !date(v.evaluatedAt)
  )
    return false;
  const textFields = (o: Record<string, unknown>, keys: string[]) =>
    keys.every((key) => typeof o[key] === "string");
  const unique = (items: unknown[]) =>
    new Set(items.map((item) => (object(item) ? item.id : null))).size ===
    items.length;
  if (!competition(v)) return false;
  return (
    unique(v.tracks) &&
    unique(v.stages) &&
    unique(v.notices) &&
    v.tracks.every(
      (t) =>
        object(t) &&
        textFields(t, ["id", "name", "members", "rules"]) &&
        ["individual", "team", "mixed"].includes(String(t.mode)),
    ) &&
    v.stages.every(
      (s) =>
        object(s) &&
        stage(s) &&
        textFields(s, ["organizer", "timeNote", "registration"]) &&
        integer(s.order) &&
        strings(s.sourceIds) &&
        time(s.startsAt) &&
        time(s.eventAt),
    ) &&
    v.notices.every(
      (n) =>
        object(n) &&
        textFields(n, ["id", "title", "publisher", "url"]) &&
        (n.publishedAt === null || typeof n.publishedAt === "string") &&
        (n.checkedAt === null || typeof n.checkedAt === "string") &&
        ["registration", "supplement", "award", "news"].includes(
          String(n.kind),
        ),
    )
  );
}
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
