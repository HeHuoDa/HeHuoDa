const ALLOWED_TARGETS: Record<string, string> = {
  home: "/home",
  "/": "/",
  "/home": "/home",
  profile: "/profile",
  "/profile": "/profile",
};

/**
 * 校验登录成功后的站内跳转目标。拒绝外链、协议头、协议相对路径和认证页死循环。
 */
export function resolveReturnTarget(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || value.length > 128) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("//")) {
    return null;
  }
  const cleanPath = value.split(/[?#]/, 1)[0];
  if (!cleanPath) return null;
  const normalized = cleanPath.startsWith("/")
    ? cleanPath
    : `/${cleanPath}`;
  if (normalized === "/login" || normalized === "/campus") {
    return null;
  }
  return ALLOWED_TARGETS[cleanPath] ?? ALLOWED_TARGETS[normalized] ?? null;
}
