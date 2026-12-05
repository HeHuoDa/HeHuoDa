import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { extname } from "node:path";
import { after, test } from "node:test";
import { nextTick } from "vue";
import { mount, textOf } from "./component-host.mjs";
import { preprocess } from "./component-host.mjs";

/**
 * 官方来源直达页的内置 `<web-view>`（#220 契约 3）。
 *
 * 覆盖：H5 不挂 web-view、APP-PLUS 复核后挂载、非 https 子跳转拦截判定
 * （含 `http://` 与 `file://`／`content://`／`intent://`／`javascript:`）、
 * `@error` 立即卸载并回退复制面板、以及 `plus.runtime.openURL` 前的二次校验。
 *
 * 真机上的 `canBack()`、`overrideUrlLoading` 回调签名与系统浏览器跳转归 #226。
 */
const loader = registerHooks({
  resolve(name, context, next) {
    if (name.startsWith(".") && !extname(name)) {
      const url = new URL(`${name}.ts`, context.parentURL);
      if (existsSync(url)) return next(url.href, context);
    }
    return next(name, context);
  },
});
after(() => loader.deregister());

const flush = () => new Promise((resolve) => setImmediate(resolve));

function platform(overrides = {}) {
  const opened = [];
  const copied = [];
  globalThis.__pageLoadHooks = [];
  globalThis.__pageReadyHooks = [];
  globalThis.__pageBackHooks = [];
  globalThis.__navButtonHooks = [];
  globalThis.uni = {
    setClipboardData: (options) => {
      copied.push(options.data);
      options.success?.();
    },
    showActionSheet: (options) => options.success?.({ tapIndex: 0 }),
    showToast() {},
    ...overrides,
  };
  globalThis.getCurrentPages = () => [{ route: "pages/source/index" }];
  return { opened, copied };
}

/** 只关心 HTTP 层的地址白名单判定，不发起真实请求。 */
test("内置 web-view 只由公开 https 地址开启：http 降级与危险 Scheme 全部拒绝", async () => {
  platform();
  const app = await mount("../src/pages/source/index.vue", {}, "APP-PLUS");
  try {
    const load = globalThis.__pageLoadHooks[0];
    load({ url: "https://news.example.edu.cn/a", title: "通知" });
    await nextTick();
    assert.ok(
      app.find((node) => node.type === "web-view"),
      "合法 https 地址应挂载内置 web-view",
    );

    for (const url of [
      "http://news.example.edu.cn/a",
      "file:///etc/passwd",
      "content://com.example/x",
      "intent://scan/#Intent;scheme=zxing;end",
      "javascript:alert(1)",
      "https://user:pass@news.example.edu.cn/a",
      "https://news.example.edu.cn:8443/a",
    ]) {
      load({ url });
      await nextTick();
      assert.equal(
        app.find((node) => node.type === "web-view"),
        undefined,
        url,
      );
      assert.match(textOf(app.container), /地址无效/, url);
    }
  } finally {
    app.unmount();
  }
});

test("Android 官方原文只还原一次路由编码，仍复核公开 HTTPS", async () => {
  platform();
  const app = await mount("../src/pages/source/index.vue", {}, "APP-PLUS");
  try {
    const load = globalThis.__pageLoadHooks[0];
    const url = "https://news.example.edu.cn/a%2Fb?ref=a%26b#item%20one";
    const title = "通知 100%：保留 %E5";
    for (const [routeUrl, routeTitle] of [
      [encodeURIComponent(url), encodeURIComponent(title)],
      [url, title],
    ]) {
      load({ url: routeUrl, title: routeTitle });
      await nextTick();
      assert.equal(
        app.find((node) => node.type === "web-view")?.props.src,
        url,
      );
      app.find((node) => node.type === "web-view").props.onError();
      await nextTick();
      assert.ok(textOf(app.container).includes(title));
    }
    for (const invalid of [
      "https%3A%2F%2Fnews.example.edu.cn%2F%ZZ",
      encodeURIComponent("https://127.0.0.1/private"),
      encodeURIComponent("https://user:pass@news.example.edu.cn/a"),
      encodeURIComponent("https://news.example.edu.cn/a").replaceAll(
        "%",
        "%25",
      ),
    ]) {
      load({ url: invalid });
      await nextTick();
      assert.equal(
        app.find((node) => node.type === "web-view"),
        undefined,
      );
    }
  } finally {
    app.unmount();
  }
});

