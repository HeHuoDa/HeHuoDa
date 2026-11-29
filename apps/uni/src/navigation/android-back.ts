/**
 * Android 硬件返回键协调（ADR 0011 §5 与 #220 契约 2）。
 *
 * 纯逻辑都在这里，页面通过 `navigation/use-android-back.ts` 接入
 * `onBackPress`。返回优先级固定为四级：
 *
 * 1. 有打开的 `FormDialog`：先关闭弹窗（`saving` 期间阻止误关）；
 * 2. 普通子页：交回原生返回（栈深只有 1 时回落 `backOrHome()`）；
 * 3. 非首页主 Tab（找队友 / 我的）：切回首页 Tab；
 * 4. 首页主 Tab：2 秒内二次返回提示「再按一次退出应用」，
 *    第二次放行系统退回桌面（不调用任何杀进程 API）。
 *
 * 内置 `<web-view>` 的页面（`pages/source/index`）在四级之前额外插一层
 * 网页后退，由页面通过 `before` 注入，见 `navigation/use-android-back.ts`。
 */
import { dialogStack, type DialogStack } from "./dialog-stack.ts";

/** 主 Tab 路由（与 `navigation/routes.ts` 的 tabRoutes 一致）。 */
export const TAB_ROUTES = [
  "pages/index/index",
  "pages/teams/index",
  "pages/profile/index",
] as const;
export const HOME_ROUTE = "pages/index/index";

/** 双击返回退出的窗口；与 Android 原生交互一致的两秒。 */
export const EXIT_WINDOW_MS = 2000;
export const EXIT_HINT = "再按一次退出应用";

export interface BackPressOptions {
  /** 当前页面的 route（不含前导斜杠），用于判定是否为主 Tab。 */
  route: string;
  /** 页面栈深度；取自 `getCurrentPages().length`。 */
  stackDepth: number;
  /** 当前页面是否打开了 FormDialog（弹窗栈非空）。 */
  hasDialog: boolean;
  now?: number;
}

/**
 * `onBackPress` 携带的来源信息。
 *
 * `from === "navigateBack"` 表示用户点了原生导航栏左上角返回箭头，
 * 这是明确的“退出本页”意图，页面不得拿去做网页后退。
 */
export interface BackPressSource {
  from?: string;
}

/**
 * 顶栏返回箭头：用户明确要退出当前页。
 *
 * `onBackPress` 的 `from === "navigateBack"` 表示点击了原生导航栏左上角箭头，
 * 与物理返回键/手势（`"backbutton"`）语义不同——前者不得用于网页后退。
 */
export function isTitleBarBack(source: BackPressSource | undefined): boolean {
  return source?.from === "navigateBack";
}

export type BackAction =
  /** 关闭最上层弹窗；事件继续被消费。 */
  | { kind: "close-dialog" }
  /** 弹窗正在保存：阻止关闭，也不再继续优先级。 */
  | { kind: "blocked-by-saving" }
  /** 普通子页交回原生栈回退。 */
  | { kind: "navigate-back" }
  /** 异常栈深（只有当前页）：回落 backOrHome()。 */
  | { kind: "back-or-home" }
  /** 非首页主 Tab：切回首页 Tab。 */
  | { kind: "switch-home-tab" }
  /** 首页主 Tab 第一次返回：提示再按一次。 */
  | { kind: "confirm-exit" }
  /** 首页主 Tab 第二次返回：放行系统退回桌面。 */
  | { kind: "exit" };

/** 决定一次返回键的处理动作；纯函数，便于逐级断言优先级。 */
export function resolveBackAction(
  options: BackPressOptions,
  lastExitAt: number | null = null,
  stack: DialogStack = dialogStack,
): BackAction {
  if (options.hasDialog) {
    const top = stack.top();
    if (top?.saving()) return { kind: "blocked-by-saving" };
    return { kind: "close-dialog" };
  }
  const isTab = (TAB_ROUTES as readonly string[]).includes(options.route);
  if (!isTab) {
    // 普通子页：栈深正常时交回原生返回，异常栈深回落 backOrHome()。
    return options.stackDepth > 1
      ? { kind: "navigate-back" }
      : { kind: "back-or-home" };
  }
  if (options.route !== HOME_ROUTE) return { kind: "switch-home-tab" };
  const now = options.now ?? Date.now();
  if (lastExitAt !== null && now - lastExitAt < EXIT_WINDOW_MS)
    return { kind: "exit" };
  return { kind: "confirm-exit" };
}

/** 页面级返回键依赖的平台动作；抽成端口后 Node 单测可覆盖全部四级分支。 */
export interface BackPorts {
  /** 当前页面 route（不含前导斜杠）。 */
  route(): string;
  stackDepth(): number;
  /** 弹窗栈是否非空。 */
  hasDialog(): boolean;
  /** 关闭最上层弹窗。 */
  closeDialog(): "closed" | "blocked" | "empty";
  navigateBack(): void;
  backOrHome(): void;
  switchHomeTab(): void;
  notify(message: string): void;
  now(): number;
  dialogStack?: DialogStack;
}

/**
 * 生成 `onBackPress` 的处理函数。
 *
 * 返回 `true` 表示事件已被应用消费（不再执行原生默认行为）；
 * 返回 `false` 表示放行——普通子页交回原生栈，首页 Tab 让系统退回桌面。
 *
 * `before` 在四级优先级之前运行：内置 `<web-view>` 页面用它先尝试网页后退，
 * 返回 true 表示已消费，false 继续走四级判断。`before` 会收到 `onBackPress`
 * 的原始实参，从而区分顶栏返回箭头（`from === "navigateBack"`）与物理返回键。
 */
export function createAndroidBackHandler(
  ports: BackPorts,
  before?: (options: BackPressSource | undefined) => boolean,
): (options?: BackPressSource) => boolean {
  let lastExitAt: number | null = null;
  return function handleBackPress(options?: BackPressSource): boolean {
    if (before?.(options)) return true;
    const action = resolveBackAction(
      {
        route: ports.route(),
        stackDepth: ports.stackDepth(),
        hasDialog: ports.hasDialog(),
        now: ports.now(),
      },
      lastExitAt,
      ports.dialogStack ?? dialogStack,
    );
    switch (action.kind) {
      case "blocked-by-saving":
        // 保存中：拦下返回键，什么都不做，让用户看到结果再决定。
        return true;
      case "close-dialog":
        ports.closeDialog();
        return true;
      case "back-or-home":
        // 异常栈深（只有当前页）：显式回落首页，避免停在空白页。
        ports.backOrHome();
        return true;
      case "navigate-back":
        // 交回原生栈，保持系统返回动画与手势一致性。
        return false;
      case "switch-home-tab":
        ports.switchHomeTab();
        return true;
      case "confirm-exit":
        lastExitAt = ports.now();
        ports.notify(EXIT_HINT);
        return true;
      case "exit":
        // 放行系统退回桌面；应用进程与内存会话保持不变。
        return false;
    }
  };
}
