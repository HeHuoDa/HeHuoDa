import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import {
  createAndroidBackHandler,
  EXIT_HINT,
  EXIT_WINDOW_MS,
  HOME_ROUTE,
  isTitleBarBack,
  resolveBackAction,
  TAB_ROUTES,
} from "../src/navigation/android-back.ts";
import {
  createDialogStack,
  dialogStack,
} from "../src/navigation/dialog-stack.ts";
import {
  mergeSafeAreaBottom,
  safeAreaBottomOf,
  safeAreaStyle,
  safeAreaTopOf,
  DIALOG_SAFE_BOTTOM_VAR,
  SAFE_BOTTOM_VAR,
  SAFE_TOP_VAR,
} from "../src/styles/safe-area.ts";

/**
 * Android 硬件返回键与安全区（#220 契约 2）。
 *
 * 返回键的优先级、弹窗 saving 防误关与安全区合并都是纯函数，
 * 这里逐级断言；真机的手势与系统返回行为仍归 #226。
 */

function ports(overrides = {}) {
  const calls = {
    closed: 0,
    navigated: 0,
    backOrHome: 0,
    home: 0,
    notices: [],
  };
  const platform = {
    calls,
    route: () => "pages/home/competition",
    stackDepth: () => 2,
    hasDialog: () => false,
    closeDialog() {
      calls.closed += 1;
      return "closed";
    },
    navigateBack() {
      calls.navigated += 1;
    },
    backOrHome() {
      calls.backOrHome += 1;
    },
    switchHomeTab() {
      calls.home += 1;
    },
    notify(message) {
      calls.notices.push(message);
    },
    now: () => 1000,
    ...overrides,
  };
  return platform;
}

test("第 1 级：FormDialog 打开时先关闭弹窗，保存中阻止误关", () => {
  const stack = createDialogStack();
  const closed = [];
  stack.register({
    id: "edit",
    close: () => closed.push("edit"),
    saving: () => false,
  });
  assert.equal(stack.has(), true);
  assert.equal(stack.closeTop(), "closed");
  assert.deepEqual(closed, ["edit"]);

  // saving 期间返回键必须被拦下，弹窗不关闭。
  stack.register({
    id: "apply",
    close: () => closed.push("apply"),
    saving: () => true,
  });
  assert.equal(stack.closeTop(), "blocked");
  assert.deepEqual(closed, ["edit"]);
  assert.equal(
    resolveBackAction(
      { route: HOME_ROUTE, stackDepth: 1, hasDialog: true },
      null,
      stack,
    ).kind,
    "blocked-by-saving",
  );

  // 注销后栈清空，返回键不再被弹窗消费。
  const dispose = stack.register({ id: "x", close() {}, saving: () => false });
  dispose();
  dispose();
  assert.equal(stack.top()?.id, "apply");
});

test("第 2 级：普通子页交回原生栈，栈深只有 1 时回落 backOrHome", () => {
  const platform = ports();
  const handler = createAndroidBackHandler(platform);
  assert.equal(handler(), false, "普通子页应放行原生返回");
  assert.equal(platform.calls.navigated, 0);
  assert.equal(platform.calls.backOrHome, 0);

  const single = ports({ stackDepth: () => 1 });
  const singleHandler = createAndroidBackHandler(single);
  assert.equal(singleHandler(), true);
  assert.equal(single.calls.backOrHome, 1);
});

test("第 3 级：非首页主 Tab 切回首页 Tab", () => {
  for (const route of TAB_ROUTES.filter((item) => item !== HOME_ROUTE)) {
    const platform = ports({ route: () => route, stackDepth: () => 1 });
    const handler = createAndroidBackHandler(platform);
    assert.equal(handler(), true, route);
    assert.equal(platform.calls.home, 1, route);
  }
});

test("第 4 级：首页 Tab 2 秒内二次返回提示并放行退到桌面", () => {
  let now = 10_000;
  const platform = ports({
    route: () => HOME_ROUTE,
    stackDepth: () => 1,
    now: () => now,
  });
  const handler = createAndroidBackHandler(platform);
  assert.equal(handler(), true, "第一次返回应被拦截并提示");
  assert.deepEqual(platform.calls.notices, [EXIT_HINT]);
  assert.equal(platform.calls.home, 0);

  now += EXIT_WINDOW_MS - 1;
  assert.equal(handler(), false, "窗口内第二次返回应放行退回桌面");
  assert.deepEqual(platform.calls.notices, [EXIT_HINT]);

  // 超过窗口后重新计时：先提示，再留一次放行机会。
  now += EXIT_WINDOW_MS + 1;
  assert.equal(handler(), true);
  assert.equal(platform.calls.notices.length, 2);
  now += 1;
  assert.equal(handler(), false);
});

test("弹窗优先级高于 Tab 与退到桌面：任何页面都先关弹窗", () => {
  for (const route of [...TAB_ROUTES, "pages/home/competition"]) {
    const stack = createDialogStack();
    stack.register({ id: "d", close() {}, saving: () => false });
    const platform = ports({ route: () => route, hasDialog: () => true });
    const handler = createAndroidBackHandler({
      ...platform,
      dialogStack: stack,
    });
    assert.equal(handler(), true, route);
    assert.equal(platform.calls.closed, 1, route);
    assert.equal(platform.calls.home, 0, route);
    assert.equal(platform.calls.notices.length, 0, route);
  }
});

test("before 钩子先于四级优先级：内置 web-view 的网页后退优先", () => {
  const platform = ports({ route: () => HOME_ROUTE, stackDepth: () => 1 });
  let webviewBack = true;
  const handler = createAndroidBackHandler(platform, () => webviewBack);
  assert.equal(handler(), true);
  assert.equal(platform.calls.notices.length, 0);

  // 网页没有历史时交回四级判断，首页返回仍需二次确认。
  webviewBack = false;
  assert.equal(handler(), true);
  assert.equal(platform.calls.notices.length, 1);
});

