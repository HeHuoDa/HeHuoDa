import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { extname } from "node:path";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { mount, textOf } from "./component-host.mjs";

const CLIENT_DOUBLE = `
import { createHttpClient } from "./http.ts";
const transport = (options) => {
  globalThis.__profileRequests = globalThis.__profileRequests ?? [];
  globalThis.__profileRequests.push(options);
  return { abort() {} };
};
const readConfig = () => ({ baseUrl: "/api/v1", timeout: 5000 });
export const http = createHttpClient(transport, readConfig);
export const authedHttp = createHttpClient(transport, readConfig, {
  accessToken: () => globalThis.__authAccessToken?.() ?? null,
  refresh: () => globalThis.__authRefresh?.(),
  generation: () => globalThis.__authGeneration?.() ?? 0,
});
export function bindAuthSession(session) {
  globalThis.__authAccessToken = session.accessToken;
  globalThis.__authRefresh = session.refresh;
  globalThis.__authGeneration = session.generation;
}
`;

const loader = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && !extname(specifier)) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(url)) return next(url.href, context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith("/src/api/client.ts"))
      return { format: "module", shortCircuit: true, source: CLIENT_DOUBLE };
    return next(url, context);
  },
});
after(() => loader.deregister());

const { useAuthStore } = await import("../src/stores/auth.ts");
const { useSessionStore } = await import("../src/stores/session.ts");
const {
  maskStudentNumber,
  countFilledStudentFields,
  resolveStudentAuthBadge,
  resolveSupplementaryBadge,
} = await import("../src/components/profile-overview-model.ts");

const tick = () => new Promise((resolve) => setImmediate(resolve));

const overviewSource = readFileSync(
  new URL("../src/components/ProfileOverview.vue", import.meta.url),
  "utf8",
);

function installPlatform(uniPlatform = "web") {
  globalThis.__profileRequests = [];
  globalThis.__formPageHooks = [];
  globalThis.uni = {
    getSystemInfoSync: () => ({ uniPlatform }),
    getWindowInfo: () => ({ windowHeight: 800 }),
    onKeyboardHeightChange() {},
    onWindowResize() {},
    offWindowResize() {},
    offKeyboardHeightChange() {},
    hideTabBar() {},
    showTabBar() {},
  };
  globalThis.getCurrentPages = () => [{ route: "pages/profile/index" }];
  return () => globalThis.__profileRequests;
}

/** 收集渲染树中带指定 class 且为 button 角色的节点。 */
function collectByClass(root, className) {
  const found = [];
  (function walk(node) {
    const value = node.props?.class;
    if (
      typeof value === "string" &&
      value.split(/\s+/).includes(className) &&
      node.props.role === "button"
    )
      found.push(node);
    for (const child of node.children ?? []) walk(child);
  })(root);
  return found;
}

/** 收集所有带指定 class 的节点（含非交互静态项）。 */
function collectAllByClass(root, className) {
  const found = [];
  (function walk(node) {
    const value = node.props?.class;
    if (typeof value === "string" && value.split(/\s+/).includes(className))
      found.push(node);
    for (const child of node.children ?? []) walk(child);
  })(root);
  return found;
}

/** 递归检查整棵渲染树中是否出现过指定字符串（含文本节点与所有 props）。 */
function treeContainsText(node, target) {
  if ((node.text ?? "").includes(target)) return true;
  for (const val of Object.values(node.props ?? {})) {
    if (typeof val === "string" && val.includes(target)) return true;
  }
  return (node.children ?? []).some((child) => treeContainsText(child, target));
}

function collectByRole(root, role) {
  const found = [];
  (function walk(node) {
    if (node.props?.role === role) found.push(node);
    for (const child of node.children ?? []) walk(child);
  })(root);
  return found;
}

function keydown(node, key) {
  assert.ok(node.props.onKeydown, "入口应绑定键盘事件");
  node.props.onKeydown({ key, preventDefault() {} });
}

async function mountOverview(platform = "H5") {
  const app = await mount(
    "../src/components/ProfileOverview.vue",
    {},
    platform,
  );
  const text = () => textOf(app.container);
  const rows = () => collectByClass(app.container, "profile-link");
  const row = (label) => {
    const node = rows().find((item) => textOf(item).includes(label));
    assert.ok(node, `找不到入口行：${label}`);
    return node;
  };
  const clickRow = async (label) => {
    row(label).props.onClick();
    await nextTick();
  };
  const clickButton = async (label) => {
    const node = app.find(
      (n) =>
        (n.type === "button" || n.props.role === "button") &&
        n.props.onClick &&
        (textOf(n).includes(label) ||
          String(n.props["aria-label"] ?? "").includes(label)),
    );
    assert.ok(node, `找不到按钮：${label}`);
    node.props.onClick();
    await nextTick();
  };
  const input = async (id, value) => {
    const node = app.find((n) => n.type === "input" && n.props.id === id);
    assert.ok(node, `找不到输入框：${id}`);
    if (platform === "H5") node.props.onInput({ target: { value } });
    else node.props.onInput({ detail: { value } });
    await nextTick();
  };
  const pick = async (id, value, appIndex = 0) => {
    const node = app.find(
      (n) => (n.type === "select" || n.type === "picker") && n.props.id === id,
    );
    assert.ok(node, `找不到选择器：${id}`);
    if (platform === "H5") node.props.onChange({ target: { value } });
    else node.props.onChange({ detail: { value: appIndex } });
    await nextTick();
  };
  return { app, text, rows, row, clickRow, clickButton, input, pick };
}

