import type { CompetitionDetail, CompetitionStage } from "@hehuoda/api-types";
import { resolveStageTarget } from "../navigation/competition-detail.ts";

export function initialStageExpansion(detail: CompetitionDetail, raw: unknown) {
  const target = resolveStageTarget(detail, raw);
  return {
    ids: target.id
      ? [target.id]
      : detail.stages
          .filter((stage) => stage.status === "open")
          .map(({ id }) => id),
    message: target.message,
  };
}

export function toggleStageExpansion(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];
}

const statusOrder = [
  "open",
  "upcoming",
  "conflict",
  "unknown",
  "closed",
] as const;

export function detailPrimaryStatus(stages: CompetitionStage[]) {
  return (
    statusOrder.find((status) =>
      stages.some((stage) => stage.status === status),
    ) ?? "unknown"
  );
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
  const metrics: { label: string; value: string }[] = [];
  const individual = /(?:^|[，、；（(或及和可\s])(?:个人|单人|独立)参赛/.test(
    text,
  );
  const teamRules = bullets.filter((line) =>
    /(?:每(?:组|队|支队伍)|(?:组队|团队|参赛)人数)/.test(line),
  );
  const sizeText = [members, ...teamRules].join("；");
  const range = sizeText.match(
    /(?:^|[^\d.])([1-9]\d*)\s*(?:人\s*)?[–—－\-~～至到]\s*([1-9]\d*)\s*(?:人|名(?:学生|队员|成员))/,
  );
  const max =
    members.match(/不超过\s*([1-9]\d*)\s*(?:人|名(?:学生|队员|成员))/) ??
    text.match(
      /(?:^|[；，,]|每(?:组|队|支队伍)|团队(?:人数)?|参赛(?:人数|队伍))\s*(?:成员\s*|人数\s*)?不超过\s*([1-9]\d*)\s*(?:人|名(?:学生|队员|成员))/,
    );
  const exact = text.match(
    /每(?:组|队|支队伍)\s*(?:由\s*)?([1-9]\d*)\s*(?:人|名(?:学生|队员|成员))/,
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
  if (/(?:^|[^不未无])含队长/.test(text))
    metrics.push({ label: "队长", value: "含队长" });
  const mentor = text.match(
    /(?<![\d.])([1-9]\d*(?:\s*[–—－\-~～至到]\s*[1-9]\d*)?)\s*名\s*指导(?:老师|教师)/,
  );
  if (mentor) {
    const qualifier =
      text
        .slice(0, mentor.index)
        .match(/(不超过|最多|至多|不少于|至少)\s*$/)?.[1] ?? "";
    metrics.push({ label: "指导教师", value: `${qualifier}${mentor[1]} 名` });
  }
  if (/每人只能参加[一1]支/.test(text))
    metrics.push({ label: "每人限报", value: "1 支" });
  else if (/(?:^|[^不未免])限报[一1]支/.test(text))
    metrics.push({ label: "限报数量", value: "1 支" });
  else if (/各[一1]个项目/.test(text))
    metrics.push({ label: "限报数量", value: "各 1 项" });
  return { metrics, bullets };
}
