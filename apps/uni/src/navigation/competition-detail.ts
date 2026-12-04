import type { CompetitionDetail } from "@hehuoda/api-types";
import { parseBusinessId } from "./params.ts";

export function resolveStageTarget(detail: CompetitionDetail, raw: unknown) {
  if (raw === undefined || raw === null) return { id: null, message: "" };
  const stage = parseBusinessId(raw);
  return stage.issue || !detail.stages.some((item) => item.id === stage.value)
    ? {
        id: null,
        message: "指定赛段不存在或定位参数无效，以下仍展示完整比赛详情。",
      }
    : { id: stage.value, message: "" };
}
