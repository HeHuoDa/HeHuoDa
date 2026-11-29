import {
  createAndroidBackHandler,
  isTitleBarBack,
  type BackPorts,
  type BackPressSource,
} from "./android-back.ts";
import { dialogStack } from "./dialog-stack.ts";
import { backOrHome, goBack, openTab } from "./navigate.ts";

/**
 * 页面级 Android 硬件返回键接入。
 *
 * 优先级与放弃条件由 `navigation/android-back.ts` 的纯函数决定，这里只负责
 * 把平台能力接上：`getCurrentPages()` 取 route 与栈深，
 * `uni.navigateBack` / `openTab` 执行动作。
 *
 * 页面生命周期钩子由调用方传入（`useAndroidBack(onBackPress)`）：
 * 页面 SFC 直接导入 `@dcloudio/uni-app` 的 `onBackPress` 注册，
 * 这样平台依赖只出现在页面入口，composable 本身保持可被 Node 单测直接导入。
 *
 * H5 上 `onBackPress` 不会触发，注册本身无副作用；
 * 浏览器返回仍由 `navigation/h5-router.ts` 处理。
 */

function currentRoute(): string {
  try {
    const pages = getCurrentPages();
    return pages[pages.length - 1]?.route ?? "";
  } catch {
    return "";
  }
}

function currentStackDepth(): number {
  try {
    return getCurrentPages().length;
  } catch {
    return 1;
  }
}

/**
 * `onBackPress` 钩子的实参形状（来自 `@dcloudio/uni-app` 的 `Page.BackPressOption`）。
 *
 * `from` 用来区分来源：
 * - `"backbutton"`：Android 物理返回键 / 手势返回；
 * - `"navigateBack"`：原生导航栏左上角返回箭头。
 *
 * 两者语义不同：顶栏返回箭头是用户明确要求“退出这一页”，必须直接关页，
 * 不能拿去做网页后退（否则点了顶栏箭头却停在网页内一步，像没生效）。
 */
export type BackPressOptions = BackPressSource;

/** 注册回调形状：与 uni-app 的 `onBackPress` 一致，透传来源信息。 */
export type BackHookRegister = (
  hook: (options?: BackPressOptions) => boolean,
) => void;

export interface AndroidBackOptions extends Partial<BackPorts> {
  /**
   * 四级优先级之前的额外处理（内置 `<web-view>` 页用）。
   * 返回 true 表示已消费本次返回，false 继续走四级判断。
   */
  before?: (options: BackPressOptions | undefined) => boolean;
}

export { isTitleBarBack };

/**
 * 注册当前页面的返回键处理，并返回处理函数。
 *
 * 正常路径由 uni-app 的 `onBackPress` 自动触发；返回值便于页面在特殊时序
 * 显式调用（例如内置 `<web-view>` 加载失败后的受控关闭）。
 */
export function useAndroidBack(
  register: BackHookRegister,
  options: AndroidBackOptions = {},
): (options?: BackPressOptions) => boolean {
  const handle = createAndroidBackHandler(
    {
      route: options.route ?? currentRoute,
      stackDepth: options.stackDepth ?? currentStackDepth,
      hasDialog: options.hasDialog ?? (() => dialogStack.has()),
      closeDialog: options.closeDialog ?? (() => dialogStack.closeTop()),
      navigateBack: options.navigateBack ?? (() => goBack(1)),
      backOrHome: options.backOrHome ?? backOrHome,
      switchHomeTab: options.switchHomeTab ?? (() => openTab("home")),
      notify:
        options.notify ??
        ((message) => {
          uni.showToast({ title: message, icon: "none", duration: 2000 });
        }),
      now: options.now ?? Date.now,
      dialogStack: options.dialogStack,
    },
    options.before
      ? (backOptions) => options.before?.(backOptions) ?? false
      : undefined,
  );
  // 返回 true = 拦截系统返回；false = 放行原生行为（栈回退或退回桌面）。
  register((backOptions) => handle(backOptions));
  return handle;
}