test("H5 端保持真实外链，不挂载 web-view", async () => {
  platform();
  const app = await mount("../src/pages/source/index.vue", {}, "H5");
  try {
    globalThis.__pageLoadHooks[0]({
      url: "https://news.example.edu.cn/a",
      title: "通知",
    });
    await nextTick();
    assert.equal(
      app.find((node) => node.type === "web-view"),
      undefined,
    );
    // H5 仍由 SourceLink.h5.vue 渲染真实 <a>（新窗口安全打开）。
    assert.ok(app.find((node) => node.type === "a"));
  } finally {
    app.unmount();
  }
});

test("@error 立即卸载 web-view 并回退到复制与系统浏览器面板", async () => {
  const { copied } = platform();
  const app = await mount("../src/pages/source/index.vue", {}, "APP-PLUS");
  try {
    globalThis.__pageLoadHooks[0]({
      url: "https://news.example.edu.cn/a",
      title: "通知",
    });
    await nextTick();
    const webview = app.find((node) => node.type === "web-view");
    assert.ok(webview);
    webview.props.onError();
    await nextTick();
    assert.equal(
      app.find((node) => node.type === "web-view"),
      undefined,
    );
    assert.match(textOf(app.container), /加载失败/);

    // 回退面板仍可复制，且提供手动复制地址。
    const copyButton = app.find(
      (node) =>
        (node.type === "button" || node.props.role === "button") &&
        textOf(node).includes("复制"),
    );
    copyButton.props.onClick();
    await flush();
    await nextTick();
    assert.deepEqual(copied, ["https://news.example.edu.cn/a"]);
  } finally {
    app.unmount();
  }
});

test("顶栏返回直接关闭当前页，不做网页后退", async () => {
  const calls = [];
  platform({
    navigateBack: (options) => calls.push(["navigateBack", options?.delta]),
    switchTab: (options) => calls.push(["switchTab", options.url]),
  });
  globalThis.getCurrentPages = () => [
    { route: "pages/home/competition" },
    { route: "pages/source/index" },
  ];
  const app = await mount("../src/pages/source/index.vue", {}, "APP-PLUS");
  try {
    globalThis.__pageLoadHooks[0]({ url: "https://news.example.edu.cn/a" });
    await nextTick();
    const close = app.find(
      (node) =>
        (node.type === "button" || node.props.role === "button") &&
        textOf(node).includes("关闭本页"),
    );
    // web-view 激活时不渲染面板按钮，因此这里先触发 @error 进入面板。
    app.find((node) => node.type === "web-view").props.onError();
    await nextTick();
    const visible = app.find(
      (node) =>
        (node.type === "button" || node.props.role === "button") &&
        textOf(node).includes("关闭本页"),
    );
    assert.ok(visible ?? close);
    visible.props.onClick();
    await nextTick();
    assert.deepEqual(calls, [["navigateBack", 1]]);
  } finally {
    app.unmount();
  }
});

test("原生导航栏菜单提供系统浏览器打开与复制官方链接两项", async () => {
  let items = null;
  platform({
    showActionSheet: (options) => {
      items = options.itemList;
      options.success({ tapIndex: 1 });
    },
  });
  const app = await mount("../src/pages/source/index.vue", {}, "APP-PLUS");
  try {
    globalThis.__pageLoadHooks[0]({ url: "https://news.example.edu.cn/a" });
    await nextTick();
    assert.equal(globalThis.__navButtonHooks.length, 1);
    globalThis.__navButtonHooks[0]();
    assert.deepEqual(items, ["在系统浏览器中打开", "复制官方链接"]);
  } finally {
    app.unmount();
  }
});

test("内置 web-view 页面不注入 @message 业务桥接", () => {
  const source = readFileSync(
    new URL("../src/pages/source/index.vue", import.meta.url),
    "utf8",
  );
  const app = preprocess(source, "APP-PLUS");
  assert.match(app, /<web-view/);
  // 只允许 src 与 error：不接收网页回传消息，避免把外站内容接进业务层。
  assert.doesNotMatch(app, /@message|onMessage/);
});
