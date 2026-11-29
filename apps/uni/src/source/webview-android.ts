/**
 * Android 内置 `<web-view>` 的原生能力端口（#220 契约 3）。
 *
 * 只在 `#ifdef APP-PLUS` 分支导入，负责三件原生事：
 * 1. `plus.runtime.openURL` 打开系统浏览器；
 * 2. 取当前页 web-view 的子 Webview 对象，用于 `canBack()` 网页后退；
 * 3. 通过 `overrideUrlLoading` 拦截非 `https://` 子跳转。
 *
 * 这些调用的真实回调签名与 ROM 行为必须在真机上验证（见 ADR 0012 与 #226），
 * 因此这里只做最小封装，判定逻辑全部在 `source/webview-guard.ts` 的纯函数里。
 */

export interface AndroidWebViewPorts {
  openUrl(url: string): Promise<boolean>;
  /** 子 WebView 是否可以网页后退。 */
  canGoBack(): boolean;
  goBack(): void;
  /**
   * 注册子跳转拦截；返回取消函数。
   * `allow` 决定是否放行，返回 false 表示阻止该次跳转。
   */
  intercept(allow: (target: string) => boolean): () => void;
}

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

export function createAndroidWebViewPorts(): AndroidWebViewPorts {
  return {
    openUrl(url) {
      return new Promise<boolean>((resolve) => {
        if (typeof plus === "undefined" || !plus.runtime) {
          resolve(false);
          return;
        }
        try {
          // openURL 无回调，异常才是失败信号。
          plus.runtime.openURL(url, () => resolve(false));
          resolve(true);
        } catch {
          resolve(false);
        }
      });
    },
    canGoBack() {
      const view = childWebview();
      if (!view) return false;
      // canBack 是异步回调接口，这里同步占位并由 goBack 决定实际动作：
      // 与原生返回键配合时，先假设可后退，失败由调用方关闭页面。
      let canBack = false;
      try {
        view.canBack((event: { canBack?: boolean }) => {
          canBack = event?.canBack === true;
        });
      } catch {
        return false;
      }
      return canBack;
    },
    goBack() {
      try {
        childWebview()?.back();
      } catch {
        /* 无历史时不抛给页面，由调用方回退到关闭页面 */
      }
    },
    intercept(allow) {
      const view = childWebview();
      if (!view) return () => {};
      try {
        view.overrideUrlLoading({ mode: "reject", match: ".*" }, (event) => {
          const url = (event as { url?: unknown })?.url;
          // 返回 false 阻止本次跳转，由页面提示改用系统浏览器。
          return typeof url === "string" ? allow(url) : true;
        });
      } catch {
        return () => {};
      }
      return () => {
        try {
          view.overrideUrlLoading({ mode: "allow", match: ".*" });
        } catch {
          /* 恢复失败不影响页面关闭 */
        }
      };
    },
  };
}
