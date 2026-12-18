import { expect, it } from "vitest";
import { previewBase } from "../preview-base";

it("未配置时不选择默认服务器，显式地址必须是独立 HTTPS 接口前缀", () => {
  expect(previewBase(undefined)).toBe("");
  expect(previewBase("https://test.example.org/api/v1/")).toBe(
    "https://test.example.org/api/v1",
  );
  for (const value of [
    "http://test.example.org/api/v1",
    "https://name@test.example.org/api/v1",
    "https://test.example.org/api/v1?x=1",
    "https://test.example.org/api/v1#x",
    "https://test.example.org/",
    "https://test.example.org/api/v1/other",
  ])
    expect(() => previewBase(value)).toThrow();
});
