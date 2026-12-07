import { createApiError } from "../common/api-error.js";

/** 与 @hehuoda/client-domain/colleges 对齐的川农 27 院稳定目录。 */
export const CANONICAL_COLLEGE_IDS = [
  "agriculture",
  "animal-science",
  "veterinary-medicine",
  "grassland-science",
  "fisheries",
  "forestry",
  "horticulture",
  "landscape-architecture",
  "resources",
  "environment",
  "economics",
  "management",
  "agricultural-engineering",
  "food-science",
  "science",
  "life-science",
  "mechanical-electrical",
  "information-engineering",
  "water-conservancy",
  "humanities",
  "public-administration",
  "law",
  "sports",
  "arts-media",
  "architecture-planning",
  "civil-engineering",
  "business-tourism",
] as const;

export const STUDENT_PROFILE_TEXT_MAX = 60;

/**
 * 按川农人员编码表 14（普通本专科学号：9 位数字，前 4 位入校年份 + 5 位顺序号 00001-99999）
 * 识别入学年份。工号、未知位数、异常年份以及位数与示例有出入的未实测类型均返回 null；
 * 识别出的年份仅作个人资料展示，不代表当前在读或学籍证明。
 */
export function parseEnrollmentYear(
  accountNumber: string,
  now: Date = new Date(),
): number | null {
  const match = /^(\d{4})(\d{5})$/.exec(accountNumber.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const seq = Number(match[2]);
  if (seq < 1) return null;
  const currentBeijingYear = new Date(
    now.getTime() + 8 * 3600_000,
  ).getUTCFullYear();
  if (year < 2000 || year > currentBeijingYear + 1) return null;
  return year;
}

function normalizeOptionalField(
  raw: string | null | undefined,
  maxLength: number,
  label: string,
): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/\p{Cc}/u.test(trimmed)) {
    throw createApiError(
      400,
      "STUDENT_PROFILE_INVALID",
      `${label}包含不支持的控制字符`,
    );
  }
  if (Array.from(trimmed).length > maxLength) {
    throw createApiError(
      400,
      "STUDENT_PROFILE_INVALID",
      `${label}最多 ${maxLength} 个字`,
    );
  }
  return trimmed;
}

export interface NormalizedStudentProfileInput {
  collegeId?: string | null;
  major?: string | null;
  className?: string | null;
}

export function normalizeStudentProfileInput(
  input: {
    collegeId?: string | null;
    major?: string | null;
    className?: string | null;
  },
  validCollegeIds: ReadonlySet<string>,
): NormalizedStudentProfileInput {
  const collegeId = normalizeOptionalField(input.collegeId, 64, "学院");
  if (collegeId && !validCollegeIds.has(collegeId)) {
    throw createApiError(400, "STUDENT_PROFILE_INVALID", "请选择有效学院");
  }
  const major = normalizeOptionalField(
    input.major,
    STUDENT_PROFILE_TEXT_MAX,
    "专业",
  );
  const className = normalizeOptionalField(
    input.className,
    STUDENT_PROFILE_TEXT_MAX,
    "班级",
  );
  return { collegeId, major, className };
}
