import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { nextTick } from "vue";
import { colleges as domainColleges } from "@hehuoda/client-domain/colleges";
import { colleges, collegeShortNames } from "../src/data/colleges.ts";
import { dialogStack } from "../src/navigation/dialog-stack.ts";
import { mount, textOf } from "./component-host.mjs";

const card = "../src/components/CompetitionFilterCard.vue";
const sheet = "../src/components/CollegeSelectSheet.vue";
const emblem = "../src/components/CollegeEmblem.vue";
// APP-PLUS 分支用 uni.getWindowInfo / onWindowResize 计算弹窗可视高度，
// 与 form-dialog-back.test.mjs 一致：测试宿主只提供最小桩。
globalThis.uni = {
  getWindowInfo: () => ({ windowHeight: 667 }),
  onWindowResize() {},
  offWindowResize() {},
};
function nodes(root, predicate) {
  return [
    ...(predicate(root) ? [root] : []),
    ...root.children.flatMap((child) => nodes(child, predicate)),
  ];
}
const byClass = (app, name) =>
  nodes(app.container, (node) =>
    String(node.props.class).split(/\s+/).includes(name),
  );
const railItem = (app, id) =>
  nodes(app.container, (node) => node.props["data-college-id"] === id)[0];
// 只数学院项，状态胶囊与「全选」开关也带 aria-pressed。
const pressed = (app) =>
  nodes(
    app.container,
    (node) =>
      Boolean(node.props["data-college-id"]) &&
      node.props["aria-pressed"] === true,
  ).length;
const click = async (app, props, node) => {
  node.props.onClick({ stopPropagation() {} });
  app.render(props());
  await nextTick();
};

test("展示资源目录与共享业务目录顺序、名称完全一致，每院都有不超过四字的简称", () => {
  assert.deepEqual(
    colleges.map(({ id, name }) => ({ id, name })),
    domainColleges,
  );
  for (const college of colleges) {
    const short = collegeShortNames[college.id];
    assert.ok(short && short.length <= 4, `${college.id} 简称 ${short}`);
  }
  assert.equal(new Set(Object.values(collegeShortNames)).size, 27);
});

