import {
  CANONICAL_COLLEGE_IDS,
  normalizeStudentProfileInput,
  parseEnrollmentYear,
} from "./student-profile.js";

describe("学生资料解析与校验", () => {
  const now = new Date("2026-12-07T08:00:00.000Z");

  it("普通本专科 9 位学号提取前四位入校年份，顺序号 00001-99999 有效", () => {
    expect(parseEnrollmentYear("202400001", now)).toBe(2024);
    expect(parseEnrollmentYear(" 201599999 ", now)).toBe(2015);
    expect(parseEnrollmentYear("200000001", now)).toBe(2000);
    expect(parseEnrollmentYear("202612345", now)).toBe(2026);
    expect(parseEnrollmentYear("202700001", now)).toBe(2027);
  });

  it("工号、未知位数、未经验证的研究生 10 位学号、顺序号 00000 与异常年份均返回 null", () => {
    for (const raw of [
      "",
      "   ",
      "12345", // 5位教职工工号
      "00123456", // 8位未知格式
      "20240001", // 8位格式
      "2024212018", // 10位研究生学号（官方正文位数与表示例不一致，未实测验证留空）
      "202400000", // 顺序号 00000 不在 00001-99999
      "001200001", // 异常年份
      "199900001", // 超出下界年份
      "202800001", // 超过当前年份+1
      "209900001", // 未来异常年份
      "2024A0001", // 非数字
    ]) {
      expect(parseEnrollmentYear(raw, now)).toBeNull();
    }
  });

  it("学院、专业、班级支持选填、修改与清空，非法学院与过长/控制字符被拒", () => {
    const valid = normalizeStudentProfileInput(
      {
        collegeId: " information-engineering ",
        major: " 计算机科学与技术 ",
        className: " 计科202401 ",
      },
      new Set(CANONICAL_COLLEGE_IDS),
    );
    expect(valid).toEqual({
      collegeId: "information-engineering",
      major: "计算机科学与技术",
      className: "计科202401",
    });

    const cleared = normalizeStudentProfileInput(
      { collegeId: "", major: "   ", className: null },
      new Set(CANONICAL_COLLEGE_IDS),
    );
    expect(cleared).toEqual({
      collegeId: null,
      major: null,
      className: null,
    });

    const partial = normalizeStudentProfileInput(
      { major: "软件工程" },
      new Set(CANONICAL_COLLEGE_IDS),
    );
    expect(partial).toEqual({
      collegeId: undefined,
      major: "软件工程",
      className: undefined,
    });

    expect(() =>
      normalizeStudentProfileInput(
        { collegeId: "not-a-college" },
        new Set(CANONICAL_COLLEGE_IDS),
      ),
    ).toThrow();
    expect(() =>
      normalizeStudentProfileInput(
        { major: "学".repeat(61) },
        new Set(CANONICAL_COLLEGE_IDS),
      ),
    ).toThrow();
    expect(() =>
      normalizeStudentProfileInput(
        { className: "一班\n二班" },
        new Set(CANONICAL_COLLEGE_IDS),
      ),
    ).toThrow();
  });
});
