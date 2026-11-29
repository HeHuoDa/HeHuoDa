import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BLOCKED_SCHEME_MESSAGE,
  guardWebViewNavigation,
  isInAppNavigable,
  resolveSystemBrowserUrl,
  resolveWebViewUrl,
} from "../src/source/webview-guard.ts";
import {
  createSourcePage,
  INVALID_URL_NOTICE,
  initialSourcePageState,
  LOAD_FAILED_NOTICE,
  OPEN_BROWSER_FAILED_NOTICE,
} from "../src/source/webview-page.ts";

/**
 * 内置 `<web-view>` 的地址与子跳转守卫（#220 契约 3）。
 *
 * 判定是纯函数：挂载前的公开 HTTPS 复核、`overrideUrlLoading` 的协议拦截、
 * 以及 `plus.runtime.openURL` 前的二次校验。真机回调签名归 #226。
 */

test("挂载前复核只接受公开 https：拒绝 http、自定义 Scheme、凭据与非默认端口", () => {
  assert.equal(
    resolveWebViewUrl("https://news.example.edu.cn/a?b=1#c"),
    "https://news.example.edu.cn/a?b=1#c",
  );
  // 默认端口的写法会被 URL 归一化，仍属公开 https，保留原文以便与官方通知一致。
  assert.equal(
    resolveWebViewUrl("HTTPS://news.example.edu.cn:443/a"),
    "HTTPS://news.example.edu.cn:443/a",
  );
  for (const url of [
    "http://news.example.edu.cn/a",
    "https://user:pass@news.example.edu.cn/a",
    "https://news.example.edu.cn:8443/a",
    "https://127.0.0.1/a",
    "https://localhost/a",
    "https://news.internal/a",
    "file:///sdcard/a.html",
    "content://media/external/images/1",
    "intent://scan/#Intent;scheme=zxing;end",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "",
    "   ",
    null,
    42,
    ["https://news.example.edu.cn/a"],
  ])
    assert.equal(resolveWebViewUrl(url), null, String(url));
});

test("子跳转只放行 https；同页锚点与空白不触发拦截", () => {
  assert.equal(isInAppNavigable("https://news.example.edu.cn/b"), true);
  assert.equal(isInAppNavigable("#section"), true);
  assert.equal(isInAppNavigable(""), true);
  assert.equal(isInAppNavigable("about:blank"), true);

  for (const target of [
    "http://news.example.edu.cn/b",
    "file:///etc/passwd",
    "content://com.example/x",
    "intent://scan/#Intent;scheme=zxing;end",
    "javascript:alert(1)",
    "weixin://dl/business",
    "tel:123456",
    "mailto:a@b.c",
    "https://user:pass@news.example.edu.cn/b",
    "https://news.example.edu.cn:8443/b",
    "/relative/path",
    null,
    0,
  ])
    assert.equal(isInAppNavigable(target), false, String(target));

  assert.deepEqual(guardWebViewNavigation("http://a.example.edu.cn"), {
    allow: false,
    message: BLOCKED_SCHEME_MESSAGE,
  });
  assert.deepEqual(guardWebViewNavigation("https://a.example.edu.cn/x"), {
    allow: true,
    message: "",
  });
  // 提示必须指向系统浏览器逃生出口，不能只说“失败”。
  assert.match(BLOCKED_SCHEME_MESSAGE, /系统浏览器/);
});

test("系统浏览器打开前二次校验：非法地址不放行", () => {
  assert.equal(
    resolveSystemBrowserUrl("https://news.example.edu.cn/a"),
    "https://news.example.edu.cn/a",
  );
  for (const url of [
    "javascript:alert(1)",
    "intent://scan/#Intent;scheme=zxing;end",
    "http://news.example.edu.cn/a",
  ])
    assert.equal(resolveSystemBrowserUrl(url), null, url);
});

function ports(overrides = {}) {
  const state = { copied: [], opened: [] };
  return {
    state,
    allowWebView: true,
    writeClipboard: async (url) => {
      state.copied.push(url);
    },
    openInBrowser: async (url) => {
      state.opened.push(url);
      return true;
    },
    ...overrides,
  };
}

