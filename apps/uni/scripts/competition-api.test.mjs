import assert from "node:assert/strict";
import { test } from "node:test";
import { createHttpClient } from "../src/api/http.ts";
import {
  createCompetitionApi,
  isGroupedCompetitionList,
  isCollegeDirectory,
} from "../src/api/competition-client.ts";

const stage = {
  id: "stage-1",
  name: "初赛",
  hosts: ["law"],
  scope: { kind: "all", colleges: [], note: "" },
  deadline: { precision: "unknown", value: null },
  materialsAt: { precision: "unknown", value: null },
  conflict: false,
  status: "open",
};
const competition = {
  id: "competition-1",
  name: "测试大赛",
  edition: "第1届",
  category: "学科竞赛",
  organizer: "教务处",
  origin: "official",
};
const entry = {
  competition,
  stages: [stage],
  primaryStatus: "open",
  totalMatchedStages: 1,
};
const empty = {
  items: [],
  page: 1,
  pageSize: 4,
  hasMore: false,
  totalCompetitions: 0,
  totalStages: 0,
  totalPages: 1,
  evaluatedAt: "2026-10-19T00:00:00Z",
};

test("届次聚合查询保留显式空学院，清洗关键词并按比赛届次固定每页四条", async () => {
  const calls = [];
  const http = createHttpClient(
    (options) => {
      calls.push(options);
      return { abort() {} };
    },
    () => ({ baseUrl: "/api/v1", timeout: 5000 }),
  );
  const request = createCompetitionApi(http).listGrouped({
    hosts: [],
    q: " 春季 ",
    status: "open",
    page: 3,
  });
  assert.equal(
    calls[0].url,
    "/api/v1/competitions/grouped?hosts=&q=%E6%98%A5%E5%AD%A3&status=open&page=3&pageSize=4",
  );
  calls[0].success({ statusCode: 200, data: empty });
  assert.equal((await request.promise).totalCompetitions, 0);
});

test("聚合响应校验分组结构、计数、分页与时间，拒绝损坏数据", () => {
  const valid = {
    ...empty,
    items: [entry],
    totalCompetitions: 1,
    totalStages: 1,
  };
  assert.equal(isGroupedCompetitionList(valid), true);
  for (const patch of [
    { items: [{}] },
    { items: [{ ...entry, stages: [], totalMatchedStages: 0 }] },
    { items: [{ ...entry, totalMatchedStages: 2 }] },
    { items: [{ ...entry, primaryStatus: "paused" }] },
    // 代表状态必须来自该届次的赛段，不能凭空出现。
    { items: [{ ...entry, primaryStatus: "closed" }] },
    { items: [{ ...entry, stages: [{ ...stage, status: "draft" }] }] },
    { items: [entry, entry] },
    { totalCompetitions: 2 },
    { totalStages: 0 },
    { totalPages: 2 },
    { hasMore: true },
    { pageSize: 20 },
    { page: 2 },
    { evaluatedAt: "无效日期" },
  ])
    assert.equal(
      isGroupedCompetitionList({ ...valid, ...patch }),
      false,
      JSON.stringify(patch),
    );
  assert.equal(isCollegeDirectory([{ id: "a", name: "学院", order: 0 }]), true);
  assert.equal(
    isCollegeDirectory([{ id: "a", name: "学院", order: "0" }]),
    false,
  );
});
