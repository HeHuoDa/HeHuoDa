import { BadRequestException } from "@nestjs/common";
import { parseListQuery } from "./query.js";
const parse = (suffix: string) =>
  parseListQuery("/competitions" + suffix, ["law", "science"]);
describe("直接 API 严格参数", () => {
  it("默认、空学院、多选冲突与重复合并", () => {
    expect(parse("")).toMatchObject({ hosts: "all", page: 1, pageSize: 20 });
    expect(parse("?hosts=").hosts).toEqual([]);
    expect(parse("?hosts=all,science,bad&hosts=law,law").hosts).toEqual([
      "law",
      "science",
    ]);
    expect(parse("?hosts=bad").hosts).toEqual([]);
    expect(parse("?hosts=all,bad").hosts).toBe("all");
  });
  it.each(["", "0", "-1", "1.1", "51", "9007199254740992", "Infinity", "1e1"])(
    "非法 pageSize %s",
    (value) => expect(() => parse("?pageSize=" + value)).toThrow(),
  );
  it.each(["1", "50"])("有效 pageSize %s", (value) =>
    expect(parse("?pageSize=" + value).pageSize).toBe(Number(value)),
  );
  it.each([
    "q=a&q=a",
    "status=open&status=open",
    "page=1&page=1",
    "pageSize=4&pageSize=4",
    "status=",
    "status=bad",
    "page=0",
    "page=1.5",
    "page=9007199254740992",
  ])("拒绝 %s", (value) => expect(() => parse("?" + value)).toThrow());
  it("关键词字面内容保留，长度有界", () => {
    expect(parse("?q=%20%25_%20").q).toBe("%_");
    expect(() => parse("?q=" + "字".repeat(101))).toThrow();
  });
});

// 聚合入口复用同一解析器，用聚合路径固定其参数语义。
describe("聚合入口严格参数", () => {
  const grouped = (suffix: string) =>
    parseListQuery("/competitions/grouped" + suffix, ["law", "science"]);
  it("hosts 缺省为全部、显式空为零条、重复与逗号合并按目录顺序", () => {
    expect(grouped("")).toMatchObject({ hosts: "all", page: 1, pageSize: 20 });
    expect(grouped("?hosts=").hosts).toEqual([]);
    expect(grouped("?hosts=all,science,bad&hosts=law,law").hosts).toEqual([
      "law",
      "science",
    ]);
    expect(grouped("?hosts=all,bad").hosts).toBe("all");
  });
  it("关键词 trim 后 100 可用，101 失败", () => {
    expect(grouped("?q=%20" + "字".repeat(100) + "%20").q).toHaveLength(100);
    expect(() => grouped("?q=" + "字".repeat(101))).toThrow(
      BadRequestException,
    );
  });
  it("最大安全页码通过，再大一单位失败", () => {
    expect(grouped("?page=" + Number.MAX_SAFE_INTEGER).page).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    expect(() => grouped("?page=9007199254740992")).toThrow(
      BadRequestException,
    );
  });
  it.each([
    "q=a&q=a",
    "status=open&status=open",
    "page=1&page=1",
    "pageSize=4&pageSize=4",
  ])("重复单值键 %s", (value) =>
    expect(() => grouped("?" + value)).toThrow(BadRequestException),
  );
  it.each(["", "0", "51", "1.1", "9007199254740992"])(
    "非法 pageSize %s",
    (value) => expect(() => grouped("?pageSize=" + value)).toThrow(),
  );
  it("显式空 status 与非法 status 失败", () => {
    expect(() => grouped("?status=")).toThrow(BadRequestException);
    expect(() => grouped("?status=bad")).toThrow(BadRequestException);
  });
  it.each([1, 50])("pageSize %s 可用", (value) =>
    expect(grouped("?pageSize=" + value).pageSize).toBe(value),
  );
});