test("学院选择圆框裁切铺满型院徽，保留易裁损图案与首字回退", async () => {
  const styles = readFileSync(new URL(emblem, import.meta.url), "utf8");
  const pickerRule =
    styles.match(/\.college-emblem--picker\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.match(pickerRule, /border-radius:\s*50%/);
  assert.match(pickerRule, /overflow:\s*hidden/);
  // 白色圆底会在未铺满时露出白月牙，必须换成主题底色。
  assert.doesNotMatch(pickerRule, /background:\s*var\(--hhr-color-surface\)/);

  // 图案贴到画布边缘的素材只能非等比铺满，否则 aspectFill 会裁掉图案本身。
  const stretch = ["economics", "information-engineering", "life-science"];

  for (const platform of ["H5", "APP-PLUS"]) {
    const app = await mount(
      emblem,
      { collegeId: "agriculture", picker: true, compact: true },
      platform,
    );
    const picture = () => byClass(app, "resource-image__picture")[0];
    assert.equal(picture().props.mode, "aspectFill");
    assert.equal(byClass(app, "college-emblem__image--fill").length, 1);
    for (const college of colleges.filter((item) => item.emblem)) {
      app.render({ collegeId: college.id, picker: true });
      await nextTick();
      // 白色透明院徽裁切会切掉图案，深色圆底已足够，保留完整缩放。
      const expected =
        college.whiteArtwork || college.id === "arts-media"
          ? "aspectFit"
          : stretch.includes(college.id)
            ? "scaleToFill"
            : "aspectFill";
      assert.equal(picture().props.mode, expected, college.id);
      assert.equal(byClass(app, "college-emblem__image--fill").length, 1);
      assert.equal(
        byClass(app, "college-emblem__image--inset").length,
        Number(college.id === "arts-media"),
      );
    }
    // 浅色图案靠深色圆底拉开对比，白色院徽本身就是深底。
    for (const collegeId of [
      "resources",
      "science",
      ...colleges.filter((item) => item.whiteArtwork).map((item) => item.id),
    ]) {
      app.render({ collegeId, picker: true });
      await nextTick();
      assert.equal(byClass(app, "college-emblem--white").length, 1, collegeId);
    }
    app.render({ collegeId: "law", picker: true });
    await nextTick();
    assert.equal(byClass(app, "college-emblem--white").length, 0);
    // 带不透明白底的素材用 multiply 融入圆底，不露出白色画布。
    for (const collegeId of ["economics", "life-science"]) {
      app.render({ collegeId, picker: true });
      await nextTick();
      assert.equal(
        byClass(app, "college-emblem__image--blend").length,
        1,
        collegeId,
      );
    }
    app.render({ collegeId: "agriculture" });
    await nextTick();
    assert.equal(picture().props.mode, "aspectFit");
    app.render({ collegeId: "civil-engineering", picker: true });
    await nextTick();
    assert.equal(picture(), undefined);
    assert.equal(
      textOf(byClass(app, "resource-image__fallback--initial")[0]),
      "土",
    );
    app.unmount();
  }
});

for (const platform of ["H5", "APP-PLUS"]) {
  test(`${platform}：筛选卡顶部入口按选择状态显示全部学院 / 已选 N 项 / 选择学院，打开弹窗`, async () => {
    const opened = [];
    let hosts = "all";
    const props = () => ({
      hosts,
      status: "",
      search: "",
      committed: "",
      "onUpdate:hosts": (next) => (hosts = next),
      onOpenColleges: () => opened.push(hosts),
    });
    const app = await mount(card, props(), platform);
    const entry = () => byClass(app, "filter-card__entry")[0];
    const more = () =>
      nodes(
        app.container,
        (node) => node.props["aria-label"] === "更多学院",
      )[0];
    assert.match(textOf(entry()), /全部学院 ›/);
    entry().props.onClick();
    more().props.onKeydown({ key: "Enter", preventDefault() {} });
    await click(app, props, railItem(app, "law"));
    assert.match(textOf(entry()), /已选 1 项 ›/);
    assert.equal(pressed(app), 1);
    await click(app, props, railItem(app, "science"));
    assert.match(textOf(entry()), /已选 2 项 ›/);
    // 再次点选取消；「全部」恢复 all。
    await click(app, props, railItem(app, "law"));
    assert.deepEqual(hosts, ["science"]);
    await click(app, props, byClass(app, "rail-item--all")[0]);
    assert.equal(hosts, "all");
    assert.equal(pressed(app), 0);
    assert.equal(opened.length, 2);
    // 零选：从自选逐个取消到空。
    await click(app, props, railItem(app, "law"));
    await click(app, props, railItem(app, "law"));
    assert.deepEqual(hosts, []);
    assert.match(textOf(entry()), /选择学院 ›/);
    app.unmount();
  });

  test(`${platform}：横滑轨含全部、27 院与更多，院名单行简称且完整名称在 aria-label`, async () => {
    const app = await mount(
      card,
      { hosts: "all", status: "", search: "", committed: "" },
      platform,
    );
    const items = byClass(app, "rail-item");
    assert.equal(items.length, 29);
    assert.equal(
      nodes(app.container, (n) => n.props["data-college-id"]).length,
      27,
    );
    assert.match(textOf(railItem(app, "veterinary-medicine")), /动医学院/);
    assert.equal(
      railItem(app, "veterinary-medicine").props["aria-label"],
      "动物医学院",
    );
    // 无 PNG 的学院用文字圆章兜底，仍可点选。
    assert.match(textOf(railItem(app, "civil-engineering")), /土/);
    const scroll = byClass(app, "filter-card__rail")[0];
    assert.equal(scroll.type, "scroll-view");
    assert.ok("scroll-x" in scroll.props);
    app.unmount();
  });

  test(`${platform}：横滑轨右缘遮罩在滚到末端时淡出，回滚后恢复`, async () => {
    const app = await mount(
      card,
      { hosts: "all", status: "", search: "", committed: "" },
      platform,
    );
    const wraps = () => byClass(app, "filter-card__rail-wrap");
    const scroll = byClass(app, "filter-card__rail")[0];
    assert.ok(!String(wraps()[0].props.class).includes("is-at-end"));
    scroll.props.onScrolltolower({ detail: { scrollLeft: 420 } });
    await nextTick();
    assert.ok(String(wraps()[0].props.class).includes("is-at-end"));
    scroll.props.onScroll({ detail: { scrollLeft: 300 } });
    await nextTick();
    assert.ok(!String(wraps()[0].props.class).includes("is-at-end"));
    scroll.props.onScrolltolower({ detail: { scrollLeft: 420 } });
    await nextTick();
    scroll.props.onScroll({ detail: { scrollLeft: 418 } });
    await nextTick();
    assert.ok(String(wraps()[0].props.class).includes("is-at-end"));
    // 状态胶囊轨同样有遮罩。
    assert.equal(wraps().length, 2);
    app.unmount();
  });

  test(`${platform}：状态胶囊为全部加五个真实状态，激活态用 aria-pressed 表达`, async () => {
    const changes = [];
    let status = "open";
    const props = () => ({
      hosts: "all",
      status,
      search: "",
      committed: "",
      "onUpdate:status": (next) => {
        changes.push(next);
        status = next;
      },
    });
    const app = await mount(card, props(), platform);
    const pills = () => byClass(app, "status-pill");
    assert.deepEqual(
      pills().map((pill) => textOf(pill)),
      [
        "全部",
        "报名时段内",
        "尚未开始",
        "已截止",
        "待公布 / 待核对",
        "时间待核对",
      ],
    );
    assert.equal(pills()[1].props["aria-pressed"], true);
    assert.equal(
      pills().filter((pill) => pill.props["aria-pressed"] === true).length,
      1,
    );
    pills()[3].props.onKeydown({ key: " ", preventDefault() {} });
    app.render(props());
    await nextTick();
    assert.deepEqual(changes, ["closed"]);
    assert.ok(String(pills()[3].props.class).includes("is-active"));
    assert.ok(!String(pills()[1].props.class).includes("is-active"));
    app.unmount();
  });

  test(`${platform}：搜索输入防抖提交，选词期间不提交，清空与搜索按钮立即提交`, async (t) => {
    t.mock.timers.enable();
    const searches = [];
    const updates = [];
    let search = "";
    let committed = "";
    const props = () => ({
      hosts: "all",
      status: "",
      search,
      committed,
      "onUpdate:search": (next) => {
        updates.push(next);
        search = next;
      },
      onSearch: (value) => {
        searches.push(value);
        committed = value;
      },
    });
    const app = await mount(card, props(), platform);
    const input = () => byClass(app, "search-box__input")[0];
    const box = () => byClass(app, "filter-card__search-box")[0];
    const submitButton = () => byClass(app, "search-box__submit")[0];
    assert.equal(input().type, "input");
    assert.equal(
      input().props.confirmHold,
      platform === "H5" ? true : undefined,
    );
    assert.equal(input().props.onConfirm === undefined, platform === "H5");
    assert.equal(input().props.onKeydown, undefined);
    input().props.onInput({ detail: { value: "春" } });
    app.render(props());
    await nextTick();
    t.mock.timers.tick(279);
    assert.deepEqual(searches, []);
    t.mock.timers.tick(1);
    assert.deepEqual(searches, ["春"]);
    assert.ok(box(), "搜索框存在");
    input().props.onCompositionstart();
    input().props.onInput({ detail: { value: "春中文" } });
    t.mock.timers.tick(280);
    assert.deepEqual(searches, ["春"], "选词期间不提交");
    input().props.onCompositionend();
    t.mock.timers.tick(280);
    assert.deepEqual(searches, ["春", "春中文"]);
    app.render(props());
    await nextTick();
    if (platform === "APP-PLUS") input().props.onConfirm();
    else submitButton().props.onClick();
    assert.deepEqual(searches, ["春", "春中文", "春中文"]);
    app.render(props());
    await nextTick();
    const clear = () =>
      nodes(
        app.container,
        (node) => node.props["aria-label"] === "清空关键词",
      )[0];
    assert.ok(clear(), "有输入时显示清空按钮");
    clear().props.onClick();
    app.render(props());
    await nextTick();
    assert.deepEqual(searches, ["春", "春中文", "春中文", ""]);
    assert.equal(clear(), undefined, "清空后隐藏清空按钮");
    input().props.onInput({ detail: { value: "夏" } });
    app.render(props());
    await nextTick();
    submitButton().props.onClick();
    assert.equal(searches.at(-1), "夏");
    assert.deepEqual(updates, ["春", "春中文", "", "夏"]);
    app.unmount();
  });

  test(`${platform}：首次从地址回填的关键词可立即提交`, async () => {
    const searches = [];
    const app = await mount(
      card,
      {
        hosts: "all",
        status: "",
        search: "生命",
        committed: "生命",
        onSearch: (value) => searches.push(value),
      },
      platform,
    );
    const input = byClass(app, "search-box__input")[0];
    if (platform === "APP-PLUS") input.props.onConfirm();
    else byClass(app, "search-box__submit")[0].props.onClick();
    assert.deepEqual(searches, ["生命"]);
    app.unmount();
  });

  test(`${platform}：底部弹窗草稿独立于已生效选择，仅确定提交，关闭与硬件返回丢弃草稿`, async () => {
    const confirms = [];
    const closes = [];
    let selection = ["law"];
    let open = true;
    const props = () => ({
      open,
      selection,
      onConfirm: (next) => confirms.push(next),
      onClose: () => closes.push("close"),
    });
    const app = await mount(sheet, props(), platform);
    const cells = () =>
      nodes(app.container, (node) => Boolean(node.props["data-college-id"]));
    assert.equal(cells().length, 27);
    assert.equal(byClass(app, "college-emblem--picker").length, 27);
    assert.equal(byClass(app, "college-emblem--compact").length, 0);
    assert.equal(pressed(app), 1);
    assert.equal(dialogStack.has(), true);
    // 草稿多选不立即生效。
    await click(app, props, railItem(app, "science"));
    assert.equal(pressed(app), 2);
    assert.deepEqual(confirms, []);
    assert.deepEqual(selection, ["law"]);
    // 全选 / 取消全选 / 重置只改草稿。
    const all = () => byClass(app, "sheet__all")[0];
    await click(app, props, all());
    assert.equal(pressed(app), 27);
    assert.match(textOf(all()), /取消全选/);
    await click(app, props, all());
    assert.equal(pressed(app), 0);
    await click(app, props, byClass(app, "sheet__reset")[0]);
    assert.equal(pressed(app), 27);
    assert.deepEqual(confirms, []);
    // 硬件返回走弹窗栈：只关闭，不提交。
    assert.equal(dialogStack.closeTop(), "closed");
    open = false;
    app.render(props());
    await nextTick();
    assert.equal(dialogStack.has(), false);
    assert.deepEqual(confirms, []);
    assert.deepEqual(closes, ["close"]);
    // 重新打开从已生效选择初始化草稿，确定后提交。
    open = true;
    app.render(props());
    await nextTick();
    assert.equal(pressed(app), 1);
    await click(app, props, railItem(app, "science"));
    byClass(app, "sheet__confirm")[0].props.onClick();
    assert.deepEqual(confirms, [["science", "law"]]);
    app.unmount();
    assert.equal(dialogStack.has(), false);
  });

  test(`${platform}：弹窗本地搜索按完整院名过滤，无匹配时提示，空选可以确定`, async () => {
    const confirms = [];
    const app = await mount(
      sheet,
      { open: true, selection: "all", onConfirm: (v) => confirms.push(v) },
      platform,
    );
    const input = () => byClass(app, "sheet__search-input")[0];
    const cells = () =>
      nodes(app.container, (node) => Boolean(node.props["data-college-id"]));
    const type = async (value) => {
      input().props.onInput({ detail: { value } });
      await nextTick();
    };
    await type("信息");
    assert.equal(cells().length, 1);
    assert.equal(
      cells()[0].props["data-college-id"],
      "information-engineering",
    );
    assert.match(textOf(cells()[0]), /信息工程学院/);
    await type("zzz");
    assert.equal(cells().length, 0);
    assert.match(textOf(app.container), /未找到匹配「zzz」的学院/);
    await type("");
    await click(
      app,
      () => ({
        open: true,
        selection: "all",
        onConfirm: (v) => confirms.push(v),
      }),
      byClass(app, "sheet__all")[0],
    );
    byClass(app, "sheet__confirm")[0].props.onClick();
    assert.deepEqual(confirms, [[]]);
    app.unmount();
  });

  test(`${platform}：滚动区不遮住底部操作条，内层滚动交给 uni-scroll-view`, () => {
    // uni H5 的 scroll-view 把内层高度按内容计算并继承外层 max-height，
    // 只用 max-height 时网格会盖住「重置 / 确定」；这里锁定外层固定高度、内层绝对定位。
    const source = readFileSync(
      new URL("../src/components/CollegeSelectSheet.vue", import.meta.url),
      "utf8",
    );
    const style = source.slice(source.indexOf("<style"));
    const rule = (selector) => {
      const match = style.match(new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`));
      return match ? match[1] : "";
    };
    const scroll = rule(".sheet__scroll");
    assert.match(scroll, /height: 52vh/);
    assert.match(scroll, /overflow: hidden/);
    assert.doesNotMatch(scroll, /flex: 1 1 0/);
    const inner = style.slice(style.indexOf(".sheet__scroll .uni-scroll-view"));
    assert.match(inner, /position: absolute/);
    assert.match(inner, /inset: 0/);
    assert.match(inner, /max-height: none/);
  });

  test(`${platform}：白色院徽失败后恢复浅底和首字，普通展示仍保留指定尺寸`, async () => {
    const app = await mount(
      "../src/components/CollegeEmblem.vue",
      { collegeId: "horticulture", picker: true },
      platform,
    );
    const frame = () =>
      app.find((node) => String(node.props.class).includes("college-emblem"));
    assert.match(frame().props.class, /college-emblem--white/);
    const resource = app.find((node) =>
      String(node.props.class).includes("resource-image"),
    );
    assert.equal(resource.props.style["--resource-image-size"], "40px");
    assert.equal(resource.props.style["--resource-image-small-size"], "28px");
    app.find((node) => node.type === "image").props.onError();
    await nextTick();
    assert.doesNotMatch(frame().props.class, /college-emblem--white/);
    assert.equal(textOf(frame()), "园");
    app.render({ collegeId: "law", size: 48 });
    await nextTick();
    assert.equal(frame().props.style.width, "48px");
    app.unmount();
  });
}