function cleanup(view) {
  view.app.unmount();
  delete globalThis.uni;
  delete globalThis.getCurrentPages;
  delete globalThis.__formPageHooks;
}

const WELCOME = [
  "A LITTLE SPACE FOR YOU",
  "你好，欢迎回来",
  "发现比赛，遇见志同道合的伙伴",
];

for (const platform of ["APP-PLUS", "H5"]) {
  test(`${platform} 游客态三行欢迎文案按序显示，且没有头像下拉菜单`, async () => {
    installPlatform(platform === "H5" ? "web" : "app");
    setActivePinia(createPinia());
    const view = await mountOverview(platform);
    try {
      const content = view.text();
      const positions = WELCOME.map((line) => content.indexOf(line));
      positions.forEach((position, index) =>
        assert.ok(position >= 0, `缺少欢迎文案：${WELCOME[index]}`),
      );
      assert.deepEqual(
        [...positions].sort((a, b) => a - b),
        positions,
        "欢迎文案应保持给定顺序",
      );

      // 头像下拉触发器与菜单结构整体移除。
      assert.equal(
        view.app.find((n) => n.props["aria-haspopup"] !== undefined),
        undefined,
      );
      assert.deepEqual(collectByRole(view.app.container, "menu"), []);
      assert.deepEqual(collectByRole(view.app.container, "menuitem"), []);

      assert.match(content, /游客浏览/);
      for (const gone of ["微信登录", "重置示例", "联系方式授权"]) {
        assert.doesNotMatch(content, new RegExp(gone), gone);
      }
      assert.equal(
        view.app.find((n) => n.type === "switch"),
        undefined,
      );
    } finally {
      cleanup(view);
    }
  });
}

test("游客资料卡保留登录与编辑示例资料操作，并就近提示示例资料仅保留本次会话", async () => {
  installPlatform("app");
  setActivePinia(createPinia());
  const session = useSessionStore();
  const view = await mountOverview("APP-PLUS");
  try {
    const content = view.text();
    assert.match(content, /使用学校账号登录/);
    assert.match(content, /编辑示例资料/);
    assert.match(content, /示例资料仅保留在本次会话/);
    // 提示紧邻操作按钮：位于按钮之后、入口列表之前。
    assert.ok(
      content.indexOf("编辑示例资料") <
        content.indexOf("示例资料仅保留在本次会话"),
    );
    assert.ok(
      content.indexOf("示例资料仅保留在本次会话") < content.indexOf("我的收藏"),
    );

    // 资料卡内不再有独立收藏统计区。
    assert.equal(collectByClass(view.app.container, "profile-stat").length, 0);
    assert.doesNotMatch(content, /收藏比赛/);

    // 保存示例资料仍只影响当前会话，昵称保持只读。
    await view.clickButton("编辑示例资料");
    const nickname = view.app.find((n) => n.props.id === "profile-nickname");
    assert.equal(nickname.props.disabled, true);
    assert.equal(nickname.props.value, session.profile.nickname);
    await view.input("profile-skills", " 编程,设计、编程 ");
    await view.clickButton("保存资料");
    assert.equal(session.profile.skills, "编程、设计");
    assert.match(textOf(view.app.container), /仅保留在当前会话内/);
    assert.match(textOf(view.app.container), /刷新恢复初始示例/);
  } finally {
    cleanup(view);
  }
});

test("常用功能依次为我的收藏、站内通知、关于我们；收藏/关于可点击和键盘跳转，通知不可交互", async () => {
  installPlatform("web");
  setActivePinia(createPinia());
  const navigations = [];
  globalThis.uni = {
    ...globalThis.uni,
    navigateTo: (options) => {
      navigations.push(options.url);
      options.success?.({});
    },
  };
  const view = await mountOverview("H5");
  try {
    const allLinks = collectAllByClass(view.app.container, "profile-link");
    assert.equal(allLinks.length, 3);
    assert.deepEqual(
      allLinks.map((node) =>
        ["我的收藏", "站内通知", "关于我们"].find((label) =>
          textOf(node).includes(label),
        ),
      ),
      ["我的收藏", "站内通知", "关于我们"],
    );

    // 仅我的收藏、关于我们为可交互按钮入口
    assert.equal(view.rows().length, 2);
    for (const node of view.rows()) {
      assert.equal(node.props.role, "button");
      assert.equal(node.props.tabindex, 0);
      assert.match(textOf(node), /›/);
    }

    // 鼠标点击与 Enter / Space 都能触发可用行跳转。
    await view.clickRow("我的收藏");
    assert.equal(navigations.at(-1), "/pages/my/favorites");

    keydown(view.row("关于我们"), " ");
    await nextTick();
    assert.equal(navigations.at(-1), "/pages/about/index");

    // 站内通知：灰色即将开放、不渲染箭头、不允许点击与键盘跳转
    const noticeNode = allLinks.find((n) => textOf(n).includes("站内通知"));
    assert.ok(noticeNode);
    assert.match(textOf(noticeNode), /即将开放/);
    assert.doesNotMatch(textOf(noticeNode), /›/);
    assert.equal(noticeNode.props.role, undefined);
    assert.equal(noticeNode.props.tabindex, undefined);
    noticeNode.props.onClick?.();
    noticeNode.props.onKeydown?.({ key: "Enter", preventDefault() {} });
    await nextTick();
    assert.equal(navigations.length, 2, "站内通知不得触发路由跳转");

    assert.doesNotMatch(view.text(), /暂时无法打开/);
  } finally {
    cleanup(view);
  }
});

