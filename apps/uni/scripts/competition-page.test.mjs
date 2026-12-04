import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { extname } from "node:path";
import { after, test } from "node:test";
import { effectScope, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { createPinia, setActivePinia } from "pinia";
import { detail } from "./fixtures/competition-detail.mjs";

const lifecycleUrl = `data:text/javascript,${encodeURIComponent(`
  export const hooks = { load: [], navigationButton: [], show: [], hide: [], unload: [], back: [] };
  export const onLoad = fn => hooks.load.push(fn);
  export const onNavigationBarButtonTap = fn => hooks.navigationButton.push(fn);
  export const onShow = fn => hooks.show.push(fn);
  export const onHide = fn => hooks.hide.push(fn);
  export const onUnload = fn => hooks.unload.push(fn);
  export const onBackPress = fn => hooks.back.push(fn);
`)}`;
const { hooks } = await import(lifecycleUrl);
const apiUrl = new URL("../src/api/competition-client.ts", import.meta.url)
  .href;
const httpUrl = new URL("../src/api/http.ts", import.meta.url).href;
// 仅替换平台配置和 transport，仍执行真实契约校验、请求控制器和页面生命周期。
const apiModule = `data:text/javascript,${encodeURIComponent(`
  import {createCompetitionApi} from ${JSON.stringify(apiUrl)};
  import {createHttpClient} from ${JSON.stringify(httpUrl)};
  export const competitionApi = createCompetitionApi(createHttpClient(
    options => globalThis.uni.request(options), () => ({baseUrl:'/api/v1',timeout:5000})));
`)}`;
const loader = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@dcloudio/uni-app")
      return { url: lifecycleUrl, shortCircuit: true };
    if (specifier.endsWith(".vue"))
      return {
        url: "data:text/javascript,export default {}",
        shortCircuit: true,
      };
    if (specifier.endsWith("/api/competitions.ts"))
      return { url: apiModule, shortCircuit: true };
    if (specifier.startsWith(".") && !extname(specifier)) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(url)) return next(url.href, context);
    }
    return next(specifier, context);
  },
});
after(() => loader.deregister());
const pageUrl = new URL("../src/pages/home/competition.vue", import.meta.url);
const pageSource = readFileSync(pageUrl, "utf8");
const { descriptor } = parse(pageSource);
const pageTemplate = descriptor.template.content;
const compiled = compileScript(descriptor, { id: "competition-page" });
const source = stripTypeScriptTypes(compiled.content).replace(
  /from\s+(["'])([^"']+)\1/g,
  (_, q, s) => {
    const target = s.startsWith(".")
      ? new URL(extname(s) ? s : `${s}.ts`, pageUrl).href
      : s === "@dcloudio/uni-app"
        ? s
        : import.meta.resolve(s);
    return `from ${q}${target}${q}`;
  },
);
const Page = (
  await import(`data:text/javascript,${encodeURIComponent(source)}`)
).default;
const flush = async () => {
  await new Promise((r) => setImmediate(r));
  await nextTick();
};

test("详情页不再提供关联演示招募入口，收藏入口通往当前会话收藏页", async () => {
  // 模板级检查：比赛详情与组队演示入口解耦，收藏入口仍可用。
  assert.doesNotMatch(pageTemplate, /查看关联演示招募/);
  assert.doesNotMatch(pageTemplate, /openTabWithQuery\('teams'/);
  assert.match(pageTemplate, /收藏比赛|取消收藏/);
  assert.match(pageTemplate, /查看我的收藏/);

  const original = globalThis.uni;
  const navigations = [];
  globalThis.uni = {
    request(options) {
      options.success({ statusCode: 200, data: detail() });
      return { abort() {} };
    },
    navigateTo(options) {
      navigations.push(options.url);
      options.success?.();
    },
    switchTab(options) {
      navigations.push(options.url);
    },
  };
  Object.values(hooks).forEach((list) => {
    list.length = 0;
  });
  const scope = effectScope();
  setActivePinia(createPinia());
  const page = scope.run(() => Page.setup({}, { expose() {} }));
  try {
    hooks.load.forEach((fn) => fn({ id: "competition-a" }));
    hooks.show.forEach((fn) => fn());
    await flush();
    page.toggleFavorite();
    assert.match(page.favoriteFeedback.value, /仅在当前会话保留/);
    page.openFavorites();
    assert.deepEqual(navigations, ["/pages/my/favorites"]);
  } finally {
    hooks.unload.forEach((fn) => fn());
    scope.stop();
    globalThis.uni = original;
  }
});

test("有效赛段默认展开但不滚动，无效赛段保留详情，隐藏时取消请求", async () => {
  const original = globalThis.uni;
  const requests = [],
    scrolls = [];
  globalThis.uni = {
    request(options) {
      requests.push(options);
      return { abort() {} };
    },
    pageScrollTo(options) {
      scrolls.push(options);
    },
  };
  Object.values(hooks).forEach((list) => {
    list.length = 0;
  });
  const scope = effectScope();
  setActivePinia(createPinia());
  const page = scope.run(() => Page.setup({}, { expose() {} }));
  try {
    hooks.load.forEach((fn) => fn({ id: "competition-a", stage: "stage-a" }));
    hooks.show.forEach((fn) => fn());
    requests[0].success({ statusCode: 200, data: detail() });
    await flush();
    assert.equal(scrolls.length, 0);
    assert.deepEqual(page.stageExpansion.value, {
      targetId: "stage-a",
      ids: ["stage-a"],
      message: "",
    });
    assert.equal(page.competition.value.id, "competition-a");
    hooks.hide.forEach((fn) => fn());
    hooks.load.forEach((fn) => fn({ id: "competition-b", stage: "removed" }));
    hooks.show.forEach((fn) => fn());
    assert.equal(page.competition.value, null);
    requests[1].success({ statusCode: 200, data: detail("competition-b") });
    await flush();
    assert.match(page.stageExpansion.value.message, /指定赛段不存在/);
    assert.equal(scrolls.length, 0);
    hooks.hide.forEach((fn) => fn());
    hooks.load.forEach((fn) => fn({ id: "competition-c" }));
    hooks.show.forEach((fn) => fn());
    hooks.hide.forEach((fn) => fn());
    requests[2].success({ statusCode: 200, data: detail("competition-c") });
    await flush();
    assert.equal(page.competition.value, null);
    hooks.show.forEach((fn) => fn());
    requests[3].success({ statusCode: 200, data: detail("competition-c") });
    await flush();
    assert.equal(page.competition.value.id, "competition-c");
  } finally {
    hooks.unload.forEach((fn) => fn());
    scope.stop();
    globalThis.uni = original;
  }
});

test("详情页原生顶栏在两个目标端提供分享入口", () => {
  const config = JSON.parse(
    readFileSync(new URL("../src/pages.json", import.meta.url), "utf8"),
  );
  const { style } = config.pages.find(
    ({ path }) => path === "pages/home/competition",
  );
  assert.equal(style.navigationBarTitleText, "比赛详情");
  assert.notEqual(style.navigationStyle, "custom");
  for (const platform of ["h5", "app-plus"]) {
    assert.deepEqual(style[platform].titleNView.buttons, [
      { type: "share", float: "right" },
    ]);
  }
});

test("Android 顶栏复制可公开访问的比赛和赛段地址，剪贴板失败保留可手抄地址", async () => {
  const original = globalThis.uni;
  const clipboard = [];
  globalThis.uni = {
    request(options) {
      options.success({ statusCode: 200, data: detail() });
      return { abort() {} };
    },
    setClipboardData(options) {
      clipboard.push(options);
    },
  };
  Object.values(hooks).forEach((list) => {
    list.length = 0;
  });
  const scope = effectScope();
  setActivePinia(createPinia());
  const page = scope.run(() => Page.setup({}, { expose() {} }));
  try {
    hooks.load[0]({ id: "competition-a", stage: "stage-a" });
    await hooks.navigationButton[0]();
    assert.equal(clipboard.length, 0);
    hooks.show[0]();
    await flush();
    await hooks.navigationButton[0]();
    const expected =
      "https://hehuoda.xyz/home/competitions/competition-a?stage=stage-a";
    assert.equal(clipboard[0].data, expected);
    clipboard[0].fail();
    assert.equal(page.shareFallback.value, expected);
  } finally {
    hooks.unload.forEach((fn) => fn());
    scope.stop();
    globalThis.uni = original;
  }
});

test("从收藏返回已打开的详情时重新查询，隐藏后显示未找到", async () => {
  const original = globalThis.uni;
  const requests = [];
  globalThis.uni = {
    request(options) {
      requests.push(options);
      return { abort() {} };
    },
  };
  Object.values(hooks).forEach((list) => {
    list.length = 0;
  });
  const scope = effectScope();
  setActivePinia(createPinia());
  const page = scope.run(() => Page.setup({}, { expose() {} }));
  try {
    hooks.load.forEach((fn) => fn({ id: "competition-a" }));
    hooks.show.forEach((fn) => fn());
    requests[0].success({ statusCode: 200, data: detail() });
    await flush();
    assert.equal(page.state.status, "ready");

    hooks.hide.forEach((fn) => fn());
    hooks.show.forEach((fn) => fn());
    assert.equal(requests.length, 2);
    requests[1].success({ statusCode: 404, data: { code: "NOT_FOUND" } });
    await flush();
    assert.equal(page.state.status, "missing");
    assert.equal(page.competition.value, null);
  } finally {
    hooks.unload.forEach((fn) => fn());
    scope.stop();
    globalThis.uni = original;
  }
});