test("全局弹窗栈与页面级检查共用同一份注册表", () => {
  const dispose = dialogStack.register({
    id: "global",
    close() {},
    saving: () => false,
  });
  try {
    assert.equal(dialogStack.has(), true);
    assert.equal(dialogStack.top()?.id, "global");
  } finally {
    dispose();
  }
  assert.equal(dialogStack.has(), false);
});

test("安全区取值：缺失、负数与非有限值按 0，合并取较大值", () => {
  assert.equal(safeAreaBottomOf({ safeAreaInsets: { bottom: 34 } }), 34);
  for (const invalid of [
    {},
    null,
    undefined,
    { safeAreaInsets: {} },
    { safeAreaInsets: { bottom: -8 } },
    { safeAreaInsets: { bottom: Number.NaN } },
    { safeAreaInsets: { bottom: "34" } },
  ])
    assert.equal(safeAreaBottomOf(invalid), 0, JSON.stringify(invalid));

  assert.equal(mergeSafeAreaBottom(34, 0), 34);
  assert.equal(mergeSafeAreaBottom(0, 20), 20);
  // 与 CSS env() 兜底取较大值：系统读数更小时不能压低留白。
  assert.equal(mergeSafeAreaBottom(12, 34), 34);
  assert.equal(mergeSafeAreaBottom(0, 0), 0);
});

test("安全区样式只在有实际读数时注入变量，否则保留 CSS env() 兜底", () => {
  assert.equal(
    safeAreaStyle(34),
    `${SAFE_BOTTOM_VAR}: 34px;${DIALOG_SAFE_BOTTOM_VAR}: 34px;`,
  );
  assert.equal(
    safeAreaStyle(34, 28),
    `${SAFE_BOTTOM_VAR}: 34px;${DIALOG_SAFE_BOTTOM_VAR}: 34px;${SAFE_TOP_VAR}: 28px;`,
  );
  assert.equal(safeAreaStyle(0), "");
  assert.equal(safeAreaTopOf({ safeAreaInsets: { top: 32 } }), 32);
  assert.equal(safeAreaTopOf({ statusBarHeight: 24 }), 24);
  assert.equal(safeAreaTopOf(null), 0);
});

test("所有页面接入页面级 onBackPress，且不切自定义导航栏", () => {
  const root = new URL("../src/", import.meta.url);
  const pageDir = new URL("pages/", root);
  const pages = readdirSync(pageDir, { recursive: true })
    .map((file) => String(file).replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".vue"));
  assert.ok(pages.length > 0);
  for (const file of pages) {
    const source = readFileSync(new URL(file, pageDir), "utf8");
    assert.match(
      source,
      /useAndroidBack\(onBackPress[,)]/,
      `${file} 应通过统一 composable 接入 onBackPress`,
    );
  }
  const pagesJson = JSON.parse(
    readFileSync(new URL("pages.json", root), "utf8"),
  );
  assert.equal(
    pagesJson.globalStyle?.navigationStyle,
    undefined,
    "保留原生导航栏，不切 navigationStyle: custom",
  );
  assert.ok(pagesJson.tabBar?.list?.length === 3, "保留原生 tabBar 三栏");
});

/**
 * 缺陷 3：`onBackPress` 的 `from` 必须能区分「顶栏返回箭头」与「物理返回键」。
 *
 * 顶栏箭头是用户明确要求退出本页，页面不得拿去做网页后退；
 * 物理返回键才该先试网页后退。这个判定通过 `before` 钩子的实参透传实现。
 */
test("from: navigateBack（顶栏返回箭头）透传到 before 钩子，可据此跳过后退", () => {
  const seen = [];
  const handle = createAndroidBackHandler(
    {
      route: () => "pages/source/index",
      stackDepth: () => 1,
      hasDialog: () => false,
      closeDialog: () => "empty",
      navigateBack: () => {},
      backOrHome: () => seen.push("backOrHome"),
      switchHomeTab: () => {},
      notify: () => {},
      now: () => 0,
    },
    (options) => {
      seen.push(`before:${options?.from ?? "none"}`);
      // 顶栏箭头：不消费，交回四级优先级 → 栈深 1 走 backOrHome。
      return false;
    },
  );

  assert.equal(handle({ from: "navigateBack" }), true);
  assert.deepEqual(seen, ["before:navigateBack", "backOrHome"]);

  seen.length = 0;
  assert.equal(handle({ from: "backbutton" }), true);
  assert.deepEqual(seen, ["before:backbutton", "backOrHome"]);

  // 无实参（H5 或旧版钩子）也不能崩。
  seen.length = 0;
  handle();
  assert.deepEqual(seen, ["before:none", "backOrHome"]);
});

test("isTitleBarBack 只认 navigateBack；before 返回 true 时拦截且不走四级", () => {
  assert.equal(isTitleBarBack({ from: "navigateBack" }), true);
  assert.equal(isTitleBarBack({ from: "backbutton" }), false);
  assert.equal(isTitleBarBack(undefined), false);

  const seen = [];
  const handle = createAndroidBackHandler(
    {
      route: () => "pages/source/index",
      stackDepth: () => 1,
      hasDialog: () => false,
      closeDialog: () => "empty",
      navigateBack: () => {},
      backOrHome: () => seen.push("backOrHome"),
      switchHomeTab: () => {},
      notify: () => {},
      now: () => 0,
    },
    () => true,
  );
  assert.equal(handle({ from: "backbutton" }), true);
  assert.deepEqual(seen, [], "before 消费后不应继续四级判断");
});