test("我的收藏显示会话数量并在增减后同步，空收藏显示 0 项", async () => {
  installPlatform("web");
  setActivePinia(createPinia());
  const session = useSessionStore();
  const view = await mountOverview("H5");
  try {
    assert.match(textOf(view.row("我的收藏")), /0 项/);

    session.addFavorite("comp-a");
    await nextTick();
    assert.match(textOf(view.row("我的收藏")), /1 项/);

    session.addFavorite("comp-b");
    session.addFavorite("comp-a");
    await nextTick();
    assert.match(textOf(view.row("我的收藏")), /2 项/);

    session.removeFavorite("comp-a");
    await nextTick();
    assert.match(textOf(view.row("我的收藏")), /1 项/);

    session.removeFavorite("comp-b");
    await nextTick();
    assert.match(textOf(view.row("我的收藏")), /0 项/);
    assert.equal(session.favoriteCount, 0);
  } finally {
    cleanup(view);
  }
});

test("入口导航失败给出对应可重试提示，恢复后可再次打开且提示清除", async () => {
  installPlatform("web");
  setActivePinia(createPinia());
  const navigations = [];
  let fail = true;
  globalThis.uni = {
    ...globalThis.uni,
    navigateTo: (options) =>
      fail ? options.fail?.({}) : navigations.push(options.url),
  };
  const view = await mountOverview("H5");
  try {
    const cases = [
      ["我的收藏", /暂时无法打开收藏页，请重试/],
      ["关于我们", /暂时无法打开关于页面，请重试/],
    ];
    for (const [label, message] of cases) {
      await view.clickRow(label);
      assert.match(view.text(), message, label);
    }

    fail = false;
    await view.clickRow("关于我们");
    assert.deepEqual(navigations, ["/pages/about/index"]);
    assert.doesNotMatch(view.text(), /暂时无法打开/);
  } finally {
    cleanup(view);
  }
});

test("使用学校账号登录按钮跳到登录页，导航失败给出提示且可重试", async () => {
  installPlatform("web");
  setActivePinia(createPinia());
  const navigations = [];
  let fail = true;
  globalThis.uni = {
    ...globalThis.uni,
    navigateTo: (options) =>
      fail ? options.fail?.() : navigations.push(options.url),
  };
  const view = await mountOverview("H5");
  try {
    await view.clickButton("使用学校账号登录");
    assert.match(view.text(), /暂时无法打开登录页/);
    fail = false;
    await view.clickButton("使用学校账号登录");
    assert.deepEqual(navigations, ["/pages/auth/login"]);
    assert.doesNotMatch(view.text(), /暂时无法打开登录页/);
  } finally {
    cleanup(view);
  }
});

