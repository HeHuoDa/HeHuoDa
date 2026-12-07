/**
 * 底部安全区（ADR 0011 §5 与 #220 契约 2）。
 *
 * 原生导航栏与原生 `tabBar` 保留（不切 `navigationStyle: "custom"`），但页面内
 * 固定定位的弹层操作区与页面底部留白仍会被 Android 手势栏遮挡。App-Plus 的
 * webview 对 `env(safe-area-inset-bottom)` 支持不可靠，因此：
 *
 * - 用 `uni.getWindowInfo().safeAreaInsets.bottom` 取系统安全区；
 * - 与 CSS `env()` 兜底值取较大者，写入 `--hhr-safe-bottom` / `--hhr-dialog-safe-bottom`；
 * - 样式里以 `var(--hhr-safe-bottom, env(safe-area-inset-bottom, 0px))` 消费，
 *   变量未注入时仍有 CSS 兜底，H5 行为不变。
 *
 * 取值与合并都是纯函数（Node `test:unit` 覆盖），平台读取集中在
 * `readSafeAreaBottom()` 与 `refreshSafeAreaBottom()`；真机安全区实测归 #226。
 */
import { computed, ref } from "vue";

/** 页面顶部安全区变量（用于 custom 导航页避让状态栏与刘海屏）。 */
export const SAFE_TOP_VAR = "--hhr-safe-top";
/** 页面底部留白变量（挂在页面根节点上）。 */
export const SAFE_BOTTOM_VAR = "--hhr-safe-bottom";
/** 弹层操作区变量（页面根节点注入，fixed 弹层通过继承取到）。 */
export const DIALOG_SAFE_BOTTOM_VAR = "--hhr-dialog-safe-bottom";

/**
 * 从 `getWindowInfo()` 结果取顶部安全区（优先 safeAreaInsets.top，回退 statusBarHeight）。
 */
export function safeAreaTopOf(info: unknown): number {
  const data = info as {
    safeAreaInsets?: { top?: unknown };
    statusBarHeight?: unknown;
  } | null;
  const inset = data?.safeAreaInsets?.top;
  if (typeof inset === "number" && Number.isFinite(inset) && inset > 0) {
    return inset;
  }
  const bar = data?.statusBarHeight;
  return typeof bar === "number" && Number.isFinite(bar) && bar > 0 ? bar : 0;
}

/**
 * 从 `getWindowInfo()` 结果取底部安全区。
 *
 * 缺失、负数、非有限值一律按 0 处理：宁可少留白，也不把内容顶出可视区。
 */
export function safeAreaBottomOf(info: unknown): number {
  const value = (info as { safeAreaInsets?: { bottom?: unknown } } | null)
    ?.safeAreaInsets?.bottom;
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : 0;
}

/** 与 CSS `env()` 兜底值取较大者；两侧都没有时返回 0。 */
export function mergeSafeAreaBottom(
  systemBottom: number,
  cssBottom = 0,
): number {
  const candidates = [systemBottom, cssBottom].filter(
    (value) => Number.isFinite(value) && value > 0,
  );
  return candidates.length ? Math.max(...candidates) : 0;
}

/**
 * 生成注入样式；没有实际安全区时返回空串，
 * 这样页面样式里的 `env(safe-area-inset-bottom, 0px)` 兜底继续生效。
 */
export function safeAreaStyle(bottom: number, top = 0): string {
  const safeBottom = mergeSafeAreaBottom(bottom);
  const safeTop = mergeSafeAreaBottom(top);
  let result = "";
  if (safeBottom > 0) {
    result += `${SAFE_BOTTOM_VAR}: ${safeBottom}px;${DIALOG_SAFE_BOTTOM_VAR}: ${safeBottom}px;`;
  }
  if (safeTop > 0) {
    result += `${SAFE_TOP_VAR}: ${safeTop}px;`;
  }
  return result;
}

/** 平台读数：只有 App-Plus 有系统安全区，H5 交给 CSS `env()`。 */
export function readSafeAreaTop(): number {
  // #ifdef APP-PLUS
  try {
    return safeAreaTopOf(uni.getWindowInfo());
  } catch {
    return 0;
  }
  // #endif
  // #ifndef APP-PLUS
  return 0;
  // #endif
}

/** 平台读数：只有 App-Plus 有系统安全区，H5 交给 CSS `env()`。 */
export function readSafeAreaBottom(): number {
  // #ifdef APP-PLUS
  try {
    return safeAreaBottomOf(uni.getWindowInfo());
  } catch {
    // 取不到窗口信息时退回 0，保留 CSS env() 兜底。
    return 0;
  }
  // #endif
  // #ifndef APP-PLUS
  return 0;
  // #endif
}

/** 最近一次读数；App.vue 在启动、回前台与窗口变化时刷新。 */
const cachedBottom = ref(0);
const cachedTop = ref(0);

export function refreshSafeAreaBottom(): number {
  cachedBottom.value = readSafeAreaBottom();
  cachedTop.value = readSafeAreaTop();
  return cachedBottom.value;
}

export function currentSafeAreaBottom(): number {
  return cachedBottom.value;
}

/**
 * 页面根节点使用的样式。
 *
 * 页面只需把返回值绑到根 `view` 的 `:style`，`--hhr-*` 变量就会被子元素、
 * 包括 fixed 弹层继承。调用时先刷新一次读数，回前台与窗口变化由 App.vue 负责。
 */
export function useSafeAreaStyle() {
  refreshSafeAreaBottom();
  return computed(() => safeAreaStyle(cachedBottom.value, cachedTop.value));
}

/** 最近一次注入的样式串，供测试与诊断读取。 */
export function safeAreaStyleText(): string {
  return safeAreaStyle(cachedBottom.value, cachedTop.value);
}