test("页面状态机：合法地址挂载内置页，H5 与非法地址只保留面板", () => {
  const app = ports();
  const state = initialSourcePageState();
  const page = createSourcePage(state, app);
  page.load({ url: "https://news.example.edu.cn/a", title: "通知" });
  assert.equal(state.mode, "webview");
  assert.equal(state.url, "https://news.example.edu.cn/a");
  assert.equal(state.title, "通知");
  assert.equal(state.notice, "");

  // H5：即使地址合法也不挂载（allowWebView=false）。
  const h5State = initialSourcePageState();
  createSourcePage(h5State, ports({ allowWebView: false })).load({
    url: "https://news.example.edu.cn/a",
  });
  assert.equal(h5State.mode, "panel");
  assert.equal(h5State.invalid, false);

  // 非法地址：直接给出非法说明，不保留可点击入口。
  const invalidState = initialSourcePageState();
  createSourcePage(invalidState, ports()).load({ url: "javascript:alert(1)" });
  assert.equal(invalidState.mode, "panel");
  assert.equal(invalidState.invalid, true);
  assert.equal(invalidState.url, "");
  assert.equal(invalidState.notice, INVALID_URL_NOTICE);
});

test("加载失败立即卸载并回退；子跳转拦截只写提示不放行", () => {
  const state = initialSourcePageState();
  const page = createSourcePage(state, ports());
  page.load({ url: "https://news.example.edu.cn/a" });
  assert.equal(page.webViewActive(), true);
  page.fail();
  assert.equal(state.mode, "panel");
  assert.equal(state.notice, LOAD_FAILED_NOTICE);
  assert.equal(page.webViewActive(), false);

  // 重新尝试后进入 webview，再被非 https 子跳转拦截。
  page.retry();
  assert.equal(page.webViewActive(), true);
  assert.equal(page.guardNavigation("http://news.example.edu.cn/b"), "block");
  assert.equal(state.notice, BLOCKED_SCHEME_MESSAGE);
  assert.equal(page.guardNavigation("https://news.example.edu.cn/b"), "allow");
});

test("复制与系统浏览器打开在面板与内置页两种形态下都可用", async () => {
  const app = ports();
  const state = initialSourcePageState();
  const page = createSourcePage(state, app);
  page.load({ url: "https://news.example.edu.cn/a" });

  await page.copy();
  assert.deepEqual(app.state.copied, ["https://news.example.edu.cn/a"]);
  assert.equal(state.copied?.status, "copied");

  await page.openInBrowser();
  assert.deepEqual(app.state.opened, ["https://news.example.edu.cn/a"]);
  assert.equal(state.opening, false);
});

test("系统浏览器打开失败给出可执行提示，不静默失败", async () => {
  const state = initialSourcePageState();
  const page = createSourcePage(
    state,
    ports({ openInBrowser: async () => false }),
  );
  page.load({ url: "https://news.example.edu.cn/a" });
  await page.openInBrowser();
  assert.equal(state.notice, OPEN_BROWSER_FAILED_NOTICE);
  assert.match(OPEN_BROWSER_FAILED_NOTICE, /复制/);

  const throwing = initialSourcePageState();
  const throwingPage = createSourcePage(
    throwing,
    ports({
      openInBrowser: async () => {
        throw new Error("no activity");
      },
    }),
  );
  throwingPage.load({ url: "https://news.example.edu.cn/a" });
  await throwingPage.openInBrowser();
  assert.equal(throwing.notice, OPEN_BROWSER_FAILED_NOTICE);
});

test("地址被上游篡改为非法时系统浏览器打开前再次拒绝", async () => {
  const app = ports();
  const state = initialSourcePageState();
  const page = createSourcePage(state, app);
  page.load({ url: "https://news.example.edu.cn/a" });
  // 模拟重定向或外部注入把地址改成危险 Scheme。
  state.url = "javascript:alert(1)";
  await page.openInBrowser();
  assert.deepEqual(app.state.opened, []);
  assert.equal(state.notice, INVALID_URL_NOTICE);
});
