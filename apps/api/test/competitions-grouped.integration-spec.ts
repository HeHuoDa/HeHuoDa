import { jest } from "@jest/globals";
import { ConfigService } from "@nestjs/config";
import { CompetitionRepository } from "../src/competitions/competition.repository.js";
import { DatabaseService } from "../src/database/database.service.js";
import {
  CompetitionClock,
  CompetitionService,
} from "../src/competitions/competition.service.js";
import { importBatch, type ImportStage } from "../src/competitions/import.js";
import { directory, edition, testDatabase } from "./competition-fixture.js";

const evaluatedAt = "2026-10-10T04:00:00.000Z";

// 精确报名窗口必须有报名/补充通知来源，故来源默认取自所属届次的通知。
function stage(
  id: string,
  competitionId: string,
  extra: Partial<ImportStage> = {},
): ImportStage {
  return {
    id,
    name: "赛段 " + id,
    organizer: "学院",
    hosts: ["law"],
    scope: { kind: "all", colleges: [], note: "全校" },
    startsAt: { precision: "instant", value: "2026-10-08T10:00:00+08:00" },
    deadline: { precision: "instant", value: "2026-10-13T18:00:00+08:00" },
    registration: "官方入口",
    sourceIds: [competitionId + "-notice"],
    order: 0,
    ...extra,
  };
}

