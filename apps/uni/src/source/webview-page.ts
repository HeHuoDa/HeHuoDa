import { createSourceActions, type SourceResult } from "./actions.ts";
import {
  guardWebViewNavigation,
  resolveSystemBrowserUrl,
  resolveWebViewUrl,
} from "./webview-guard.ts";

/**
 * 官方来源直达页的状态机（#220 契约 3）。
 *
 * 纯逻辑集中在这里，页面只做平台调用（`plus.runtime.openURL`、`plus.webview`、
 * 剪贴板、原生导航栏菜单），因此 Node 单测能覆盖全部回退分支。
 *
 * 三种展示形态：
 * - `panel`：H5、地址非法、加载失败（`@error`）或用户主动退出内置页；
 * - `webview`：Android 上地址复核通过后挂载全屏 `<web-view>`；
 * - 复制与系统浏览器入口在两种形态下都保持可用（逃生回退）。
 */

export type SourcePageMode = "panel" | "webview";

export interface SourcePageState {
  /** 当前地址（未通过复核时为空串）。 */
  url: string;
  title: string;
  /** 路由参数里的地址无效：直接展示复制/手动复制回退。 */
  invalid: boolean;
  mode: SourcePageMode;
  /** 上一次被拦截的子跳转或失败说明；成功动作后清空。 */
  notice: string;
  /** 复制动作反馈。 */
  copied: SourceResult | null;
  /** 系统浏览器打开在途，避免重复点击。 */
  opening: boolean;
  /** 复制在途。 */
  copying: boolean;
}

export function initialSourcePageState(): SourcePageState {
  return {
    url: "",
    title: "官方原文",
    invalid: false,
    mode: "panel",
    notice: "",
    copied: null,
    opening: false,
    copying: false,
  };
}

export const INVALID_URL_NOTICE =
  "来源地址无效，无法在应用内打开；可复制后在浏览器中核对原文。";
export const LOAD_FAILED_NOTICE =
  "原文页面加载失败，已退出应用内浏览。可复制链接或使用系统浏览器打开。";
export const OPEN_BROWSER_FAILED_NOTICE =
  "未能打开系统浏览器，请复制链接后手动粘贴访问。";

export interface SourcePagePorts {
  /** 是否允许挂载内置 web-view（Android APP 为 true，H5 恒为 false）。 */
  allowWebView: boolean;
  writeClipboard(url: string): Promise<void>;
  /** 用系统浏览器打开；返回是否成功发出。 */
  openInBrowser(url: string): Promise<boolean>;
}

export interface SourcePageOptions {
  /** 路由参数原文（不可信）。 */
  url?: unknown;
  title?: unknown;
}

export function createSourcePage(
  state: SourcePageState,
  ports: SourcePagePorts,
) {
  // 复制路径与挂载路径共用同一套公开 HTTPS 判定；
  // `createSourceActions` 的 accept 契约要求返回带 `url` 的对象。
  const accept = (value: unknown) => {
    const url = resolveWebViewUrl(value);
    return url ? { url } : null;
  };
  const actions = createSourceActions(
    { writeClipboard: ports.writeClipboard },
    accept,
  );

  /** 载入路由参数：地址必须重新复核，标题只接受非空字符串。 */
  function load(options: SourcePageOptions = {}) {
    const url = resolveWebViewUrl(options.url);
    state.url = url ?? "";
    state.invalid = url === null;
    state.title =
      typeof options.title === "string" && options.title
        ? options.title
        : "官方原文";
    state.notice = state.invalid ? INVALID_URL_NOTICE : "";
    state.copied = null;
    state.opening = false;
    state.copying = false;
    // 内置 web-view 只在地址复核通过且平台允许时挂载。
    state.mode = url && ports.allowWebView ? "webview" : "panel";
  }

  /** `<web-view>` 加载失败：立即卸载并回退到复制面板。 */
  function fail() {
    state.mode = "panel";
    state.notice = LOAD_FAILED_NOTICE;
    state.copied = null;
  }

  /** 用户主动退出内置页（顶栏返回或菜单），回到复制面板但不报错。 */
  function exitWebView(message = "") {
    state.mode = "panel";
    state.notice = message;
  }

  /** 重新尝试挂载（仅在地址仍有效时）。 */
  function retry() {
    if (!state.url || !ports.allowWebView) return;
    state.mode = "webview";
    state.notice = "";
  }

  /** 子跳转守卫：`overrideUrlLoading` 用它决定是否放行。 */
  function guardNavigation(target: unknown): "allow" | "block" {
    const result = guardWebViewNavigation(target);
    if (!result.allow) state.notice = result.message;
    return result.allow ? "allow" : "block";
  }

  async function copy() {
    if (state.copying) return;
    state.copying = true;
    state.copied = null;
    try {
      state.copied = await actions.copy(state.url);
    } finally {
      state.copying = false;
    }
  }

  /** 系统浏览器打开：调用前再复核一次，避免重定向或外部注入的地址逃逸。 */
  async function openInBrowser() {
    if (state.opening) return;
    const target = resolveSystemBrowserUrl(state.url);
    if (!target) {
      state.notice = INVALID_URL_NOTICE;
      return;
    }
    state.opening = true;
    state.notice = "";
    state.copied = null;
    try {
      const ok = await ports.openInBrowser(target);
      if (!ok) state.notice = OPEN_BROWSER_FAILED_NOTICE;
    } catch {
      state.notice = OPEN_BROWSER_FAILED_NOTICE;
    } finally {
      state.opening = false;
    }
  }

  return {
    load,
    fail,
    exitWebView,
    retry,
    guardNavigation,
    copy,
    openInBrowser,
    /** 内置页是否正在展示（硬件返回键据此优先网页后退）。 */
    webViewActive: () => state.mode === "webview",
  };
}
