export function previewBase(raw: string | undefined) {
  if (!raw) return "";
  const url = new URL(raw);
  const base = url.origin + "/api/v1";
  if (url.protocol !== "https:" || (raw !== base && raw !== base + "/")) {
    throw new Error("测试服务地址必须为 HTTPS 源加 /api/v1");
  }
  return base;
}
