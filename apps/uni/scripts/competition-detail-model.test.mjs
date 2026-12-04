import assert from "node:assert/strict";
import { test } from "node:test";
import { detail } from "./fixtures/competition-detail.mjs";
import {
  initialStageExpansion,
  openRegistrationNotice,
  parseTrackRequirements,
  toggleStageExpansion,
} from "../src/components/competition-detail-model.ts";

test("开放赛段的报名入口只采用该赛段引用的报名或补充通知", () => {
  const competition = detail();
  const source = competition.notices[0];
  const news = { ...source, id: "news", kind: "news" };
  const unrelated = { ...source, id: "unrelated", kind: "registration" };
  const supplement = { ...source, id: "supplement", kind: "supplement" };
  const registration = { ...source, id: "registration", kind: "registration" };
  const openStage = {
    ...competition.stages[0],
    status: "open",
    sourceIds: ["news", "supplement", "registration"],
  };
  competition.stages = [openStage];
  competition.notices = [news, unrelated, supplement, registration];
  assert.equal(openRegistrationNotice(competition), registration);
  competition.notices.pop();
  assert.equal(openRegistrationNotice(competition), supplement);
  competition.notices.pop();
  assert.equal(openRegistrationNotice(competition), undefined);
});

test("只从赛道原文提取明确指标", () => {
  assert.deepEqual(
    parseTrackRequirements({
      mode: "mixed",
      members: "个人参赛或每队3–10人（含队长）",
      rules: "2 名指导教师；每人只能参加一支队伍",
    }).metrics,
    [
      { label: "参赛规模", value: "1 或 3–10 人" },
      { label: "队长", value: "含队长" },
      { label: "指导教师", value: "2 名" },
      { label: "每人限报", value: "1 支" },
    ],
  );
  assert.deepEqual(
    parseTrackRequirements({
      mode: "mixed",
      members: "各学院推荐 3 人",
      rules: "不得个人参赛；不含队长",
    }).metrics,
    [],
  );
  for (const [mode, members, rules, value] of [
    ["individual", "", "", "1 人"],
    ["team", "不超过 5 名学生", "", "≤ 5 人"],
    ["team", "", "每组 4 人", "4 人"],
    ["team", "", "各一个项目", "各 1 项"],
    ["mixed", "", "团队人数以通知为准", undefined],
    ["team", "", "赛场最多容纳 100 人", undefined],
    ["team", "", "选出 3–10 人评委；不限报一支", undefined],
    ["team", "", "不超过 5 名学生", "≤ 5 人"],
    ["team", "不包含队长", "无需配备 1 名指导老师", undefined],
    ["mixed", "", "不可个人参赛", undefined],
    ["team", "每队 3 人以上", "", undefined],
    ["team", "每组 4 人（含队长）", "", "4 人"],
    ["team", "每队 3–10 人，指导教师不超过 2 人", "", "3–10 人"],
  ]) {
    assert.equal(
      parseTrackRequirements({ mode, members, rules }).metrics[0]?.value,
      value,
    );
  }
});

test("指定有效赛段优先，默认展开进行中赛段，手动切换互不影响", () => {
  const competition = detail();
  const closed = { ...competition.stages[0], status: "closed" };
  competition.stages = [closed, { ...closed, id: "stage-b", status: "open" }];
  assert.deepEqual(initialStageExpansion(competition, "stage-a").ids, [
    "stage-a",
  ]);
  assert.deepEqual(initialStageExpansion(competition, undefined).ids, [
    "stage-b",
  ]);
  const invalid = initialStageExpansion(competition, "removed");
  assert.deepEqual(invalid.ids, ["stage-b"]);
  assert.match(invalid.message, /指定赛段不存在/);
  assert.deepEqual(
    initialStageExpansion({ ...competition, stages: [closed] }, undefined).ids,
    [],
  );
  const both = toggleStageExpansion(invalid.ids, "stage-a");
  assert.deepEqual(both, ["stage-b", "stage-a"]);
  assert.deepEqual(toggleStageExpansion(both, "stage-b"), ["stage-a"]);
});