test("H5 登录态展示服务端账号与昵称，支持 PATCH 改昵称与退出重试，并保留临时收藏", async () => {
  const getReqs = installPlatform("web");
  setActivePinia(createPinia());
  const auth = useAuthStore();
  const session = useSessionStore();
  session.addFavorite("comp-101");

  const loginPending = auth.applySchoolLogin({
    kind: "active",
    user: { id: "u-1", nickname: "禾伙搭用户", status: "active" },
    accessToken: "at-1",
    accessExpiresAt: "2099-01-01T00:15:00.000Z",
    sessionExpiresAt: "2099-02-01T00:00:00.000Z",
  });
  await tick();
  assert.equal(getReqs().at(-1).url, "/api/v1/auth/me");
  getReqs()
    .at(-1)
    .success({
      statusCode: 200,
      data: {
        user: { id: "u-1", nickname: "禾伙搭用户", status: "active" },
        campus: {
          status: "valid",
          termId: "2026-fall",
          verifiedAt: "2026-10-25T10:00:00.000Z",
          validUntil: "2027-01-31T16:00:00.000Z",
          maskedAccountNumber: "••••56",
        },
        availability: { teaming: false },
      },
    });
  await loginPending;

  const view = await mountOverview("H5");
  try {
    const content = view.text();
    for (const line of WELCOME) assert.match(content, new RegExp(line));
    assert.match(content, /禾伙搭用户/);
    assert.match(content, /校园身份已验证/);
    assert.match(content, /校园账号 ••••56/);
    // 登录态同样没有头像下拉菜单，账号操作都在资料卡内。
    assert.equal(
      view.app.find((n) => n.props["aria-haspopup"] !== undefined),
      undefined,
    );
    assert.deepEqual(collectByRole(view.app.container, "menuitem"), []);
    assert.equal(session.favoriteCount, 1);
    assert.match(textOf(view.row("我的收藏")), /1 项/);

    // 打开修改昵称弹窗并保存
    await view.clickButton("修改昵称");
    await view.input("account-nickname", "  向阳花  ");
    await view.clickButton("保存昵称");
    await tick();

    const patchReq = getReqs().at(-1);
    assert.equal(patchReq.method, "PATCH");
    assert.equal(patchReq.url, "/api/v1/auth/me");
    assert.equal(patchReq.header.Authorization, "Bearer at-1");
    assert.deepEqual(patchReq.data, { nickname: "向阳花" });

    patchReq.success({
      statusCode: 200,
      data: {
        user: { id: "u-1", nickname: "向阳花", status: "active" },
        campus: {
          status: "valid",
          termId: "2026-fall",
          verifiedAt: "2026-10-25T10:00:00.000Z",
          validUntil: "2027-01-31T16:00:00.000Z",
        },
        availability: { teaming: false },
      },
    });
    await tick();
    await nextTick();
    assert.equal(auth.nickname, "向阳花");
    assert.match(view.text(), /账号昵称已更新/);

    // 打开账号设置 → 退出登录 → 取消二次确认不应退出
    await view.clickButton("账号设置");
    await view.clickButton("退出登录");
    assert.match(view.text(), /确认退出当前学校账号吗/);
    await view.clickButton("取消");
    assert.equal(auth.authenticated, true);

    // 确认退出失败保留远端未确认提示与重试按钮，同时保留临时收藏
    await view.clickButton("退出登录");
    await view.clickButton("确认退出登录");
    await tick();
    const logoutReq = getReqs().at(-1);
    assert.equal(logoutReq.url, "/api/v1/auth/logout");
    assert.equal(logoutReq.withCredentials, true);
    assert.equal(logoutReq.header["X-Refresh-CSRF"], "1");
    assert.equal(logoutReq.header.Authorization, undefined);
    logoutReq.fail({ errMsg: "request:fail" });
    await tick();
    await nextTick();

    assert.equal(auth.authenticated, false);
    assert.equal(auth.logoutRemoteUnconfirmed, true);
    assert.equal(session.favoriteCount, 1, "退出不得清空游客临时收藏");
    assert.match(view.text(), /远端会话未能确认撤销/);
    assert.match(textOf(view.row("我的收藏")), /1 项/);

    await view.clickButton("重试撤销远端会话");
    await tick();
    getReqs().at(-1).success({ statusCode: 204, data: "" });
    await tick();
    await nextTick();
    assert.equal(auth.logoutRemoteUnconfirmed, false);
    assert.equal(session.favoriteCount, 1);
  } finally {
    cleanup(view);
  }
});

