import type { CompetitionDetail, CompetitionStage } from "@hehuoda/api-types";
import { collegeNames } from "@hehuoda/client-domain/competition-discovery";

const BUSINESS_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

export const noticeLabels = {
  registration: "报名通知",
  supplement: "补充通知",
  award: "获奖公示",
  news: "新闻回顾",
} as const;

export const originLabels = {
  official: "官方通知",
  historical: "官方历史信息",
  demo: "虚构交互样例",
} as const;

const statusOrder = [
  "open",
  "upcoming",
  "conflict",
  "unknown",
  "closed",
] as const;

export function parseStageParam(raw: unknown): {
  value: string;
  issue?: "missing" | "invalid" | "conflict";
} {
  if (raw === undefined || raw === null) return { value: "", issue: "missing" };
  const items = (Array.isArray(raw) ? raw : [raw])
    .flatMap((v) => (typeof v === "string" ? v.split(",") : []))
    .map((v) => v.trim())
    .filter(Boolean);
  if (items.length === 0) return { value: "", issue: "missing" };
  if (new Set(items).size > 1) return { value: "", issue: "conflict" };
  const val = items[0]!;
  return BUSINESS_ID.test(val)
    ? { value: val }
    : { value: "", issue: "invalid" };
}

export function resolveStageTarget(detail: CompetitionDetail, raw: unknown) {
  if (raw === undefined || raw === null || raw === "") {
    return { id: null, message: "" };
  }
  const parsed = parseStageParam(raw);
  if (parsed.issue || !detail.stages.some((s) => s.id === parsed.value)) {
    return {
      id: null,
      message: "指定赛段不存在或定位参数无效，以下仍展示完整比赛详情。",
    };
  }
  return { id: parsed.value, message: "" };
}

export function initialStageExpansion(detail: CompetitionDetail, raw: unknown) {
  const target = resolveStageTarget(detail, raw);
  return {
    targetId: target.id,
    ids: target.id
      ? [target.id]
      : detail.stages.filter((s) => s.status === "open").map((s) => s.id),
    message: target.message,
  };
}

export function toggleStageExpansion(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];
}

export function detailPrimaryStatus(stages: CompetitionStage[]) {
  return (
    statusOrder.find((status) => stages.some((s) => s.status === status)) ??
    "unknown"
  );
}

export function openRegistrationNotice(detail: CompetitionDetail) {
  const sourceIds = new Set(
    detail.stages
      .filter((s) => s.status === "open")
      .flatMap((s) => s.sourceIds),
  );
  const linked = detail.notices.filter((n) => sourceIds.has(n.id));
  return (
    linked.find((n) => n.kind === "registration") ??
    linked.find((n) => n.kind === "supplement")
  );
}

export function sameParticipationScope(
  left: CompetitionStage["scope"],
  right: CompetitionStage["scope"],
): boolean {
  return (
    left.kind === right.kind &&
    left.note === right.note &&
    left.colleges.length === right.colleges.length &&
    left.colleges.every((c) => right.colleges.includes(c))
  );
}

export function stageHostText(
  stage: CompetitionStage,
  competitionOrganizer: string,
): string {
  const organizer = stage.organizer.trim();
  const known = [organizer, competitionOrganizer.trim()];
  const hosts = [...new Set(stage.hosts)]
    .map((host) => collegeNames([host]))
    .filter((name) => !known.includes(name));
  return [
    organizer && organizer !== known[1] ? organizer : "",
    ...new Set(hosts),
  ]
    .filter(Boolean)
    .join("、");
}

type TrackText = Pick<
  CompetitionDetail["tracks"][number],
  "mode" | "members" | "rules"
>;

export function parseTrackRequirements({ mode, members, rules }: TrackText) {
  const bullets = [
    ...new Set(
      [members, rules]
        .join("；")
        .split(/[。；;\n]+/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ];
  const text = bullets.join("；");
  const clauses = text.split(/[，,；、（(）)]/);
  const metrics: { label: string; value: string }[] = [];
  const individual = clauses.some(
    (clause) =>
      /(?:^|[或及和可\s])(?:个人|单人|独立)参赛/.test(clause) &&
      !/(?:不可|不得|严禁|禁止|不支持|不允许|不接受)/.test(clause),
  );
  const teamRules = bullets.filter((line) =>
    /(?:每(?:组|队|支队伍)|(?:组队|团队|参赛)人数)/.test(line),
  );
  const sizeText = [members, ...teamRules].join("；");
  const range = sizeText.match(
    /(?:^|[^\d.])([1-9]\d*)\s*(?:人\s*)?[–—－\-~～至到]\s*([1-9]\d*)\s*(?:人|名(?:学生|队员|成员))/,
  );
  const max = text.match(
    /(?:^|[；，,]|每(?:组|队|支队伍)|团队(?:人数)?|参赛(?:人数|队伍))\s*(?:成员\s*|人数\s*)?不超过\s*([1-9]\d*)\s*(?:人|名(?:学生|队员|成员))/,
  );
  const exact = text.match(
    /每(?:组|队|支队伍)\s*(?:由\s*)?([1-9]\d*)\s*(?:人|名(?:学生|队员|成员))(?!\s*[（(]?\s*(?:(?:及|或)?(?:以上|以下)|以内|左右|起))/,
  );
  if (mode === "mixed" && individual && range) {
    metrics.push({
      label: "参赛规模",
      value: `1 或 ${range[1]}–${range[2]} 人`,
    });
  } else if (
    mode === "individual" ||
    (individual && !range && !max && !exact)
  ) {
    metrics.push({ label: "个人参赛", value: "1 人" });
  } else if (max) {
    metrics.push({ label: "每支队伍", value: `≤ ${max[1]} 人` });
  } else if (range) {
    metrics.push({ label: "每支队伍", value: `${range[1]}–${range[2]} 人` });
  } else if (exact) {
    metrics.push({ label: "每支队伍", value: `${exact[1]} 人` });
  }
  if (
    clauses.some(
      (clause) =>
        /(?:包括|含)队长/.test(clause) &&
        !/(?:不|未|无)(?:包括|包含|含)队长/.test(clause),
    )
  ) {
    metrics.push({ label: "队长", value: "含队长" });
  }
  const mentor = clauses
    .filter((clause) => !/(?:不需要|不要求|无需|无须|不设|取消)/.test(clause))
    .map((clause) =>
      clause.match(
        /(?:^|[^\d.])(不超过|最多|至多|不少于|至少)?\s*([1-9]\d*(?:\s*[–—－\-~～至到]\s*[1-9]\d*)?)\s*名\s*指导(?:老师|教师)/,
      ),
    )
    .find((match) => match !== null);
  if (mentor) {
    metrics.push({
      label: "指导教师",
      value: `${mentor[1] ?? ""}${mentor[2]} 名`,
    });
  }
  if (/每人只能参加[一1]支/.test(text)) {
    metrics.push({ label: "每人限报", value: "1 支" });
  } else if (/(?:^|[^不未免])限报[一1]支/.test(text)) {
    metrics.push({ label: "限报数量", value: "1 支" });
  } else if (/各[一1]个项目/.test(text)) {
    metrics.push({ label: "限报数量", value: "各 1 项" });
  }
  return { metrics, bullets };
}
