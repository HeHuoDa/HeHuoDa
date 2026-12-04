import { jest } from "@jest/globals";
import { ConfigService } from "@nestjs/config";
import { CompetitionRepository } from "../src/competitions/competition.repository.js";
import { DatabaseService } from "../src/database/database.service.js";
import {
  CompetitionClock,
  CompetitionService,
} from "../src/competitions/competition.service.js";
import { importBatch, type ImportStage } from "../src/competitions/import.js";
import { statusValues } from "../src/competitions/competition.model.js";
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

// 五种赛段状态的统一夹具，供优先级与 statusPriority 一致性用例复用。
const fiveStages = (competitionId: string) => ({
  open: () => stage("open", competitionId),
  upcoming: () =>
    stage("upcoming", competitionId, {
      startsAt: { precision: "instant", value: "2026-11-01T00:00:00+08:00" },
      deadline: { precision: "instant", value: "2026-11-05T00:00:00+08:00" },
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
      startsAt: { precision: "instant", value: "2026-09-01T00:00:00+08:00" },
      deadline: { precision: "instant", value: "2026-10-01T00:00:00+08:00" },
    }),
});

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

  it("以届次分页：多赛段届次整组同页、同名不同 ID 不合并、三届非整除向上取整与末页不满", async () => {
    const many = edition("alpha", {
      stages: Array.from({ length: 51 }, (_, i) =>
        stage("alpha-stage-" + String(i).padStart(2, "0"), "alpha", {
          name: "赛段 " + String(i).padStart(2, "0"),
        }),
      ),
    });
    // 两届名称完全相同、仅 ID 不同：分组键必须是 competition_id，按 name 归并会塌成一组。
    const twinA = edition("twin-a", {
      name: "同名联赛",
      stages: [stage("twin-a-stage", "twin-a")],
    });
    const twinB = edition("twin-b", {
      name: "同名联赛",
      stages: [stage("twin-b-stage", "twin-b")],
    });
    await importBatch(isolated.pool, {
      colleges: directory,
      competitions: [many, twinA, twinB],
    });
    const first = await service.listGrouped("/competitions/grouped?pageSize=1");
    expect(first).toMatchObject({
      page: 1,
      pageSize: 1,
      totalCompetitions: 3,
      totalStages: 53,
      totalPages: 3,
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
    const seen: string[] = [];
    const groups: string[] = [];
    for (let page = 1; page <= first.totalPages; page++) {
      const current = await service.listGrouped(
        "/competitions/grouped?pageSize=1&page=" + page,
      );
      seen.push(...current.items.flatMap((e) => e.stages.map((s) => s.id)));
      groups.push(...current.items.map((e) => e.competition.id));
    }
    expect(seen).toHaveLength(53);
    expect(new Set(seen).size).toBe(53);
    expect(groups).toEqual(["alpha", "twin-a", "twin-b"]);
    // 同名两届同时命中仍各占一个顶层项，且计数按 ID 为 2。
    const twins = await service.listGrouped(
      "/competitions/grouped?q=" + encodeURIComponent("同名联赛"),
    );
    expect(twins).toMatchObject({ totalCompetitions: 2, totalStages: 2 });
    expect(twins.items.map((e) => e.competition.name)).toEqual([
      "同名联赛",
      "同名联赛",
    ]);
    expect(twins.items.map((e) => e.competition.id)).toEqual([
      "twin-a",
      "twin-b",
    ]);
    expect(twins.items[0].competition.id).not.toBe(
      twins.items[1].competition.id,
    );
    // 三届 + pageSize=2：ceil(3/2)=2 页，首两页满、末页不满。
    const firstTwo = await service.listGrouped(
      "/competitions/grouped?pageSize=2",
    );
    expect(firstTwo).toMatchObject({
      page: 1,
      pageSize: 2,
      totalCompetitions: 3,
      totalPages: 2,
      hasMore: true,
    });
    expect(firstTwo.items.map((e) => e.competition.id)).toEqual([
      "alpha",
      "twin-a",
    ]);
    const lastPage = await service.listGrouped(
      "/competitions/grouped?pageSize=2&page=2",
    );
    expect(lastPage).toMatchObject({
      page: 2,
      pageSize: 2,
      totalCompetitions: 3,
      totalPages: 2,
      hasMore: false,
    });
    expect(lastPage.items.map((e) => e.competition.id)).toEqual(["twin-b"]);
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
    const five = fiveStages;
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

  it("每条 primaryStatus 非 null 且落在 statusValues 内，五种状态均可作代表状态", async () => {
    const keys = ["closed", "unknown", "conflict", "upcoming", "open"] as const;
    await importBatch(isolated.pool, {
      colleges: directory,
      competitions: keys.map((key) =>
        edition("only-" + key, { stages: [fiveStages("only-" + key)[key]()] }),
      ),
    });
    const page = await service.listGrouped("/competitions/grouped?pageSize=50");
    expect(page.items).toHaveLength(5);
    // SQL 中的 statusPriority 与 TS 的 statusValues 是两份事实来源；新增枚举而漏改优先级时
    // array_position 返回 NULL，primaryStatus 会静默变 null，破坏 DTO 非空枚举契约。
    expect(page.items.map((e) => e.primaryStatus).sort()).toEqual(
      [...statusValues].sort(),
    );
    for (const entry of page.items) {
      expect(entry.primaryStatus).not.toBeNull();
      expect(statusValues).toContain(entry.primaryStatus);
      expect(entry.totalMatchedStages).toBe(1);
      expect(entry.stages[0].status).toBe(entry.primaryStatus);
      expect(statusValues).toContain(entry.stages[0].status);
    }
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

  it("组间按全部通知的 latest 倒序、NULL 并列最后、同序按 competition_id；组内按 display_order 与 stage_id", async () => {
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
    const withLatestNotice = (id: string, publishedAt: string) => {
      const record = edition(id);
      record.notices![0].publishedAt = "2026-01-01";
      record.notices!.push({
        ...record.notices![0],
        id: id + "-news",
        kind: "news",
        publishedAt,
      });
      return record;
    };
    await importBatch(isolated.pool, {
      colleges: directory,
      competitions: [
        withLatest("null-b", null),
        withLatest("null-a", null),
        withLatest("same-b", "2026-09-01"),
        withLatest("same-a", "2026-09-01"),
        withLatest("newest", "2026-09-05"),
        // 带 status=open 筛选的场景：两条 open 届次与一条闭赛段届次。
        withLatestNotice("open-new", "2026-08-10"),
        withLatestNotice("open-old", "2026-08-05"),
        edition("all-closed", {
          stages: [
            stage("all-closed-stage", "all-closed", {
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
          notices: [
            { ...edition("all-closed").notices![0], publishedAt: "2026-08-01" },
          ],
        }),
      ],
    });
    const page = await service.listGrouped("/competitions/grouped?pageSize=50");
    expect(page.items.map((e) => e.competition.id)).toEqual([
      "newest",
      "same-a",
      "same-b",
      "open-new",
      "open-old",
      "all-closed",
      "null-a",
      "null-b",
    ]);
    expect(page.items[0].stages.map((s) => s.id)).toEqual([
      "newest-stage-a",
      "newest-stage-b",
      "newest-stage-early",
    ]);
    // 两条 NULL latest 并列时仍按 competition_id COLLATE "C" 升序，且整体排在非 NULL 之后。
    expect(page.items.slice(-2).map((e) => e.competition.id)).toEqual([
      "null-a",
      "null-b",
    ]);
    const paged = await service.listGrouped("/competitions/grouped?pageSize=2");
    expect(paged.items.map((e) => e.competition.id)).toEqual([
      "newest",
      "same-a",
    ]);
    expect(paged).toMatchObject({ page: 1, totalPages: 4, hasMore: true });
    // 过滤后的分页顺序仍严格为 latest DESC NULLS LAST, competition_id COLLATE "C"，页间无重复无遗漏。
    expect(
      (await service.listGrouped("/competitions/grouped?status=open"))
        .totalCompetitions,
    ).toBe(7);
    const filteredPages: string[] = [];
    for (let index = 1; index <= 4; index++) {
      const current = await service.listGrouped(
        "/competitions/grouped?status=open&pageSize=2&page=" + index,
      );
      expect(current).toMatchObject({
        page: index,
        totalPages: 4,
        totalCompetitions: 7,
        hasMore: index < 4,
      });
      filteredPages.push(...current.items.map((e) => e.competition.id));
    }
    expect(filteredPages).toEqual([
      "newest",
      "same-a",
      "same-b",
      "open-new",
      "open-old",
      "null-a",
      "null-b",
    ]);
    expect(new Set(filteredPages).size).toBe(7);
  });

  it("latest 取该届全部通知的最大发布日期，不受 checkedAt 与被过滤赛段限制", async () => {
    // 此处故意让 checkedAt 与 publishedAt 排序相反：若误按 max(checked_at) 排序会得到 ["beta","aardvark","alpha"]；
    // 若忽略时间只按 competition_id COLLATE "C" 排序会得到 ["aardvark","alpha","beta"]。
    // 只有正确使用 max(notices.published_at) 才能得到 ["alpha","aardvark","beta"]，否则无法证伪。
    const alpha = edition("alpha", {
      stages: [
        // open 赛段只凭报名通知成立，其来源与 leading 的 news 通知无关。
        stage("alpha-open", "alpha"),
        // closed 赛段被 status=open 过滤掉，但正是它关联了最新日期的 news 通知。
        stage("alpha-closed", "alpha", {
          startsAt: { precision: "date", value: "2026-09-01" },
          deadline: { precision: "date", value: "2026-09-30" },
          sourceIds: ["alpha-news"],
          order: 1,
        }),
      ],
    });
    alpha.notices![0].publishedAt = "2026-09-01";
    alpha.notices![0].checkedAt = "2026-01-01";
    alpha.notices!.push({
      ...alpha.notices![0],
      id: "alpha-news",
      kind: "news",
      title: "赛后新闻",
      publishedAt: "2026-09-20",
      checkedAt: "2026-01-01",
    });
    // 字典序在 alpha 之前的届次，用于证伪「忽略 latest 只按 competition_id 排序」。
    const aardvark = edition("aardvark", {
      stages: [
        stage("aardvark-closed", "aardvark", {
          startsAt: { precision: "date", value: "2026-09-01" },
          deadline: { precision: "date", value: "2026-09-30" },
        }),
      ],
    });
    aardvark.notices![0].publishedAt = "2026-09-10";
    aardvark.notices![0].checkedAt = "2026-06-01";
    const beta = edition("beta");
    beta.notices![0].publishedAt = "2026-09-02";
    beta.notices![0].checkedAt = "2026-12-01";
    await importBatch(isolated.pool, {
      colleges: directory,
      competitions: [alpha, aardvark, beta],
    });
    // 全量：latest 只认 max(published_at)，alpha(2026-09-20) > aardvark(2026-09-10) > beta(2026-09-02)。
    const page = await service.listGrouped("/competitions/grouped");
    expect(page.items.map((e) => e.competition.id)).toEqual([
      "alpha",
      "aardvark",
      "beta",
    ]);
    expect(page.items[0].totalMatchedStages).toBe(2);
    // 过滤后：leading 通知关联的 closed 赛段被剔除，仍由它决定组间顺序。
    const open = await service.listGrouped("/competitions/grouped?status=open");
    expect(open).toMatchObject({ totalCompetitions: 2, totalStages: 2 });
    expect(open.items.map((e) => e.competition.id)).toEqual(["alpha", "beta"]);
    expect(open.items[0].totalMatchedStages).toBe(1);
    expect(open.items[0].stages.map((s) => s.id)).toEqual(["alpha-open"]);
    expect(open.items[0].primaryStatus).toBe("open");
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