test("入口列表样式保留 44px 触控高度、行间细线与主题焦点轮廓", () => {
  const style = overviewSource.slice(overviewSource.indexOf("<style"));
  const link = style.slice(style.indexOf(".profile-link {"));
  assert.match(link, /min-height: 44px;/, "整行触控高度至少 44px");
  assert.match(
    style,
    /\.profile-link \+ \.profile-link \{\s*border-top: 1px solid var\(--hhr-color-line\);/,
    "行间用主题细线分隔",
  );
  assert.match(
    style,
    /\.profile-link:focus-visible,\s*\.profile-link:focus-within \{\s*outline: 3px solid var\(--hhr-color-focus\);/,
    "行入口需有主题焦点轮廓",
  );
  assert.match(
    style,
    /border-radius: var\(--hhr-radius-panel\);/,
    "列表卡沿用主题圆角",
  );
  assert.match(
    style,
    /background: var\(--hhr-color-surface\);/,
    "列表卡沿用主题白底",
  );
  assert.doesNotMatch(
    style,
    /profile-stats|profile-shortcut/,
    "旧统计区与宫格已移除",
  );
  assert.doesNotMatch(overviewSource, /ProfileMenu/, "不再引用头像下拉组件");
});

test("H5 会话 401 失效退回游客时保留临时收藏且不强制跳转", async () => {
  const navigations = [];
  const getReqs = installPlatform("web");
  globalThis.uni = {
    ...globalThis.uni,
    switchTab: (o) => navigations.push(o.url),
    navigateTo: (o) => navigations.push(o.url),
    redirectTo: (o) => navigations.push(o.url),
    reLaunch: (o) => navigations.push(o.url),
  };
  setActivePinia(createPinia());
  const auth = useAuthStore();
  const session = useSessionStore();
  session.addFavorite("comp-guest-1");

  let loginError = null;
  const loginPending = auth
    .applySchoolLogin({
      kind: "active",
      user: { id: "u-1", nickname: "禾伙搭用户", status: "active" },
      accessToken: "at-expired",
      accessExpiresAt: "2099-01-01T00:15:00.000Z",
      sessionExpiresAt: "2099-02-01T00:00:00.000Z",
    })
    .catch((error) => {
      loginError = error;
    });
  await tick();
  getReqs()
    .at(-1)
    .success({
      statusCode: 401,
      data: { code: "UNAUTHORIZED", message: "expired" },
    });
  await tick();
  const last = getReqs().at(-1);
  if (last && last.url === "/api/v1/auth/refresh") {
    last.success({
      statusCode: 401,
      data: { code: "INVALID_REFRESH_TOKEN", message: "invalid" },
    });
  }
  await loginPending;
  assert.ok(loginError);
  assert.equal(auth.authenticated, false);
  assert.equal(auth.phase, "anonymous");
  assert.equal(session.favoriteCount, 1);
  assert.deepEqual(
    session.favorites.map((item) => item.id),
    ["comp-guest-1"],
  );
  assert.deepEqual(navigations, []);

  delete globalThis.uni;
  delete globalThis.getCurrentPages;
});

test("Android APP-PLUS 个人中心走 POST /auth/me 改昵称与 Bearer 退出，展示存储降级提示并保留临时收藏", async () => {
  const getReqs = installPlatform("app");
  setActivePinia(createPinia());
  const auth = useAuthStore();
  const session = useSessionStore();
  session.addFavorite("comp-android-1");

  const loginPending = auth.applySchoolLogin({
    kind: "active",
    user: { id: "u-app", nickname: "禾伙搭用户", status: "active" },
    accessToken: "at-app-1",
    refreshToken: "rt-app-1",
    accessExpiresAt: "2099-01-01T00:15:00.000Z",
    sessionExpiresAt: "2099-02-01T00:00:00.000Z",
  });
  await tick();
  getReqs()
    .at(-1)
    .success({
      statusCode: 200,
      data: {
        user: { id: "u-app", nickname: "禾伙搭用户", status: "active" },
        campus: {
          status: "valid",
          termId: "2026-fall",
          verifiedAt: "2026-10-25T10:00:00.000Z",
          validUntil: "2027-01-31T16:00:00.000Z",
        },
        availability: { teaming: false },
      },
    });
  await loginPending;

  const view = await mountOverview("APP-PLUS");
  try {
    assert.match(view.text(), /安全存储不可用.*重启应用后需要重新登录/);

    await view.clickButton("修改昵称");
    await view.input("account-nickname", "  禾小苗二号  ");
    await view.clickButton("保存昵称");
    await tick();

    const postMeReq = getReqs().at(-1);
    assert.equal(postMeReq.method, "POST");
    assert.equal(postMeReq.url, "/api/v1/auth/me");
    assert.equal(postMeReq.header.Authorization, "Bearer at-app-1");
    assert.deepEqual(postMeReq.data, { nickname: "禾小苗二号" });
    postMeReq.success({
      statusCode: 200,
      data: {
        user: { id: "u-app", nickname: "禾小苗二号", status: "active" },
        campus: {
          status: "valid",
          termId: "2026-fall",
          verifiedAt: "2026-10-25T10:00:00.000Z",
          validUntil: "2027-01-31T16:00:00.000Z",
        },
        availability: { teaming: false },
      },
    });
    await tick();
    await nextTick();
    assert.equal(auth.nickname, "禾小苗二号");
    assert.match(view.text(), /账号昵称已更新/);

    await view.clickButton("账号设置");
    await view.clickButton("退出登录");
    await view.clickButton("确认退出登录");
    await tick();
    const logoutReq = getReqs().at(-1);
    assert.equal(logoutReq.method, "POST");
    assert.equal(logoutReq.url, "/api/v1/auth/logout");
    assert.equal(logoutReq.header.Authorization, "Bearer at-app-1");
    assert.equal(logoutReq.header["X-Refresh-CSRF"], undefined);
    assert.equal(logoutReq.withCredentials, undefined);
    logoutReq.success({ statusCode: 204, data: "" });
    await tick();
    await nextTick();

    assert.equal(auth.authenticated, false);
    assert.equal(session.favoriteCount, 1);
  } finally {
    cleanup(view);
  }
});

test("H5 登录态读取只读学校资料与个人补充资料，支持编辑、清空与保存，并明确不作在读证明", async () => {
  const getReqs = installPlatform("web");
  setActivePinia(createPinia());
  const auth = useAuthStore();

  const loginPending = auth.applySchoolLogin({
    kind: "active",
    user: { id: "u-stu", nickname: "禾伙搭用户", status: "active" },
    accessToken: "at-stu",
    accessExpiresAt: "2099-01-01T00:15:00.000Z",
    sessionExpiresAt: "2099-02-01T00:00:00.000Z",
  });
  await tick();
  getReqs()
    .at(-1)
    .success({
      statusCode: 200,
      data: {
        user: { id: "u-stu", nickname: "禾伙搭用户", status: "active" },
        campus: {
          status: "valid",
          termId: "2026-fall",
          verifiedAt: null,
          validUntil: null,
        },
        availability: { teaming: false },
      },
    });
  await loginPending;

  const view = await mountOverview("H5");
  try {
    await tick();
    const stuReq = getReqs().find(
      (r) => r.url === "/api/v1/auth/student-profile",
    );
    assert.ok(stuReq, "挂载后应请求学生资料");
    assert.equal(stuReq.method, "GET");
    stuReq.success({
      statusCode: 200,
      data: {
        campusProfile: {
          name: "学生姓名示例",
          accountNumber: "202400001",
          enrollmentYear: 2024,
          source: "sicau_cas",
          updatedAt: "2026-10-25T10:00:00.000Z",
        },
        campusProfileUnavailable: false,
        editableProfile: {
          collegeId: null,
          major: null,
          className: null,
          updatedAt: null,
        },
      },
    });
    await tick();
    await nextTick();

    const content = view.text();
    assert.match(content, /校园认证信息/);
    assert.match(content, /仅本人可见/);
    assert.match(content, /不作为在读证明/);
    assert.match(content, /学生姓名示例/);
    assert.match(content, /••••01/);
    assert.equal(
      treeContainsText(view.app.container, "202400001"),
      false,
      "默认渲染与无障碍文本中不得包含完整学号",
    );
    assert.match(content, /2024 级/);
    assert.match(content, /个人补充资料/);
    assert.match(content, /待完善/);
    assert.match(content, /0 \/ 3/);
    assert.doesNotMatch(content, /会话示例：/, "登录态不混用游客示例资料");

    // 主动操作查看完整学号并可再次隐藏
    await view.clickButton("查看完整学号");
    assert.match(view.text(), /202400001/);
    await view.clickButton("隐藏完整学号");
    assert.equal(treeContainsText(view.app.container, "202400001"), false);

    // 编辑并保存学院、专业、班级（满 3/3 后切换为已完善，隐藏进度与引导）
    await view.clickButton("完善个人资料");
    await view.pick("student-collegeId", "information-engineering");
    await view.input("student-major", "  计算机科学与技术  ");
    await view.input("student-className", "  计科2401  ");
    await view.clickButton("保存资料");
    await tick();

    const patchReq = getReqs().at(-1);
    assert.equal(patchReq.method, "PATCH");
    assert.equal(patchReq.url, "/api/v1/auth/student-profile");
    assert.deepEqual(patchReq.data, {
      collegeId: "information-engineering",
      major: "计算机科学与技术",
      className: "计科2401",
    });
    patchReq.success({
      statusCode: 200,
      data: {
        campusProfile: {
          name: "学生姓名示例",
          accountNumber: "202400001",
          enrollmentYear: 2024,
          source: "sicau_cas",
          updatedAt: "2026-10-25T10:00:00.000Z",
        },
        campusProfileUnavailable: false,
        editableProfile: {
          collegeId: "information-engineering",
          major: "计算机科学与技术",
          className: "计科2401",
          updatedAt: "2026-10-25T10:05:00.000Z",
        },
      },
    });
    await tick();
    await nextTick();
    assert.match(view.text(), /已完善/);
    assert.doesNotMatch(view.text(), /资料完善度/);
    assert.doesNotMatch(view.text(), /自主填写 · 仅本人可见/);
    assert.match(view.text(), /信息工程学院/);
    assert.match(view.text(), /计算机科学与技术/);
    assert.match(view.text(), /计科2401/);

    // 清空三项选填字段；同时校验超过 60 字不会发出保存请求
    await view.clickButton("编辑个人资料");
    await view.input("student-major", "专".repeat(61));
    await view.clickButton("保存资料");
    await nextTick();
    assert.match(view.text(), /专业名称最多 60 个字/);
    assert.equal(getReqs().at(-1), patchReq, "前端超长校验失败不得发请求");

    await view.pick("student-collegeId", "");
    await view.input("student-major", "   ");
    await view.input("student-className", "");
    await view.clickButton("保存资料");
    await tick();
    const clearReq = getReqs().at(-1);
    assert.deepEqual(clearReq.data, {
      collegeId: null,
      major: null,
      className: null,
    });
    clearReq.success({
      statusCode: 200,
      data: {
        campusProfile: {
          name: "学生姓名示例",
          accountNumber: "202400001",
          enrollmentYear: 2024,
          source: "sicau_cas",
          updatedAt: "2026-10-25T10:00:00.000Z",
        },
        campusProfileUnavailable: false,
        editableProfile: {
          collegeId: null,
          major: null,
          className: null,
          updatedAt: "2026-10-25T10:06:00.000Z",
        },
      },
    });
    await tick();
    await nextTick();
    assert.doesNotMatch(view.text(), /计科2401/);
  } finally {
    cleanup(view);
  }
});

test("学生资料读取失败时禁止打开编辑弹窗，防止空草稿覆盖服务端原有资料", async () => {
  const getReqs = installPlatform("web");
  setActivePinia(createPinia());
  const auth = useAuthStore();

  const loginPending = auth.applySchoolLogin({
    kind: "active",
    user: { id: "u-err", nickname: "禾伙搭用户", status: "active" },
    accessToken: "at-err",
    accessExpiresAt: "2099-01-01T00:15:00.000Z",
    sessionExpiresAt: "2099-02-01T00:00:00.000Z",
  });
  await tick();
  getReqs()
    .at(-1)
    .success({
      statusCode: 200,
      data: {
        user: { id: "u-err", nickname: "禾伙搭用户", status: "active" },
        campus: {
          status: "valid",
          termId: null,
          verifiedAt: null,
          validUntil: null,
        },
        availability: { teaming: false },
      },
    });
  await loginPending;

  const view = await mountOverview("H5");
  try {
    await tick();
    const stuReq = getReqs().find(
      (r) => r.url === "/api/v1/auth/student-profile",
    );
    stuReq.fail({ errMsg: "request:fail" });
    await tick();
    await nextTick();
    const disabledEditBtn = view.app.find(
      (n) =>
        (n.type === "button" || n.props.role === "button") &&
        textOf(n).includes("待资料读取完成后可编辑"),
    );
    assert.ok(disabledEditBtn);
    assert.equal(disabledEditBtn.props["aria-disabled"], true);
  } finally {
    cleanup(view);
  }
});

test("Android APP-PLUS 走 POST /auth/student-profile，空年份/历史空资料安全展示且退出后清空", async () => {
  const getReqs = installPlatform("app");
  setActivePinia(createPinia());
  const auth = useAuthStore();

  const loginPending = auth.applySchoolLogin({
    kind: "active",
    user: { id: "u-old", nickname: "禾伙搭用户", status: "active" },
    accessToken: "at-old",
    refreshToken: "rt-old",
    accessExpiresAt: "2099-01-01T00:15:00.000Z",
    sessionExpiresAt: "2099-02-01T00:00:00.000Z",
  });
  await tick();
  getReqs()
    .at(-1)
    .success({
      statusCode: 200,
      data: {
        user: { id: "u-old", nickname: "禾伙搭用户", status: "active" },
        campus: {
          status: "unverified",
          termId: null,
          verifiedAt: null,
          validUntil: null,
        },
        availability: { teaming: false },
      },
    });
  await loginPending;

  const view = await mountOverview("APP-PLUS");
  try {
    await tick();
    const stuReq = getReqs().find(
      (r) => r.url === "/api/v1/auth/student-profile",
    );
    assert.ok(stuReq);
    stuReq.success({
      statusCode: 200,
      data: {
        campusProfile: null,
        campusProfileUnavailable: true,
        editableProfile: {
          collegeId: null,
          major: null,
          className: null,
          updatedAt: null,
        },
      },
    });
    await tick();
    await nextTick();
    assert.match(
      view.text(),
      /历史登录账号暂未记录学校身份资料|暂未同步学校身份资料/,
    );

    await view.clickButton("完善个人资料");
    await view.pick("student-collegeId", "information-engineering", 1);
    await view.input("student-major", "物联网工程");
    await view.clickButton("保存资料");
    await tick();

    const postReq = getReqs().at(-1);
    assert.equal(postReq.method, "POST");
    assert.equal(postReq.url, "/api/v1/auth/student-profile");
    postReq.success({
      statusCode: 200,
      data: {
        campusProfile: {
          name: "研究生或职工示例",
          accountNumber: "10001",
          enrollmentYear: null,
          source: "sicau_cas",
          updatedAt: "2026-10-25T10:00:00.000Z",
        },
        campusProfileUnavailable: false,
        editableProfile: {
          collegeId: "agriculture",
          major: "物联网工程",
          className: null,
          updatedAt: "2026-10-25T10:06:00.000Z",
        },
      },
    });
    await tick();
    await nextTick();
    assert.match(view.text(), /研究生或职工示例/);
    assert.match(view.text(), /未识别/);
    assert.match(view.text(), /农学院/);
    assert.match(view.text(), /物联网工程/);
    assert.match(view.text(), /2 \/ 3/);

    // 退出登录立刻清理学生资料
    await view.clickButton("账号设置");
    await view.clickButton("退出登录");
    await view.clickButton("确认退出登录");
    await tick();
    getReqs().at(-1).success({ statusCode: 204, data: "" });
    await tick();
    assert.equal(auth.studentProfile, null);
  } finally {
    cleanup(view);
  }
});

test("纯模型函数覆盖学号脱敏边界、0/1/2/3 计数与加载/失败/认证角标映射", () => {
  assert.equal(maskStudentNumber(null), "暂无");
  assert.equal(maskStudentNumber("   "), "暂无");
  assert.equal(maskStudentNumber("1"), "••••");
  assert.equal(maskStudentNumber("12"), "••••");
  assert.equal(maskStudentNumber("1234"), "••34");
  assert.equal(maskStudentNumber("202400001"), "••••01");

  assert.equal(countFilledStudentFields(null), 0);
  assert.equal(
    countFilledStudentFields({
      collegeId: " ",
      major: null,
      className: "",
      updatedAt: null,
    }),
    0,
  );
  assert.equal(
    countFilledStudentFields({
      collegeId: "agriculture",
      major: null,
      className: "",
      updatedAt: null,
    }),
    1,
  );
  assert.equal(
    countFilledStudentFields({
      collegeId: "agriculture",
      major: "农学",
      className: null,
      updatedAt: null,
    }),
    2,
  );
  assert.equal(
    countFilledStudentFields({
      collegeId: "agriculture",
      major: "农学",
      className: "2401",
      updatedAt: null,
    }),
    3,
  );

  assert.equal(
    resolveSupplementaryBadge({
      pending: true,
      hasData: false,
      hasError: false,
      filledCount: 0,
    }).label,
    "读取中",
  );
  assert.equal(
    resolveSupplementaryBadge({
      pending: false,
      hasData: false,
      hasError: true,
      filledCount: 0,
    }).label,
    "读取失败",
  );
  assert.equal(
    resolveSupplementaryBadge({
      pending: false,
      hasData: true,
      hasError: false,
      filledCount: 2,
    }).label,
    "待完善",
  );
  assert.equal(
    resolveSupplementaryBadge({
      pending: false,
      hasData: true,
      hasError: false,
      filledCount: 3,
    }).label,
    "已完善",
  );

  assert.equal(
    resolveStudentAuthBadge({
      pending: false,
      hasData: true,
      hasError: false,
      campusStatus: "expired",
      campusUnavailable: false,
    }).label,
    "已过期",
  );
  assert.equal(
    resolveStudentAuthBadge({
      pending: false,
      hasData: true,
      hasError: false,
      campusStatus: "unverified",
      campusUnavailable: true,
    }).label,
    "未认证",
  );
});

test("学生资料加载中与读取失败不得显示 0/3 或待完善，且学号显隐在页面隐藏/换号/退出后重置", async () => {
  const getReqs = installPlatform("web");
  setActivePinia(createPinia());
  const auth = useAuthStore();

  const loginPending = auth.applySchoolLogin({
    kind: "active",
    user: { id: "u-a", nickname: "账号甲", status: "active" },
    accessToken: "at-a",
    accessExpiresAt: "2099-01-01T00:15:00.000Z",
    sessionExpiresAt: "2099-02-01T00:00:00.000Z",
  });
  await tick();
  getReqs()
    .at(-1)
    .success({
      statusCode: 200,
      data: {
        user: { id: "u-a", nickname: "账号甲", status: "active" },
        campus: {
          status: "expired",
          termId: "2026-fall",
          verifiedAt: "2026-01-01T00:00:00.000Z",
          validUntil: "2026-09-01T00:00:00.000Z",
          maskedAccountNumber: "••••88",
        },
        availability: { teaming: false },
      },
    });
  await loginPending;

  const view = await mountOverview("H5");
  try {
    await tick();
    await nextTick();
    // 加载中：不把无数据当成 0/3
    assert.match(view.text(), /读取中/);
    assert.match(view.text(), /校园身份已过期/);
    assert.doesNotMatch(view.text(), /0 \/ 3/);
    assert.doesNotMatch(view.text(), /待完善/);

    // 请求失败：不显示 0/3，保留重试按钮与禁用编辑
    const stuReq1 = getReqs().find(
      (r) => r.url === "/api/v1/auth/student-profile",
    );
    stuReq1.fail({ errMsg: "request:fail" });
    await tick();
    await nextTick();
    assert.match(view.text(), /读取失败/);
    assert.doesNotMatch(view.text(), /0 \/ 3/);
    assert.doesNotMatch(view.text(), /待完善/);

    // 重试成功（1/3）
    await view.clickButton("重新读取学生资料");
    await tick();
    const stuReq2 = getReqs().at(-1);
    assert.equal(stuReq2.url, "/api/v1/auth/student-profile");
    stuReq2.success({
      statusCode: 200,
      data: {
        campusProfile: {
          name: "学生甲",
          accountNumber: "202300088",
          enrollmentYear: 2023,
          source: "sicau_cas",
          updatedAt: "2026-10-25T10:00:00.000Z",
        },
        campusProfileUnavailable: false,
        editableProfile: {
          collegeId: "science",
          major: null,
          className: null,
          updatedAt: null,
        },
      },
    });
    await tick();
    await nextTick();
    assert.match(view.text(), /1 \/ 3/);
    assert.equal(treeContainsText(view.app.container, "202300088"), false);

    // 键盘 Space 查看完整学号，触发页面隐藏后自动重置
    const toggleBtn = view.app.find(
      (n) => n.props["aria-label"] === "查看完整学号",
    );
    assert.ok(toggleBtn);
    keydown(toggleBtn, " ");
    await nextTick();
    assert.match(view.text(), /202300088/);

    for (const cb of globalThis.__formPageHooks ?? []) cb();
    await nextTick();
    assert.equal(
      treeContainsText(view.app.container, "202300088"),
      false,
      "页面隐藏后应自动重新脱敏",
    );

    // 再次查看后切换账号，应重置为脱敏
    await view.clickButton("查看完整学号");
    assert.match(view.text(), /202300088/);

    const loginB = auth.applySchoolLogin({
      kind: "active",
      user: { id: "u-b", nickname: "账号乙", status: "active" },
      accessToken: "at-b",
      accessExpiresAt: "2099-01-01T00:15:00.000Z",
      sessionExpiresAt: "2099-02-01T00:00:00.000Z",
    });
    await tick();
    const meReqB = getReqs().findLast((r) => r.url === "/api/v1/auth/me");
    assert.ok(meReqB);
    meReqB.success({
      statusCode: 200,
      data: {
        user: { id: "u-b", nickname: "账号乙", status: "active" },
        campus: {
          status: "valid",
          termId: "2026-fall",
          verifiedAt: "2026-10-25T10:00:00.000Z",
          validUntil: "2027-01-31T16:00:00.000Z",
          maskedAccountNumber: "••••99",
        },
        availability: { teaming: false },
      },
    });
    await loginB;
    await tick();
    const stuReqB = getReqs().findLast(
      (r) => r.url === "/api/v1/auth/student-profile",
    );
    assert.ok(stuReqB);
    stuReqB.success({
      statusCode: 200,
      data: {
        campusProfile: {
          name: "学生乙",
          accountNumber: "202500099",
          enrollmentYear: 2025,
          source: "sicau_cas",
          updatedAt: "2026-10-25T10:00:00.000Z",
        },
        campusProfileUnavailable: false,
        editableProfile: {
          collegeId: null,
          major: null,
          className: null,
          updatedAt: null,
        },
      },
    });
    await tick();
    await nextTick();
    assert.equal(
      treeContainsText(view.app.container, "202500099"),
      false,
      "切换账号后新学号必须默认脱敏",
    );
    assert.match(view.text(), /••••99/);
  } finally {
    cleanup(view);
  }
});
