import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mount, textOf } from "./component-host.mjs";

const file = "../src/components/CompetitionEditionCard.vue";
const stage = (id, name, status, hosts = ["law"]) => ({
  id,
  name,
  hosts,
  scope: { kind: "all", colleges: [], note: "" },
  deadline: { precision: "unknown", value: null },
  materialsAt: { precision: "unknown", value: null },
  conflict: false,
  status,
});
const item = (primaryStatus, stages) => ({
  competition: {
    id: "competition-1",
    name: "全国大学生数学建模竞赛",
    edition: "第12届",
    category: "学科竞赛",
    organizer: "教务处",
    origin: "official",
  },
  stages,
  primaryStatus,
  totalMatchedStages: stages.length,
});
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
const statusBadge = (app) => byClass(app, "edition-card__status")[0];

for (const platform of ["H5", "APP-PLUS"]) {
  test(`${platform}：卡片徽标按状态区分品牌绿 / 暖琥珀 / 中性灰`, async () => {
    const cases = [
      ["open", ["law"], "is-open"],
      ["upcoming", ["law"], "is-warning"],
      ["unknown", ["law"], "is-warning"],
      ["conflict", ["law"], "is-warning"],
      ["closed", ["law"], "is-closed"],
    ];
    for (const [status, , variant] of cases) {
      const app = await mount(
        file,
        { item: item(status, [stage("s1", "初赛", status)]) },
        platform,
      );
      const badge = statusBadge(app);
      assert.ok(
        String(badge.props.class).split(/\s+/).includes(variant),
        `${status} 应为 ${variant}`,
      );
      assert.equal(badge.props["data-status"], status);
      app.unmount();
    }
  });

  test(`${platform}：卡片主体与标题跳转概览，赛段胶囊带 stageId，无障碍名称互不重复`, async () => {
    const opened = [];
    const app = await mount(
      file,
      {
        item: item("open", [
          stage("stage-1", "初赛", "open", ["law", "science"]),
          stage("stage-2", "决赛", "upcoming", ["law"]),
        ]),
        onOpen: (id, stageId) => opened.push([id, stageId]),
      },
      platform,
    );
    assert.deepEqual(opened, [], "渲染不触发跳转");
    const title = byClass(app, "edition-card__title")[0];
    assert.equal(title.props["aria-label"], "查看全国大学生数学建模竞赛详情");
    title.props.onKeydown({ key: "Enter", preventDefault() {} });
    byClass(app, "edition-card")[0].props.onClick();
    const chips = byClass(app, "stage-chip");
    assert.equal(chips.length, 2);
    assert.equal(
      chips[0].props["aria-label"],
      "查看全国大学生数学建模竞赛初赛赛段，报名时段内",
    );
    assert.equal(
      chips[1].props["aria-label"],
      "查看全国大学生数学建模竞赛决赛赛段，尚未开始",
    );
    assert.deepEqual(
      [
        ...new Set(
          nodes(app.container, (n) => n.props.role === "button").map(
            (n) => n.props["aria-label"],
          ),
        ),
      ].length,
      3,
    );
    chips[0].props.onClick({ stopPropagation() {} });
    chips[1].props.onKeydown({ key: " ", preventDefault() {} });
    assert.deepEqual(
      opened.map(([id, stageId]) => (stageId ? [id, stageId] : [id])),
      [
        ["competition-1"],
        ["competition-1"],
        ["competition-1", "stage-1"],
        ["competition-1", "stage-2"],
      ],
    );
    assert.match(
      textOf(byClass(app, "edition-card__hosts")[0]),
      /法学院、理学院/,
    );
    assert.match(textOf(chips[0]), /初赛/);
    assert.match(textOf(chips[0]), /报名时段内/);
    app.unmount();
  });
}

// 赛段胶囊的触控区不能越过行距中线，否则点下面一行的胶囊会命中上面一行。
test("赛段胶囊的触控扩展不越出行距，不会跨行误触", () => {
  const source = readFileSync(
    new URL(`../src/components/CompetitionEditionCard.vue`, import.meta.url),
    "utf8",
  );
  const gap = Number(
    source.match(/\.edition-card__stages\s*\{[^}]*gap:\s*(\d+)px/)?.[1],
  );
  const inset = source
    .match(/\.stage-chip::after\s*\{[^}]*inset:\s*(-?\d+)px/)?.[1]
    ?.replace("-", "");
  assert.ok(gap > 0, "未能解析赛段行距");
  assert.ok(inset !== undefined, "未能解析胶囊触控扩展");
  assert.ok(
    Number(inset) <= gap / 2,
    `胶囊触控扩展 ${inset}px 超出 ${gap}px 行距的一半，相邻行会互相遮挡`,
  );
});
