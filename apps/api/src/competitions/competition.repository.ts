import { parseListQuery } from "./query.js";
import type { EditionRecord } from "./competition.model.js";
import { Injectable } from "@nestjs/common";
import { asc, sql, and, eq, inArray, type SQL } from "drizzle-orm";
import { DatabaseService } from "../database/database.service.js";
import * as tables from "../database/schema.js";
const { colleges } = tables;
import type {
  CompetitionPage,
  EditionSummary,
  EntryRecord,
  GroupedCompetitionPage,
  StageSummaryRecord,
  Status,
} from "./competition.model.js";
interface ListRow extends Record<string, unknown> {
  items: EntryRecord[];
  page: number;
  pages: number;
  stages: number;
  competitions: number;
}
interface GroupedRow extends Record<string, unknown> {
  items: {
    competition: EditionSummary;
    stages: StageSummaryRecord[];
    primaryStatus: Status;
    totalMatchedStages: number;
  }[];
  page: number;
  pages: number;
  stages: number;
  competitions: number;
}

// 代表状态优先级：数值小的优先展示；数组顺序即唯一事实来源。
const statusPriority = sql`ARRAY['open','upcoming','conflict','unknown','closed']::text[]`;

const clockParam = (evaluatedAt: string) => sql.param(evaluatedAt);

// 单赛段状态与扁平列表同源，聚合只在其上再加一层组内优先级。
function stageStatus(evaluatedAt: string) {
  const at = clockParam(evaluatedAt);
  return sql`CASE
         WHEN (s.data->>'conflict')::boolean THEN 'conflict'
         WHEN s.registration_end IS NOT NULL AND ${at}::timestamptz >= s.registration_end THEN 'closed'
         WHEN s.registration_end_date IS NOT NULL AND (${at}::timestamptz AT TIME ZONE 'Asia/Shanghai')::date > s.registration_end_date THEN 'closed'
         WHEN s.registration_start IS NULL OR s.registration_end IS NULL THEN 'unknown'
         WHEN ${at}::timestamptz < s.registration_start THEN 'upcoming'
         ELSE 'open' END`;
}

// 两种分页共享的候选集合：公开门槛、承办与关键词谓词逐字段与旧 SQL 一致。
function candidatesCte(
  evaluatedAt: string,
  hosts: string[] | null,
  q: string,
): SQL {
  return sql`candidates AS (
      SELECT c.id AS competition_id,c.data AS competition,s.id AS stage_id,s.display_order,
       s.data || jsonb_build_object(
        'hosts',COALESCE((SELECT jsonb_agg(h.college_id ORDER BY d.display_order) FROM stage_hosts h JOIN colleges d ON d.id=h.college_id WHERE h.stage_id=s.id),'[]'::jsonb),
        'scope',(s.data->'scope') || jsonb_build_object('colleges',COALESCE((SELECT jsonb_agg(e.college_id ORDER BY d.display_order) FROM stage_eligibility e JOIN colleges d ON d.id=e.college_id WHERE e.stage_id=s.id),'[]'::jsonb)),
        'status', ${stageStatus(evaluatedAt)}
       ) AS stage,
       (SELECT max(n.published_at) FROM notices n WHERE n.competition_id=c.id) AS latest
      FROM stages s JOIN competitions c ON c.id=s.competition_id
      WHERE c.publication='published'
       AND (${sql.param(hosts)}::text[] IS NULL OR EXISTS(SELECT 1 FROM stage_hosts h WHERE h.stage_id=s.id AND h.college_id=ANY(${sql.param(hosts)}::text[])))
       AND (${sql.param(q)}='' OR strpos(lower(concat_ws(' ',c.data->>'name',c.data->>'edition',s.data->>'name',c.data->>'organizer')),lower(${sql.param(q)}))>0)
    )`;
}

