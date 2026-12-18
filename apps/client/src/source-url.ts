/**
 * 公开原文地址校验（ADR 0011 第 2 节）。
 *
 * `parseSourceUrl` 仅做保守语法解析，不可单独作为放行依据；
 * 所有展示、复制、外开与阅读器入口必须通过 `resolvePublicSourceUrl` 或 `resolveNextSourceUrl`。
 */
export interface SourceUrl {
  url: string;
  protocol: string;
  hostname: string;
  port: string;
  suffix: string;
}

const RESERVED_SUFFIXES = [
  ".internal",
  ".intranet",
  ".lan",
  ".local",
  ".localhost",
  ".localdomain",
  ".home",
  ".corp",
  ".private",
  ".test",
  ".invalid",
  ".example",
  ".onion",
  ".arpa",
];

const RESERVED_HOSTS = new Set([
  "localhost",
  "local",
  "home.arpa",
  "ip6-localhost",
  "ip6-loopback",
  "broadcasthost",
]);

const LOOPBACK_AND_PRIVATE = [
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^0\./,
];

const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NUMERIC_LABEL = /^(?:0x[0-9a-f]+|0[0-7]*|\d+)$/i;
const MAX_REDIRECT_HOPS = 10;

function hasForbiddenChars(value: string): boolean {
  if (!value || value.length > 2000) return true;
  if (value !== value.trim() || /[\s\\<>"`]/u.test(value)) return true;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  try {
    decodeURI(value);
  } catch {
    return true;
  }
  return false;
}

/** 仅作保守语法解析；不可单独作为打开或放行依据。 */
export function parseSourceUrl(value: unknown): SourceUrl | null {
  if (typeof value !== "string" || hasForbiddenChars(value)) return null;
  const match = /^(https?):\/\/([^/?#]+)([/?#].*)?$/i.exec(value);
  if (!match) return null;
  const authority = /^([a-z\d.-]+)(?::([0-9]{1,5}))?$/i.exec(match[2]);
  if (!authority) return null;
  const hostname = authority[1].toLowerCase();
  const labels = hostname.split(".");
  if (
    hostname.length > 253 ||
    labels.length < 2 ||
    !/^[a-z][a-z\d-]*$/i.test(labels[labels.length - 1]) ||
    labels.some((label) => !HOST_LABEL.test(label))
  ) {
    return null;
  }
  const port = authority[2] || "";
  if (port && (Number(port) < 1 || Number(port) > 65535)) return null;
  return {
    url: value,
    protocol: match[1].toLowerCase(),
    hostname,
    port,
    suffix: match[3] || "",
  };
}

function dnsHostOk(hostname: string): boolean {
  if (!hostname || RESERVED_HOSTS.has(hostname)) return false;
  if (hostname.startsWith("[") || /^\d+(?:\.\d+){0,3}$/.test(hostname)) {
    return false;
  }
  if (LOOPBACK_AND_PRIVATE.some((pattern) => pattern.test(hostname))) {
    return false;
  }
  const labels = hostname.split(".");
  if (labels.length < 2) return false;
  if (!labels.every((label) => HOST_LABEL.test(label))) return false;
  if (labels.every((label) => NUMERIC_LABEL.test(label))) return false;
  const top = labels[labels.length - 1]!;
  if (top.length < 2 || NUMERIC_LABEL.test(top)) return false;
  return !RESERVED_SUFFIXES.some(
    (suffix) => hostname.endsWith(suffix) || hostname === suffix.slice(1),
  );
}

/** 首跳与公开原文统一判据：必须为绝对公开 HTTPS、无凭据、无非默认端口。 */
export function resolvePublicSourceUrl(value: unknown): SourceUrl | null {
  if (typeof value !== "string" || hasForbiddenChars(value)) return null;
  if (!/^https:\/\/[^/?#]/i.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.port && url.port !== "443") return null;
  if (!dnsHostOk(url.hostname)) return null;
  const path = `${url.pathname}${url.search}${url.hash}`;
  return {
    url: value,
    protocol: "https",
    hostname: url.hostname,
    port: url.port,
    suffix: path === "/" ? "" : path,
  };
}

export type NextSourceResult =
  | { ok: true; url: string; source: SourceUrl }
  | {
      ok: false;
      reason: "invalid-base" | "invalid-target" | "blocked" | "redirect-loop";
      message: string;
    };

/**
 * 后续跳转与重定向统一解析：
 * 基于已通过校验的当前页解析相对路径/查询串（如 `?page=2` 保留当前文件名），
 * 完成解析后再次执行完整公开 HTTPS 校验并检测重定向循环。
 */
export function resolveNextSourceUrl(
  currentUrl: unknown,
  target: unknown,
  redirectChain?: ReadonlySet<string>,
): NextSourceResult {
  const base = resolvePublicSourceUrl(currentUrl);
  if (!base) {
    return {
      ok: false,
      reason: "invalid-base",
      message: "当前页面来源地址无效。",
    };
  }
  if (typeof target !== "string" || hasForbiddenChars(target)) {
    return {
      ok: false,
      reason: "invalid-target",
      message: "目标链接格式无效，已阻止打开。",
    };
  }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(target)?.[1]?.toLowerCase();
  if (scheme && (scheme !== "https" || !/^https:\/\//i.test(target))) {
    return {
      ok: false,
      reason: "blocked",
      message: "该链接不是 https 官方地址，已阻止在应用内打开。",
    };
  }
  if (target.startsWith("///")) {
    return {
      ok: false,
      reason: "invalid-target",
      message: "目标链接格式无效，已阻止打开。",
    };
  }
  let resolvedUrl: string;
  try {
    resolvedUrl = new URL(target, base.url).href;
  } catch {
    return {
      ok: false,
      reason: "invalid-target",
      message: "目标链接解析失败，已阻止打开。",
    };
  }
  const validated = resolvePublicSourceUrl(resolvedUrl);
  if (!validated) {
    return {
      ok: false,
      reason: "blocked",
      message: "目标地址不符合公开 HTTPS 安全规则，已阻止打开。",
    };
  }
  if (
    redirectChain &&
    (redirectChain.has(validated.url) ||
      redirectChain.size >= MAX_REDIRECT_HOPS)
  ) {
    return {
      ok: false,
      reason: "redirect-loop",
      message: "页面重定向次数过多或存在循环，已停止加载。",
    };
  }
  return { ok: true, url: validated.url, source: validated };
}

/** 仅对外层路由参数解码一次，保留合法 URL 内部的百分号转义。 */
export function decodeSourceRouteParam(raw: unknown): string {
  if (typeof raw !== "string") return "";
  if (/^https%3a%2f%2f/i.test(raw)) {
    try {
      return decodeURIComponent(raw);
    } catch {
      return "";
    }
  }
  return raw;
}
