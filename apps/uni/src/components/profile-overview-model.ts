import type { EditableStudentProfile } from "@hehuoda/api-types";

export type OverviewBadgeTone = "brand" | "warning" | "danger" | "muted";
export type OverviewBadgeIcon = "check" | "alert" | "clock" | "loading";

export interface OverviewBadge {
  label: string;
  tone: OverviewBadgeTone;
  icon: OverviewBadgeIcon;
}

/**
 * 学号脱敏：默认仅保留末 2 位（超短值全掩码），防止前缀入学年份或完整学号在默认渲染与无障碍文本中泄露。
 */
export function maskStudentNumber(raw: string | null | undefined): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return "暂无";
  if (value.length <= 2) return "••••";
  if (value.length <= 4) return `••${value.slice(-2)}`;
  return `••••${value.slice(-2)}`;
}

/** 仅依据真实已读取的学院、专业、班级非空项数计算完善度（0–3）。 */
export function countFilledStudentFields(
  editable: EditableStudentProfile | null | undefined,
): number {
  if (!editable) return 0;
  return [editable.collegeId, editable.major, editable.className].filter(
    (item) => typeof item === "string" && item.trim().length > 0,
  ).length;
}

/** 如实映射「校园认证信息」角标，避免在读取中、失败或未认证时误标已认证。 */
export function resolveStudentAuthBadge(options: {
  pending: boolean;
  hasData: boolean;
  hasError: boolean;
  campusStatus: string | null;
  campusUnavailable: boolean;
}): OverviewBadge {
  if (!options.hasData) {
    if (options.pending) {
      return { label: "读取中", tone: "muted", icon: "loading" };
    }
    if (options.hasError) {
      return { label: "读取失败", tone: "danger", icon: "alert" };
    }
    return { label: "读取中", tone: "muted", icon: "loading" };
  }
  if (options.campusStatus === "expired") {
    return { label: "已过期", tone: "warning", icon: "clock" };
  }
  if (options.campusStatus === "revoked") {
    return { label: "已撤销", tone: "danger", icon: "alert" };
  }
  if (options.campusStatus === "unverified") {
    return { label: "未认证", tone: "warning", icon: "alert" };
  }
  if (options.campusUnavailable) {
    return { label: "待同步", tone: "warning", icon: "alert" };
  }
  if (options.campusStatus === "valid") {
    return { label: "已认证", tone: "brand", icon: "check" };
  }
  return { label: "未认证", tone: "warning", icon: "alert" };
}

/** 如实映射「个人补充资料」角标：读取中与失败不按 0/3 待完善处理。 */
export function resolveSupplementaryBadge(options: {
  pending: boolean;
  hasData: boolean;
  hasError: boolean;
  filledCount: number;
}): OverviewBadge {
  if (!options.hasData) {
    if (options.pending) {
      return { label: "读取中", tone: "muted", icon: "loading" };
    }
    if (options.hasError) {
      return { label: "读取失败", tone: "danger", icon: "alert" };
    }
    return { label: "读取中", tone: "muted", icon: "loading" };
  }
  if (options.filledCount >= 3) {
    return { label: "已完善", tone: "brand", icon: "check" };
  }
  return { label: "待完善", tone: "warning", icon: "alert" };
}
