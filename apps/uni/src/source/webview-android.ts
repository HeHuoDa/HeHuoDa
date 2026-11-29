/**
 * Android 内置 `<web-view>` 的原生能力端口（#220 契约 3）。
 *
 * 只在 `#ifdef APP-PLUS` 分支导入，负责三件原生事：
 * 1. `plus.runtime.openURL` 打开系统浏览器；
 * 2. 取当前页 web-view 的子 Webview 对象，用异步 `canBack()` 查询网页历史；
 * 3. 通过 `overrideUrlLoading` 拦截非 `https://` 子跳转。
 *
 * 两个容易写错的原生契约（见 `@dcloudio/types/html5plus/plus.d.ts`）：
 * - `canBack(queryCallback)` 是**异步回调**接口，同步读返回值恒为 `false`，
 *   因此必须把结果交给回调；
 * - `overrideUrlLoading` **不看回调返回值**，是否放行完全由 `mode` + `match`
 *   决定。要“只放行 https”，必须用 `mode: "allow"` + `match: "^https://"`，
 *   让不匹配的跳转被原生层拦下并触发回调；`mode: "reject", match: ".*"` 会
 *   把所有跳转（含合法 https 子页）全部拦死。
 *
 * 真实回调签名与各 ROM 行为仍必须在真机上验证（ADR 0012、#226）。
 */

export interface AndroidWebViewPorts {
  openUrl(url: string): Promise<boolean>;
  /**
   * 异步查询子 WebView 是否能网页后退。
   * 回调收到 `true` 才能后退，否则应关闭页面。
   */
  canGoBack(callback: (canBack: boolean) => void): void;
  goBack(): void;
  /**
   * 注册子跳转拦截：只有匹配 `^https://` 的地址继续加载，
   * 其余（`http:`、`file:`、`content:`、`intent:`、`javascript:` 等）
   * 由原生层拦下并回调 `blocked`。
   *
   * 返回取消函数以恢复“不拦截”的默认行为；子 Webview 尚未创建时
   * 返回 `null`，调用方据此决定稍后重试。
   */
  intercept(blocked: (target: string) => void): (() => void) | null;
}

/** 只放行 https 的拦截规则：不匹配即被原生层拦下并触发回调。 */
export const ALLOW_HTTPS_PATTERN = "^https://";

/** 当前页面里的子 Webview（内置 `<web-view>` 渲染在独立原生窗口）。 */
function childWebview(): PlusWebviewWebviewObject | null {
  if (typeof plus === "undefined" || !plus.webview) return null;
  try {
    const current = plus.webview.currentWebview();
    const children = current.children();
    // `<web-view>` 在 App-Plus 中作为子窗口追加；取最后一个作为内置页。
    return children.length ? (children[children.length - 1] ?? null) : null;
  } catch {
    return null;
  }
}

/** 从 `overrideUrlLoading` 的回调实参里取出被拦截的地址。 */
function blockedUrlOf(result: unknown): string | null {
  if (typeof result === "string") return result;
  const url = (result as { url?: unknown } | null)?.url;
  return typeof url === "string" ? url : null;
}

/**
 * 子 Webview 创建晚于 `<web-view>` 挂载：按固定轮次重试注册拦截。
 *
 * 放在端口层而不是页面里，是因为这纯属平台时序细节（`children()` 首帧为空），
 * 页面只关心“拦截是否已绑定”。返回的取消函数在最终放弃后仍可安全调用。
 */
export function interceptWithRetry(
  ports: AndroidWebViewPorts,
  blocked: (target: string) => void,
  options: { attempts?: number; intervalMs?: number } = {},
): () => void {
  const attempts = options.attempts ?? 8;
  const intervalMs = options.intervalMs ?? 120;
  let detach: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let cancelled = false;

  function attempt(remaining: number) {
    if (cancelled || detach) return;
    const registered = ports.intercept(blocked);
    if (registered) {
      detach = registered;
      return;
    }
    if (remaining <= 0) return;
    timer = setTimeout(() => {
      timer = null;
      attempt(remaining - 1);
    }, intervalMs);
  }
  attempt(attempts);

  return () => {
    cancelled = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    detach?.();
    detach = null;
  };
}

export function createAndroidWebViewPorts(): AndroidWebViewPorts {
  return {
    openUrl(url) {
      return new Promise<boolean>((resolve) => {
        if (typeof plus === "undefined" || !plus.runtime) {
          resolve(false);
          return;
        }
        try {
          // openURL 无成功回调，只有异常才是失败信号。
          plus.runtime.openURL(url, () => resolve(false));
          resolve(true);
        } catch {
          resolve(false);
        }
      });
    },
    canGoBack(callback) {
      const view = childWebview();
      if (!view) {
        callback(false);
        return;
      }
      try {
        // 异步接口：结果只能从回调里拿，不能同步读返回值。
        view.canBack((result: unknown) => {
          const canBack =
            typeof result === "boolean"
              ? result
              : (result as { canBack?: unknown } | null)?.canBack === true;
          callback(canBack);
        });
      } catch {
        callback(false);
      }
    },
    goBack() {
      try {
        childWebview()?.back();
      } catch {
        /* 无历史时不抛给页面，由调用方回退到关闭页面 */
      }
    },
    intercept(blocked) {
      const view = childWebview();
      // 子窗口还没创建：明确返回 null，让页面稍后重试而不是静默失效。
      if (!view) return null;
      try {
        // allow + ^https:// ：只有 https 继续加载，其余被原生层拦下并回调。
        view.overrideUrlLoading(
          {
            mode: "allow",
            match: ALLOW_HTTPS_PATTERN,
            effect: "instant",
            exclude: "none",
          },
          (result: unknown) => {
            const url = blockedUrlOf(result);
            if (url) blocked(url);
          },
        );
      } catch {
        return null;
      }
      return () => {
        try {
          // 取消拦截：恢复为“允许全部 URL 继续加载”。
          view.overrideUrlLoading({ mode: "allow", match: ".*" });
        } catch {
          /* 恢复失败不影响页面关闭 */
        }
      };
    },
  };
}
