import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { extname } from "node:path";
import { preprocess } from "./component-host.mjs";

const read = (path) =>
  readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

const loader = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && !extname(specifier)) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(url)) return next(url.href, context);
    }
    return next(specifier, context);
  },
});
after(() => loader.deregister());

test("H5 与 Android 登录、注册及校园认证入口均挂载统一学校登录面板，且无旧微信与占位组件", () => {
  for (const [file, entry] of [
    ["pages/auth/login.vue", 'entry="login"'],
    ["pages/auth/register.vue", 'entry="register"'],
    ["pages/campus/index.vue", 'entry="campus"'],
  ]) {
    const source = read(file);
    for (const platform of ["H5", "APP-PLUS"]) {
      const view = preprocess(source, platform);
      assert.match(view, /<AuthBrandLayout>/, `${file} ${platform}`);
      assert.match(view, /<SchoolLoginPanel/, `${file} ${platform}`);
      assert.match(view, new RegExp(entry), `${file} ${platform}`);
      assert.doesNotMatch(
        view,
        /WechatLoginPanel|AuthPendingNotice|AuthForm/,
        `${file} ${platform}`,
      );
    }
  }
});

test("统一登录页地址只携带合法返回目标", async () => {
  const { withQuery } = await import("../src/navigation/navigate.ts");
  const { routePath } = await import("../src/navigation/routes.ts");
  assert.equal(
    withQuery(routePath("login"), { returnTo: "team-new" }),
    "/pages/auth/login?returnTo=team-new",
  );
  assert.equal(withQuery(routePath("login")), "/pages/auth/login");
});

test("返回目标只接受注册表内的平台页面", async () => {
  const { resolveReturnTarget } =
    await import("../src/navigation/return-target.ts");
  assert.equal(resolveReturnTarget("team-new"), "team-new");
  assert.equal(resolveReturnTarget("/pages/teams/new"), "team-new");
  assert.equal(
    resolveReturnTarget("/pages/home/competition?id=abc"),
    "competition-detail",
  );
  for (const raw of [
    "https://evil.example.com",
    "//evil.example.com",
    "weixin://dl/business",
    "javascript:alert(1)",
    "login",
    "register",
    "not-found",
    "pages/unknown/index",
    "",
    null,
    42,
  ])
    assert.equal(resolveReturnTarget(raw), null, String(raw));
});

test("AuthBrandLayout 移除品牌下方单独返回首页文字按钮，保留顶栏返回与品牌标识链接", () => {
  const source = read("layouts/AuthBrandLayout.vue");
  for (const platform of ["H5", "APP-PLUS"]) {
    const view = preprocess(source, platform);
    assert.match(view, /@click="handleTopBack"/, `${platform} back button`);
    assert.match(view, /class="brand-link"/, `${platform} brand link`);
    assert.match(
      view,
      /aria-label="禾伙搭，返回首页"/,
      `${platform} brand aria-label`,
    );
    assert.doesNotMatch(
      view,
      /auth-home-row|auth-home-link|>返回首页</,
      `${platform} standalone return-home text link removed`,
    );
  }
});