describe("PostgreSQL 届次聚合分页", () => {
  let isolated: Awaited<ReturnType<typeof testDatabase>>;
  let database: DatabaseService;
  let service: CompetitionService;
  const clock = new CompetitionClock();
  beforeAll(async () => {
    isolated = await testDatabase();
    database = new DatabaseService(
      new ConfigService({ DATABASE_URL: isolated.url }),
    );
    service = new CompetitionService(
      new CompetitionRepository(database),
      clock,
    );
    jest
      .spyOn(clock, "now")
      .mockReturnValue(new Date("2026-10-10T12:00:00+08:00"));
  });
  afterAll(async () => {
    await database?.onApplicationShutdown();
    await isolated?.close();
  });
  beforeEach(async () => {
    await isolated.pool.query(
      "TRUNCATE colleges,competitions,stages,tracks,notices,stage_hosts,stage_eligibility,stage_sources CASCADE",
    );
  });

  it("以届次分页：多赛段届次整组同页、翻页无重复遗漏、末页不满", async () => {
    const many = edition("alpha", {
      stages: Array.from({ length: 51 }, (_, i) =>
        stage("alpha-stage-" + String(i).padStart(2, "0"), "alpha", {
          name: "赛段 " + String(i).padStart(2, "0"),
        }),
      ),
    });
    await importBatch(isolated.pool, {
      colleges: directory,
      competitions: [many, edition("beta")],
    });
    const first = await service.listGrouped("/competitions?pageSize=1");
    expect(first).toMatchObject({
      page: 1,
      pageSize: 1,
      totalCompetitions: 2,
      totalStages: 52,
      totalPages: 2,
      hasMore: true,
      evaluatedAt,
    });
    expect(first.items).toHaveLength(1);
    expect(first.items[0]).toMatchObject({
      competition: { id: "alpha" },
      totalMatchedStages: 51,
    });
    expect(first.items[0].stages).toHaveLength(51);
    expect(first.items[0].stages.map((s) => s.id)).toEqual(
      many.stages!.map((s) => s.id),
    );
    const second = await service.listGrouped("/competitions?pageSize=1&page=2");
    expect(second).toMatchObject({ page: 2, hasMore: false });
    expect(second.items.map((e) => e.competition.id)).toEqual(["beta"]);
    const seen: string[] = [];
    for (let page = 1; page <= first.totalPages; page++)
      seen.push(
        ...(
          await service.listGrouped("/competitions?pageSize=1&page=" + page)
        ).items.flatMap((e) => e.stages.map((s) => s.id)),
      );
    expect(seen).toHaveLength(52);
    expect(new Set(seen).size).toBe(52);
    const three = await service.listGrouped("/competitions?pageSize=2");
    expect(three).toMatchObject({
      page: 1,
      pageSize: 2,
      totalCompetitions: 2,
      totalPages: 1,
      hasMore: false,
    });
    expect(three.items).toHaveLength(2);
  });

  it("承办、状态、关键词取交集并对命中集合取代表状态", async () => {
    const alpha = edition("alpha", {
      stages: [
        stage("alpha-open", "alpha", {
          name: "初赛",
          hosts: ["law", "science"],
          scope: { kind: "colleges", colleges: ["law", "science"], note: "" },
        }),
        stage("alpha-second", "alpha", {
          name: "决赛",
          hosts: ["science"],
          order: 1,
        }),
        stage("alpha-closed", "alpha", {
          name: "复赛",
          hosts: ["law"],
          startsAt: {
            precision: "instant",
            value: "2026-09-01T00:00:00+08:00",
          },
          deadline: {
            precision: "instant",
            value: "2026-10-01T00:00:00+08:00",
          },
          order: 2,
        }),
      ],
    });
    const beta = edition("beta", {
      stages: [stage("beta-open", "beta", { hosts: ["law"] })],
    });
    await importBatch(isolated.pool, {
      colleges: directory,
      competitions: [
        alpha,
        beta,
        edition("draft", { publication: "draft" }),
        edition("hidden", { publication: "hidden" }),
      ],
    });
    const page = await service.listGrouped(
      "/competitions/grouped?hosts=law,science&status=open&q=" +
        encodeURIComponent("测试比赛 alpha"),
    );
    expect(page).toMatchObject({
      totalCompetitions: 1,
      totalStages: 2,
      evaluatedAt,
    });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      competition: { id: "alpha", name: "测试比赛 alpha", edition: "2026" },
      primaryStatus: "open",
      totalMatchedStages: 2,
    });
    expect(page.items[0].stages.map((s) => s.id)).toEqual([
      "alpha-open",
      "alpha-second",
    ]);
    // 承办匹配只筛选赛段入选，返回的 hosts 与 scope.colleges 保持完整关系。
    expect(page.items[0].stages[1]).toEqual({
      id: "alpha-second",
      name: "决赛",
      hosts: ["science"],
      scope: { kind: "all", colleges: [], note: "全校" },
      deadline: { precision: "instant", value: "2026-10-13T18:00:00+08:00" },
      materialsAt: { precision: "unknown", value: null },
      conflict: false,
      status: "open",
    });
    expect(page.items[0].stages[0].hosts).toEqual(["law", "science"]);
    expect(page.items[0].stages[0].scope.colleges).toEqual(["law", "science"]);
    const onlyScience = await service.listGrouped(
      "/competitions/grouped?hosts=science&status=open",
    );
    expect(onlyScience.totalStages).toBe(2);
    expect(onlyScience.items[0].stages[0].hosts).toEqual(["law", "science"]);
    const noMatch = await service.listGrouped(
      "/competitions/grouped?hosts=law&status=closed&q=none",
    );
    expect(noMatch).toMatchObject({
      items: [],
      page: 1,
      hasMore: false,
      totalCompetitions: 0,
      totalStages: 0,
      totalPages: 1,
      pageSize: 20,
      evaluatedAt,
    });
  });

  it("代表状态五级优先级与状态过滤后的组内取值", async () => {
    const five = (competitionId: string) => ({
      open: () => stage("open", competitionId),
      upcoming: () =>
        stage("upcoming", competitionId, {
          startsAt: {
            precision: "instant",
            value: "2026-11-01T00:00:00+08:00",
          },
          deadline: {
            precision: "instant",
            value: "2026-11-05T00:00:00+08:00",
          },
        }),
      conflict: () =>
        stage("conflict", competitionId, {
          conflict: true,
          timeNote: "官方时间冲突，待核对",
        }),
      unknown: () =>
        stage("unknown", competitionId, {
          startsAt: { precision: "unknown", value: null },
          deadline: { precision: "unknown", value: null },
        }),
      closed: () =>
        stage("closed", competitionId, {
          startsAt: {
            precision: "instant",
            value: "2026-09-01T00:00:00+08:00",
          },
          deadline: {
            precision: "instant",
            value: "2026-10-01T00:00:00+08:00",
          },
        }),
    });
    const combinations = [
      {
        id: "all-five",
        keys: ["closed", "unknown", "conflict", "upcoming", "open"],
      },
      { id: "four", keys: ["closed", "unknown", "conflict", "upcoming"] },
      { id: "three", keys: ["closed", "unknown", "conflict"] },
      { id: "two", keys: ["closed", "unknown"] },
      { id: "one", keys: ["closed"] },
    ] as const;
    await importBatch(isolated.pool, {
      colleges: directory,
      competitions: combinations.map((level) =>
        edition(level.id, {
          stages: level.keys.map((key, index) => ({
            ...five(level.id)[key](),
            id: level.id + "-" + key,
            order: index,
          })),
        }),
      ),
    });
    const page = await service.listGrouped("/competitions/grouped?pageSize=50");
    const byId = new Map(page.items.map((e) => [e.competition.id, e]));
    expect(byId.get("all-five")!.primaryStatus).toBe("open");
    expect(byId.get("four")!.primaryStatus).toBe("upcoming");
    expect(byId.get("three")!.primaryStatus).toBe("conflict");
    expect(byId.get("two")!.primaryStatus).toBe("unknown");
    expect(byId.get("one")!.primaryStatus).toBe("closed");
    const filtered = await service.listGrouped(
      "/competitions/grouped?status=upcoming&pageSize=50",
    );
    expect(filtered.items.map((e) => e.competition.id).sort()).toEqual([
      "all-five",
      "four",
    ]);
    for (const entry of filtered.items)
      expect(entry).toMatchObject({
        primaryStatus: "upcoming",
        totalMatchedStages: 1,
      });
  });

  it("状态边界：精确截止等于当前时间为 closed，日期截止次日起 closed", async () => {
    await importBatch(isolated.pool, {
      colleges: directory,
      competitions: [
        edition("equal", {
          stages: [
            stage("equal-stage", "equal", {
              startsAt: {
                precision: "instant",
                value: "2026-10-09T12:00:00+08:00",
              },
              deadline: {
                precision: "instant",
                value: "2026-10-10T12:00:00+08:00",
              },
            }),
          ],
        }),
        edition("date-yesterday", {
          stages: [
            stage("date-yesterday-stage", "date-yesterday", {
              startsAt: { precision: "date", value: "2026-10-01" },
              deadline: { precision: "date", value: "2026-10-09" },
            }),
          ],
        }),
        edition("date-today", {
          stages: [
            stage("date-today-stage", "date-today", {
              startsAt: { precision: "date", value: "2026-10-01" },
              deadline: { precision: "date", value: "2026-10-10" },
            }),
          ],
        }),
      ],
    });
    const page = await service.listGrouped("/competitions/grouped?pageSize=50");
    const byId = new Map(page.items.map((e) => [e.competition.id, e]));
    expect(byId.get("equal")!.stages[0].status).toBe("closed");
    expect(byId.get("date-yesterday")!.stages[0].status).toBe("closed");
    expect(byId.get("date-today")!.stages[0].status).toBe("unknown");
    expect(page.evaluatedAt).toBe(evaluatedAt);
  });

  it("组间按全部通知的 latest 倒序、NULL 最后、同序按 competition_id；组内按 display_order 与 stage_id", async () => {
    const withLatest = (id: string, publishedAt: string | null) => {
      const record = edition(id, {
        stages: [
          stage(id + "-stage-b", id, { order: 0 }),
          stage(id + "-stage-a", id, { order: 0 }),
          stage(id + "-stage-early", id, { order: 1 }),
        ],
      });
      record.notices![0].publishedAt = publishedAt;
      return record;
    };
    await importBatch(isolated.pool, {
      colleges: directory,
      competitions: [
        withLatest("null-latest", null),
        withLatest("same-b", "2026-09-01"),
        withLatest("same-a", "2026-09-01"),
        withLatest("newest", "2026-09-05"),
      ],
    });
    const page = await service.listGrouped("/competitions/grouped?pageSize=50");
    expect(page.items.map((e) => e.competition.id)).toEqual([
      "newest",
      "same-a",
      "same-b",
      "null-latest",
    ]);
    expect(page.items[0].stages.map((s) => s.id)).toEqual([
      "newest-stage-a",
      "newest-stage-b",
      "newest-stage-early",
    ]);
    const paged = await service.listGrouped("/competitions/grouped?pageSize=2");
    expect(paged.items.map((e) => e.competition.id)).toEqual([
      "newest",
      "same-a",
    ]);
    expect(paged).toMatchObject({ page: 1, totalPages: 2, hasMore: true });
  });

  it("latest 取该届全部通知的最大发布日期，不受过滤赛段与其来源限制", async () => {
    const record = edition("alpha", {
      stages: [
        stage("alpha-open", "alpha", {
          startsAt: {
            precision: "instant",
            value: "2026-09-01T00:00:00+08:00",
          },
          deadline: {
            precision: "instant",
            value: "2026-10-01T00:00:00+08:00",
          },
        }),
      ],
    });
    record.notices![0].publishedAt = "2026-09-01";
    record.notices!.push({
      ...record.notices![0],
      id: "alpha-news",
      kind: "news",
      title: "赛后新闻",
      publishedAt: "2026-09-20",
      checkedAt: "2026-01-01",
    });
    await importBatch(isolated.pool, {
      colleges: directory,
      competitions: [record, edition("beta")],
    });
    const page = await service.listGrouped("/competitions/grouped");
    expect(page.items.map((e) => e.competition.id)).toEqual(["alpha", "beta"]);
    expect(page.items[0].totalMatchedStages).toBe(1);
    expect(page.items[0].stages[0].id).toBe("alpha-open");
  });

  it("关键词覆盖比赛名、届次、赛段名与届次主办方，大小写与 % _ 为字面", async () => {
    const build = (
      id: string,
      name: string,
      editionValue: string,
      organizer: string,
      stageName: string,
      stageOrganizer: string,
    ) =>
      edition(id, {
        name,
        edition: editionValue,
        organizer,
        stages: [
          stage(id + "-stage", id, {
            name: stageName,
            organizer: stageOrganizer,
          }),
        ],
      });
    await importBatch(isolated.pool, {
      colleges: directory,
      competitions: [
        build("by-name", "UniqueName", "2026", "学校", "初赛", "学院"),
        build("by-edition", "普通比赛", "UniqueTerm", "学校", "初赛", "学院"),
        build("by-stage", "普通比赛", "2026", "学校", "UniqueStage", "学院"),
        build("by-organizer", "普通比赛", "2026", "UniqueHost", "初赛", "学院"),
        build(
          "by-stage-organizer",
          "普通比赛",
          "2026",
          "学校",
          "初赛",
          "UniqueOnly",
        ),
        build("literal", "比赛%_", "2026", "学校", "初赛", "学院"),
      ],
    });
    const ids = async (q: string) =>
      (await service.listGrouped("/competitions/grouped?q=" + q)).items
        .map((e) => e.competition.id)
        .sort();
    expect(await ids("uniquename")).toEqual(["by-name"]);
    expect(await ids("UniqueTerm")).toEqual(["by-edition"]);
    expect(await ids("uniquestage")).toEqual(["by-stage"]);
    expect(await ids("uniquehost")).toEqual(["by-organizer"]);
    expect(await ids("UniqueOnly")).toEqual([]);
    expect(await ids("%25_")).toEqual(["literal"]);
  });

  it("缺省 hosts 含无承办赛段，未知值与空值返回空元数据，超页钳位", async () => {
    const record = edition("alpha", {
      stages: [
        stage("alpha-host", "alpha"),
        stage("alpha-unhosted", "alpha", { hosts: [], order: 1 }),
      ],
    });
    await importBatch(isolated.pool, {
      colleges: directory,
      competitions: [record, edition("beta")],
    });
    const all = await service.listGrouped("/competitions/grouped");
    expect(all.totalStages).toBe(3);
    expect(all.totalCompetitions).toBe(2);
    expect(
      (await service.listGrouped("/competitions/grouped?hosts=all"))
        .totalStages,
    ).toBe(3);
    // 合法目录 ID 优先于 all，故 hosts=law 只命中承办赛段。
    expect(
      (await service.listGrouped("/competitions/grouped?hosts=all&hosts=law"))
        .totalStages,
    ).toBe(2);
    const empty = await service.listGrouped("/competitions/grouped?hosts=");
    expect(empty).toMatchObject({
      items: [],
      page: 1,
      hasMore: false,
      totalCompetitions: 0,
      totalStages: 0,
      totalPages: 1,
    });
    expect(empty.evaluatedAt).toBe(evaluatedAt);
    const unknownHost = await service.listGrouped(
      "/competitions/grouped?hosts=unknown-college",
    );
    expect(unknownHost).toMatchObject({
      items: [],
      totalCompetitions: 0,
      totalStages: 0,
      totalPages: 1,
      page: 1,
    });
    const clamped = await service.listGrouped(
      "/competitions/grouped?page=" + Number.MAX_SAFE_INTEGER + "&pageSize=1",
    );
    expect(clamped).toMatchObject({
      page: 2,
      totalPages: 2,
      hasMore: false,
    });
    expect(clamped.items).toHaveLength(1);
  });
});
