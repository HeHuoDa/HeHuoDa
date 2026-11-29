import { resolvePublicSourceUrl } from "./public-url.ts";

/**
 * Android 内置 `<web-view>` 的地址与子跳转守卫（#220 契约 3）。
 *
 * 纯函数集中在这里，`pages/source/index.vue` 只做状态与平台调用：
 * - 挂载前用 `resolvePublicSourceUrl` 复核（仅公开 `https://`、无凭据、无非默认端口）；
 * - `overrideUrlLoading` 拦截非 `https://` 的子跳转（`http://` 降级、
 *   `file://`／`content://`／`intent://`／`javascript:` 等自定义 Scheme），
 *   引导用户改用右上角「在系统浏览器中打开」；
 * - `plus.runtime.openURL` 之前再校验一次，防止二次伪造或重定向后的地址逃逸。
 *
 * 不注入 `@message` 业务桥接：内置页只是浏览官方原文，不向页面暴露应用能力。
 */

/** 允许在应用内加载的地址（挂载 web-view 前判定）。 */
export function resolveWebViewUrl(value: unknown): string | null {
  const source = resolvePublicSourceUrl(value);
  return source ? source.url : null;
}

/** 系统浏览器打开前的二次校验，返回可直接交给 `plus.runtime.openURL` 的地址。 */
export function resolveSystemBrowserUrl(value: unknown): string | null {
  return resolveWebViewUrl(value);
}

/**
 * 判断子跳转是否留在应用内。
 *
 * 只接受解析后协议为 `https:` 且带主机的地址；相对地址（`about:blank`、
 * 空串、`#hash`）视为同页锚点，不触发拦截提示。
 */
export function isInAppNavigable(target: unknown): boolean {
  if (typeof target !== "string") return false;
  const value = target.trim();
  // 同页锚点与空白由 web-view 自己处理，不属于跨协议跳转。
  if (!value || value.startsWith("#") || value === "about:blank") return true;
  // 明确的自定义 Scheme / 本地文件 / 明文 HTTP 一律不放行。
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1]?.toLowerCase();
  if (!scheme) return false;
  if (scheme !== "https") return false;
  return resolvePublicSourceUrl(value) !== null;
}

export interface WebViewGuardResult {
  /** 允许继续加载。 */
  allow: boolean;
  /** 被拦截时给用户的可执行提示。 */
  message: string;
}

export const BLOCKED_SCHEME_MESSAGE =
  "该链接不是 https 官方地址，已阻止在应用内打开。请使用右上角「在系统浏览器中打开」。";

/** `overrideUrlLoading` 的统一判定与提示。 */
export function guardWebViewNavigation(target: unknown): WebViewGuardResult {
  return isInAppNavigable(target)
    ? { allow: true, message: "" }
    : { allow: false, message: BLOCKED_SCHEME_MESSAGE };
}