function filteredCte(status: Status | "") {
  return sql`filtered AS (SELECT * FROM candidates WHERE ${sql.param(status)}='' OR stage->>'status'=${sql.param(status)})`;
}

// 赛段摘要投影；别名由调用方传入固定标识，不参与参数绑定。
function stageSummaryJson(alias: string): SQL {
  const row = sql.raw(alias);
  return sql`jsonb_build_object(
      'id',${row}.stage->'id','name',${row}.stage->'name','hosts',${row}.stage->'hosts','scope',${row}.stage->'scope',
      'deadline',${row}.stage->'deadline','materialsAt',${row}.stage->'materialsAt','conflict',${row}.stage->'conflict','status',${row}.stage->'status'
    )`;
}

@Injectable()
export class CompetitionRepository {
  constructor(private readonly database: DatabaseService) {}
  colleges() {
    return this.database.db
      .select()
      .from(colleges)
      .orderBy(asc(colleges.order));
  }
  async list(url: string, now: Date): Promise<CompetitionPage> {
    return this.database.db.transaction(
      async (tx) => {
        const directory = await tx
          .select({ id: colleges.id })
          .from(colleges)
          .orderBy(asc(colleges.order));
        const query = parseListQuery(
          url,
          directory.map((c) => c.id),
        );
        const evaluatedAt = now.toISOString();
        const hosts = query.hosts === "all" ? null : query.hosts;
        const statement = sql`WITH ${candidatesCte(evaluatedAt, hosts, query.q)},
    ${filteredCte(query.status)},
    totals AS (SELECT count(*)::int AS stages,count(DISTINCT competition_id)::int AS competitions FROM filtered),
    pagination AS (SELECT *,greatest(1,ceil(stages::numeric/${sql.param(query.pageSize)})::int) AS pages FROM totals),
    bounds AS (SELECT *,least(${sql.param(query.page)}::bigint,pages)::int AS page FROM pagination),
    paged AS (SELECT f.* FROM filtered f ORDER BY latest DESC NULLS LAST,competition_id COLLATE "C",display_order,stage_id COLLATE "C" LIMIT ${sql.param(query.pageSize)} OFFSET (SELECT (page-1)::bigint*${sql.param(query.pageSize)} FROM bounds))
    SELECT b.*,COALESCE((SELECT jsonb_agg(jsonb_build_object('competition',p.competition,'stage',${stageSummaryJson("p")}) ORDER BY p.latest DESC NULLS LAST,p.competition_id COLLATE "C",p.display_order,p.stage_id COLLATE "C") FROM paged p),'[]'::jsonb) AS items FROM bounds b
   `;
        const result = await tx.execute<ListRow>(statement);
        const row = result.rows[0];
        return {
          items: row.items,
          page: row.page,
          pageSize: query.pageSize,
          hasMore: row.page < row.pages,
          totalStages: row.stages,
          totalCompetitions: row.competitions,
          totalPages: row.pages,
          evaluatedAt,
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }
  async listGrouped(url: string, now: Date): Promise<GroupedCompetitionPage> {
    return this.database.db.transaction(
      async (tx) => {
        const directory = await tx
          .select({ id: colleges.id })
          .from(colleges)
          .orderBy(asc(colleges.order));
        const query = parseListQuery(
          url,
          directory.map((c) => c.id),
        );
        const evaluatedAt = now.toISOString();
        const hosts = query.hosts === "all" ? null : query.hosts;
        // 分组键先去重再分页；每页只为选中的届次构造嵌套赛段。
        const statement = sql`WITH ${candidatesCte(evaluatedAt, hosts, query.q)},
    ${filteredCte(query.status)},
    grouped AS (
      SELECT competition_id,max(latest) AS latest,count(*)::int AS matched_stage_count,
       min(array_position(${statusPriority},stage->>'status')) AS status_rank
      FROM filtered GROUP BY competition_id
    ),
    totals AS (SELECT count(*)::int AS competitions,coalesce(sum(matched_stage_count),0)::int AS stages FROM grouped),
    pagination AS (SELECT *,greatest(1,ceil(competitions::numeric/${sql.param(query.pageSize)})::int) AS pages FROM totals),
    bounds AS (SELECT *,least(${sql.param(query.page)}::bigint,pages)::int AS page FROM pagination),
    paged_groups AS (
      SELECT g.* FROM grouped g
      ORDER BY g.latest DESC NULLS LAST,g.competition_id COLLATE "C"
      LIMIT ${sql.param(query.pageSize)} OFFSET (SELECT (page-1)::bigint*${sql.param(query.pageSize)} FROM bounds)
    ),
    entries AS (
      SELECT pg.competition_id,pg.latest,pg.matched_stage_count,
       (${statusPriority})[pg.status_rank] AS primary_status,
       COALESCE((SELECT jsonb_agg(${stageSummaryJson("f")} ORDER BY f.display_order,f.stage_id COLLATE "C") FROM filtered f WHERE f.competition_id=pg.competition_id),'[]'::jsonb) AS stages
      FROM paged_groups pg
    )
    SELECT b.*,COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'competition',c.data,'stages',e.stages,'primaryStatus',e.primary_status,'totalMatchedStages',e.matched_stage_count
     ) ORDER BY e.latest DESC NULLS LAST,e.competition_id COLLATE "C") FROM entries e JOIN competitions c ON c.id=e.competition_id),'[]'::jsonb) AS items
    FROM bounds b
   `;
        const result = await tx.execute<GroupedRow>(statement);
        const row = result.rows[0];
        return {
          items: row.items,
          page: row.page,
          pageSize: query.pageSize,
          hasMore: row.page < row.pages,
          totalCompetitions: row.competitions,
          totalStages: row.stages,
          totalPages: row.pages,
          evaluatedAt,
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }
  async detail(id: string): Promise<EditionRecord | undefined> {
    return this.database.db.transaction(
      async (tx) => {
        const [edition] = await tx
          .select()
          .from(tables.competitions)
          .where(
            and(
              eq(tables.competitions.id, id),
              eq(tables.competitions.publication, "published"),
            ),
          );
        if (!edition) return undefined;
        const stages = await tx
          .select()
          .from(tables.stages)
          .where(eq(tables.stages.competitionId, id))
          .orderBy(asc(tables.stages.order), asc(tables.stages.id));
        const tracks = await tx
          .select()
          .from(tables.tracks)
          .where(eq(tables.tracks.competitionId, id))
          .orderBy(asc(tables.tracks.id));
        const notices = await tx
          .select()
          .from(tables.notices)
          .where(eq(tables.notices.competitionId, id));
        const stageIds = stages.map((s) => s.id);
        const hosts = await tx
          .select()
          .from(tables.hosts)
          .where(inArray(tables.hosts.stageId, stageIds))
          .orderBy(asc(tables.hosts.collegeId));
        const eligible = await tx
          .select()
          .from(tables.eligibility)
          .where(inArray(tables.eligibility.stageId, stageIds))
          .orderBy(asc(tables.eligibility.collegeId));
        const sources = await tx
          .select()
          .from(tables.sources)
          .where(eq(tables.sources.competitionId, id))
          .orderBy(asc(tables.sources.noticeId));
        return {
          ...edition.data,
          publication: "published",
          tracks: tracks.map((t) => t.data),
          notices: notices.map((n) => n.data),
          stages: stages.map((s) => ({
            ...s.data,
            hosts: hosts
              .filter((h) => h.stageId === s.id)
              .map((h) => h.collegeId),
            scope: {
              ...s.data.scope,
              colleges: eligible
                .filter((e) => e.stageId === s.id)
                .map((e) => e.collegeId),
            },
            sourceIds: sources
              .filter((n) => n.stageId === s.id)
              .map((n) => n.noticeId),
          })),
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }
}
