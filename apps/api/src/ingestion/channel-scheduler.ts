import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  sourceById,
  sources,
  type Article,
} from "@hehuoda/sicau-connectors/notices";
import { initializeSources } from "./store.js";
import { IngestionRunner, type ScanPhase } from "./runner.js";
import {
  attachmentFetchMode,
  isRecoverableStaleAttachment,
  queueDueAttachments,
  usesSharedAttachmentWindow,
} from "./attachment-store.js";
import { scheduledWindow } from "./schedule-window.js";

const STATIC_PDF_CANONICAL_URL_REGEX =
  "^https://[^/]+/__local/[0-9A-F]/[0-9A-F]{2}/[0-9A-F]{2}/[A-Za-z0-9_]+\\.pdf$";

async function findNextRecoverableStaleNotice(
  lock: PoolClient,
  sourceId: string,
  channelId: string,
  attemptedIds: string[],
  now: Date,
): Promise<{ id: string; url: string } | null> {
  const source = sourceById(sourceId);
  const mode = attachmentFetchMode(source);
  if (mode === "off") return null;
  const staticOnly = mode === "static-embedded-pdf";
  let afterNoticeId = "";
  while (true) {
    const rows = (
      await lock.query<{
        id: string;
        url: string;
        canonical_url: string;
        article: Article | null;
      }>(
        `SELECT n.id,n.url,a.canonical_url,v.article
           FROM ingestion_attachments a
           JOIN ingestion_notices n ON n.id=a.notice_id
           LEFT JOIN ingestion_versions v ON v.id=n.latest_version
           JOIN ingestion_notice_channels nc ON nc.notice_id=n.id
           JOIN ingestion_channels c ON c.source_id=nc.source_id AND c.id=nc.channel_id
           JOIN ingestion_sources s ON s.id=c.source_id
          WHERE n.source_id=$1 AND nc.channel_id=$2 AND a.state='stale'
            AND c.enabled AND s.enabled
            AND (c.backoff_until IS NULL OR c.backoff_until<=$4)
            AND NOT (n.id=ANY($3::text[]))
            AND n.id > $5
            AND ($6::boolean = false OR a.canonical_url ~ $7)
          ORDER BY n.id,a.id LIMIT 50`,
        [
          sourceId,
          channelId,
          attemptedIds,
          now,
          afterNoticeId,
          staticOnly,
          STATIC_PDF_CANONICAL_URL_REGEX,
        ],
      )
    ).rows;
    if (!rows.length) return null;
    for (const row of rows) {
      if (isRecoverableStaleAttachment(source, row.canonical_url, row.article))
        return { id: row.id, url: row.url };
    }
    if (rows.length < 50) return null;
    afterNoticeId = rows[rows.length - 1]!.id;
  }
}

async function countRecoverableStaleAttachments(
  lock: PoolClient,
): Promise<number> {
  if (usesSharedAttachmentWindow()) {
    return (
      await lock.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM ingestion_attachments a JOIN ingestion_notices n ON n.id=a.notice_id
         WHERE a.state='stale' AND EXISTS(SELECT 1 FROM ingestion_notice_channels nc JOIN ingestion_channels c ON c.source_id=nc.source_id AND c.id=nc.channel_id JOIN ingestion_sources s ON s.id=c.source_id WHERE nc.notice_id=n.id AND c.enabled AND s.enabled)`,
      )
    ).rows[0]!.count;
  }
  const staticSources = sources
    .filter((s) => attachmentFetchMode(s) === "static-embedded-pdf")
    .map((s) => s.id);
  if (!staticSources.length) return 0;
  let total = 0;
  let afterAttachmentId = "";
  while (true) {
    const rows = (
      await lock.query<{
        attachment_id: string;
        source_id: string;
        canonical_url: string;
        article: Article | null;
      }>(
        `SELECT a.id::text AS attachment_id,n.source_id,a.canonical_url,v.article
           FROM ingestion_attachments a
           JOIN ingestion_notices n ON n.id=a.notice_id
           LEFT JOIN ingestion_versions v ON v.id=n.latest_version
          WHERE a.state='stale'
            AND n.source_id=ANY($1::text[])
            AND a.canonical_url ~ $2
            AND a.id::text > $3
            AND EXISTS(SELECT 1 FROM ingestion_notice_channels nc JOIN ingestion_channels c ON c.source_id=nc.source_id AND c.id=nc.channel_id JOIN ingestion_sources s ON s.id=c.source_id WHERE nc.notice_id=n.id AND c.enabled AND s.enabled)
          ORDER BY a.id::text LIMIT 100`,
        [staticSources, STATIC_PDF_CANONICAL_URL_REGEX, afterAttachmentId],
      )
    ).rows;
    if (!rows.length) break;
    for (const row of rows) {
      if (
        isRecoverableStaleAttachment(
          sourceById(row.source_id),
          row.canonical_url,
          row.article,
        )
      )
        total++;
    }
    if (rows.length < 100) break;
    afterAttachmentId = rows[rows.length - 1]!.attachment_id;
  }
  return total;
}

interface FreshCheck {
  status: string;
  taskId?: string;
  runId?: string;
}
interface RoundRow {
  id: string;
  fresh_check_status: Record<string, FreshCheck>;
  budget_usage: {
    requests?: number;
    downloadedBytes?: number;
    elapsedMs?: number;
    taskIds?: string[];
  };
  finished_at: Date | null;
}
export class ChannelRoundRunner {
  constructor(
    private readonly pool: Pool,
    private readonly runner = new IngestionRunner(pool),
    private readonly now = () => new Date(),
  ) {}
  async run(
    limits: {
      requests?: number;
      durationMs?: number;
      sliceRequests?: number;
    } = {},
    signal?: AbortSignal,
  ) {
    const requestLimit = limits.requests ?? 200,
      duration = limits.durationMs ?? 900000,
      slice = limits.sliceRequests ?? 10;
    if (
      ![requestLimit, duration, slice].every(Number.isInteger) ||
      requestLimit < 1 ||
      requestLimit > 200 ||
      duration < 1000 ||
      duration > 900000 ||
      slice < 1 ||
      slice > 200
    )
      throw new Error("调度轮预算超出边界");
    await initializeSources(this.pool);
    const lock = await this.pool.connect();
    const started = this.now().getTime();
    let round: RoundRow | undefined;
    const window = scheduledWindow(this.now());
    // 协调锁不代替23000网络锁；每个工作片仍通过同一个runner取得全局锁。
    try {
      if (
        !(await lock.query("SELECT pg_try_advisory_lock(23006) AS locked"))
          .rows[0].locked
      )
        return { status: "locked" };
      round = (
        await lock.query(
          "SELECT * FROM ingestion_rounds WHERE due_at=$1 ORDER BY started_at LIMIT 1",
          [window.dueAt],
        )
      ).rows[0];
      if (round?.finished_at) return { status: "succeeded", roundId: round.id };
      if (!round)
        round = (
          await lock.query(
            "INSERT INTO ingestion_rounds(id,due_at,next_due_at,status,started_at) VALUES($1,$2,$3,'running',$4) RETURNING *",
            [randomUUID(), window.dueAt, window.nextDueAt, this.now()],
          )
        ).rows[0];
      if (!round) throw new Error("调度轮未创建");
      // Queue before checking the round status: old approvals cannot outlive a due recheck.
      await queueDueAttachments(this.pool, window.dueAt);
      // 工作进程可能在片完成、轮统计落账前退出；以逐请求持久化的run消耗重建预算。
      const consumed = (
        await lock.query(
          "SELECT COALESCE(sum((budget_usage->>'requests')::int),0) AS requests,COALESCE(sum((budget_usage->>'downloadedBytes')::bigint),0) AS bytes,COALESCE(sum((budget_usage->>'elapsedMs')::bigint),0) AS elapsed,COALESCE(array_agg(DISTINCT task_id) FILTER(WHERE task_id IS NOT NULL),'{}'::text[]) AS tasks FROM ingestion_runs WHERE round_id=$1",
          [round.id],
        )
      ).rows[0];
      round.budget_usage = {
        ...round.budget_usage,
        requests: Number(consumed.requests),
        downloadedBytes: Number(consumed.bytes),
        elapsedMs: Math.max(
          round.budget_usage.elapsedMs ?? 0,
          Number(consumed.elapsed),
        ),
        taskIds: [
          ...new Set([
            ...(round.budget_usage.taskIds ?? []),
            ...(consumed.tasks as string[]),
          ]),
        ],
      };
      let used = 0,
        downloaded = 0;
      let roundBudgetExhausted = false;
      const localDurationExhausted = new Set<string>();
      let sharedRemaining = Number.POSITIVE_INFINITY;
      const minRegularSlice = Math.min(2, slice, requestLimit);
      const minAttachmentSlice = Math.min(3, slice, requestLimit);
      const refreshSharedBudget = async () => {
        if (!usesSharedAttachmentWindow()) {
          sharedRemaining = Number.POSITIVE_INFINITY;
          return;
        }
        const shared = (
          await lock.query<{ requests: number }>(
            "SELECT requests FROM ingestion_network_windows WHERE due_at=$1",
            [window.dueAt],
          )
        ).rows[0];
        sharedRemaining = Math.max(0, 200 - Number(shared?.requests ?? 0));
        if (sharedRemaining === 0) roundBudgetExhausted = true;
      };
      await refreshSharedBudget();
      const availableRequests = () =>
        Math.min(
          requestLimit - used - (round!.budget_usage.requests ?? 0),
          sharedRemaining,
        );
      const required = new Set(round.budget_usage.taskIds ?? []);
      const fresh = round.fresh_check_status;
      const save = async () =>
        lock.query(
          "UPDATE ingestion_rounds SET fresh_check_status=$2,budget_usage=budget_usage || $3::jsonb WHERE id=$1",
          [
            round!.id,
            JSON.stringify(fresh),
            JSON.stringify({
              requests: (round!.budget_usage.requests ?? 0) + used,
              downloadedBytes:
                (round!.budget_usage.downloadedBytes ?? 0) + downloaded,
              elapsedMs:
                (round!.budget_usage.elapsedMs ?? 0) +
                Math.max(0, this.now().getTime() - started),
              taskIds: [...required],
            }),
          ],
        );
      const room = (minRequests = minRegularSlice) =>
        !signal?.aborted &&
        !roundBudgetExhausted &&
        availableRequests() >= minRequests &&
        this.now().getTime() - started + (round!.budget_usage.elapsedMs ?? 0) <
          duration - 1000;
      const work = async (
        sourceId: string,
        channelId: string,
        phase: ScanPhase,
        taskId?: string,
        attachmentUrl?: string,
      ) => {
        const result = await this.runner.scan(
          {
            sourceId,
            channelId,
            phase: attachmentUrl ? undefined : phase,
            url: attachmentUrl,
            taskId,
            roundId: round!.id,
            trigger: attachmentUrl ? "manual" : "scheduled",
            workSliceRequests: Math.max(
              1,
              Math.min(slice, availableRequests()),
            ),
            workSliceDurationMs: Math.max(
              1000,
              duration -
                (round!.budget_usage.elapsedMs ?? 0) -
                (this.now().getTime() - started),
            ),
          },
          signal,
          { roundId: round!.id },
        );
        const runId = "runId" in result ? result.runId : null;
        const row = runId
          ? (
              await lock.query(
                "SELECT task_id,budget_usage,counts,status FROM ingestion_runs WHERE id=$1",
                [runId],
              )
            ).rows[0]
          : null;
        if (row?.task_id) required.add(row.task_id);
        if (row) {
          used += row.budget_usage.requests ?? 0;
          downloaded += row.budget_usage.downloadedBytes ?? 0;
        }
        const runErrors =
          "errors" in result && Array.isArray(result.errors)
            ? result.errors
            : [];
        if (
          runErrors.some(
            (e) =>
              "kind" in e &&
              e.kind === "budget" &&
              /共享请求预算耗尽/.test(e.message),
          )
        )
          roundBudgetExhausted = true;
        await refreshSharedBudget();
        const pages = Number(row?.budget_usage?.pages ?? 0);
        const counts = row?.counts ?? {};
        const zeroBudgetOnlyProgress =
          pages === 0 &&
          Number(counts.new ?? 0) === 0 &&
          Number(counts.changed ?? 0) === 0 &&
          Number(counts.unchanged ?? 0) === 0 &&
          Number(counts.ignored ?? 0) === 0 &&
          Number(counts.failed ?? 0) === 0;
        const shouldRotate =
          result.status !== "locked" &&
          result.status !== "skipped" &&
          !!row &&
          !zeroBudgetOnlyProgress;
        if (
          !roundBudgetExhausted &&
          zeroBudgetOnlyProgress &&
          this.now().getTime() -
            started +
            (round!.budget_usage.elapsedMs ?? 0) <
            duration - 1000 &&
          runErrors.some(
            (e) => "kind" in e && e.kind === "budget" && /时长/.test(e.message),
          )
        )
          localDurationExhausted.add(`${sourceId}/${channelId}`);
        if (shouldRotate) {
          // 持久轮转顺序；仅在真实有进展或产生源错误时让出队首，纯预算零进展/锁冲突/空跳过不误推队尾。
          await lock.query(
            "UPDATE ingestion_channels SET rotation_seq=(SELECT COALESCE(max(rotation_seq),0)+1 FROM ingestion_channels) WHERE source_id=$1 AND id=$2",
            [sourceId, channelId],
          );
          await lock.query(
            "UPDATE ingestion_rounds SET rotation_cursor=$2 WHERE id=$1",
            [round!.id, `${sourceId}/${channelId}`],
          );
        }
        await save();
        return { result, row, runId };
      };
      const channels = (
        await lock.query(
          "SELECT c.source_id,c.id,c.backoff_until FROM ingestion_channels c JOIN ingestion_sources s ON s.id=c.source_id WHERE c.enabled AND s.enabled ORDER BY c.rotation_seq,c.source_id,c.id",
        )
      ).rows;
      for (const c of channels) {
        const key = `${c.source_id}/${c.id}`;
        fresh[key] ??= { status: "pending" };
      }
      await save();
      for (const c of channels) {
        const key = `${c.source_id}/${c.id}`;
        if (fresh[key]?.status === "checked") continue;
        if (c.backoff_until && new Date(c.backoff_until) > this.now()) {
          fresh[key] = {
            ...(fresh[key]?.taskId ? { taskId: fresh[key].taskId } : {}),
            status: "backoff",
          };
          await save();
          continue;
        }
        if (!room()) break;
        const previous = (
          await lock.query(
            "SELECT t.id,r.id AS run_id,r.counts,r.budget_usage FROM ingestion_scan_tasks t LEFT JOIN ingestion_runs r ON r.id=t.leaf_run_id WHERE t.round_id=$1 AND t.source_id=$2 AND t.channel_id=$3 AND t.phase='fresh' ORDER BY t.created_at DESC,t.id DESC LIMIT 1",
            [round.id, c.source_id, c.id],
          )
        ).rows[0];
        if (previous?.budget_usage?.pages > 0 && !previous.counts.failed) {
          fresh[key] = {
            status: "checked",
            taskId: previous.id,
            runId: previous.run_id,
          };
          required.add(previous.id);
          await save();
          continue;
        }
        const { row, runId, result } = await work(
          c.source_id,
          c.id,
          "fresh",
          previous?.id,
        );
        const resolvedTaskId = row?.task_id ?? previous?.id;
        fresh[key] = {
          status:
            row?.budget_usage.pages > 0 && !row.counts.failed
              ? "checked"
              : result.status === "locked"
                ? "pending"
                : row?.counts.failed
                  ? "failed"
                  : "pending",
          ...(resolvedTaskId ? { taskId: resolvedTaskId } : {}),
          ...(runId ? { runId } : {}),
        };
        await save();
      }
      // 附件积压按栏目轮转；不让历史补抓占满预算，也不因 HTML 304 跳过附件。
      if (
        channels.some(
          (c) => attachmentFetchMode(sourceById(c.source_id)) !== "off",
        )
      ) {
        const attemptedAttachments = new Set<string>();
        let progressed = true;
        while (room(minAttachmentSlice) && progressed) {
          progressed = false;
          for (const c of channels) {
            if (!room(minAttachmentSlice)) break;
            if (localDurationExhausted.has(`${c.source_id}/${c.id}`)) continue;
            const next = await findNextRecoverableStaleNotice(
              lock,
              c.source_id,
              c.id,
              [...attemptedAttachments],
              this.now(),
            );
            if (!next) continue;
            attemptedAttachments.add(next.id);
            progressed = true;
            const { result } = await work(
              c.source_id,
              c.id,
              "revisit",
              undefined,
              next.url,
            );
            if (result.status === "locked" || roundBudgetExhausted) {
              progressed = false;
              break;
            }
          }
        }
      }
      // 新通知机会全部分配后，再建立/接续各自独立范围的历史、复查和重试任务。
      // 单栏目局部时长预算耗尽只跳过该栏目本身，不永久阻断其他正常栏目的 Phase 2。
      if (
        channels.every((c) => {
          const key = `${c.source_id}/${c.id}`;
          return (
            (fresh[key]?.status && fresh[key].status !== "pending") ||
            localDurationExhausted.has(key)
          );
        })
      ) {
        const attempted = new Set<string>();
        while (room()) {
          const due = (
            await lock.query(
              `SELECT c.source_id,c.id,c.activated_on::text AS activated_on,c.rotation_seq FROM ingestion_channels c JOIN ingestion_sources s ON s.id=c.source_id WHERE c.enabled AND s.enabled AND (c.backoff_until IS NULL OR c.backoff_until<=$1) ORDER BY c.rotation_seq,c.source_id,c.id`,
              [this.now()],
            )
          ).rows;
          let next:
            | {
                sourceId: string;
                channelId: string;
                phase: ScanPhase;
                taskId?: string;
              }
            | undefined;
          for (const c of due) {
            if (localDurationExhausted.has(`${c.source_id}/${c.id}`)) continue;
            const tasks = (
              await lock.query(
                "SELECT id,phase,status,to_date::text AS to_date FROM ingestion_scan_tasks WHERE source_id=$1 AND channel_id=$2 ORDER BY CASE WHEN status NOT IN ('succeeded','superseded') THEN 0 ELSE 1 END,updated_at,id",
                [c.source_id, c.id],
              )
            ).rows;
            const pending = tasks.find(
              (t) =>
                !["succeeded", "superseded"].includes(t.status) &&
                !attempted.has(t.id) &&
                !attempted.has(`${c.source_id}/${c.id}/${t.phase}`),
            );
            if (pending) {
              attempted.add(pending.id);
              attempted.add(`${c.source_id}/${c.id}/${pending.phase}`);
              next = {
                sourceId: c.source_id,
                channelId: c.id,
                phase: pending.phase,
                taskId: pending.id,
              };
              break;
            }
            for (const phase of ["backfill", "revisit", "retry"] as const) {
              const key = `${c.source_id}/${c.id}/${phase}`;
              if (
                attempted.has(key) ||
                (phase === "backfill" &&
                  tasks.some(
                    (t) =>
                      t.phase === phase &&
                      t.status === "succeeded" &&
                      t.to_date === c.activated_on,
                  ))
              )
                continue;
              attempted.add(key);
              next = { sourceId: c.source_id, channelId: c.id, phase };
              break;
            }
            if (next) break;
          }
          if (!next) break;
          const { result, row } = await work(
            next.sourceId,
            next.channelId,
            next.phase,
            next.taskId,
          );
          if (row?.task_id) attempted.add(row.task_id);
          if (result.status === "locked" || roundBudgetExhausted) break;
        }
      }
      // 核对明确任务范围；失败/积压保留partial，不用“调度函数结束”冒充本轮完成。
      const pendingFreshTaskIds = Object.values(fresh)
        .filter(
          (value): value is FreshCheck & { taskId: string } =>
            typeof value.taskId === "string" &&
            value.taskId.length > 0 &&
            !["checked", "backoff"].includes(value.status),
        )
        .map((value) => value.taskId);
      if (pendingFreshTaskIds.length) {
        const completedFresh = new Set(
          (
            await lock.query<{ id: string }>(
              `SELECT t.id FROM ingestion_scan_tasks t
                WHERE t.id=ANY($1::text[]) AND t.status='succeeded'
                  AND EXISTS(SELECT 1 FROM ingestion_runs r WHERE r.task_id=t.id AND COALESCE((r.budget_usage->>'pages')::int,0)>0)`,
              [pendingFreshTaskIds],
            )
          ).rows.map((r) => r.id),
        );
        for (const value of Object.values(fresh)) {
          if (
            value.taskId &&
            !["checked", "backoff"].includes(value.status) &&
            completedFresh.has(value.taskId)
          )
            value.status = "checked";
        }
      }
      const incomplete = required.size
        ? (
            await lock.query(
              "SELECT count(*)::int AS count FROM ingestion_scan_tasks WHERE id=ANY($1::text[]) AND status NOT IN ('succeeded','superseded')",
              [[...required]],
            )
          ).rows[0].count
        : 0;
      const pendingAttachments = await countRecoverableStaleAttachments(lock);
      const complete =
        !pendingAttachments &&
        !incomplete &&
        channels.every((c) =>
          ["checked", "backoff"].includes(
            fresh[`${c.source_id}/${c.id}`]?.status,
          ),
        );
      await save();
      await lock.query(
        "UPDATE ingestion_rounds SET status=$2,finished_at=CASE WHEN $3 THEN $4::timestamptz ELSE NULL END WHERE id=$1",
        [round.id, complete ? "succeeded" : "partial", complete, this.now()],
      );
      // 后续轮完成旧任务时补记旧轮真实完成时刻，保留是否逾期的证据。
      if (!pendingAttachments)
        await lock.query(
          `WITH qualified_tasks AS (
             SELECT t.id
               FROM ingestion_scan_tasks t
              WHERE t.status='succeeded'
                AND EXISTS(
                  SELECT 1 FROM ingestion_runs r2
                   WHERE r2.task_id=t.id
                     AND COALESCE((r2.budget_usage->>'pages')::int,0)>0
                )
           )
           UPDATE ingestion_rounds r
              SET status='succeeded',
                  finished_at=$1,
                  fresh_check_status=COALESCE((
                    SELECT jsonb_object_agg(
                      f.key,
                      CASE
                        WHEN f.value->>'status' NOT IN ('checked','backoff')
                         AND EXISTS(SELECT 1 FROM qualified_tasks qt WHERE qt.id=NULLIF(f.value->>'taskId',''))
                        THEN f.value || '{"status":"checked"}'::jsonb
                        ELSE f.value
                      END
                    )
                    FROM jsonb_each(r.fresh_check_status) f
                  ),'{}'::jsonb)
            WHERE r.id<>$2
              AND r.finished_at IS NULL
              AND r.fresh_check_status <> '{}'::jsonb
              AND NOT EXISTS(
                SELECT 1
                  FROM jsonb_array_elements(COALESCE(r.budget_usage->'taskIds','[]')) j
                  JOIN ingestion_scan_tasks t ON t.id=j#>>'{}'
                 WHERE t.status NOT IN ('succeeded','superseded')
              )
              AND NOT EXISTS(
                SELECT 1
                  FROM jsonb_each(r.fresh_check_status) f
                 WHERE f.value->>'status' NOT IN ('checked','backoff')
                   AND NOT EXISTS(SELECT 1 FROM qualified_tasks qt WHERE qt.id=NULLIF(f.value->>'taskId',''))
              )`,
          [this.now(), round.id],
        );
      return {
        status: complete ? "succeeded" : "partial",
        roundId: round.id,
        requests: used,
      };
    } finally {
      await lock
        .query("SELECT pg_advisory_unlock(23006)")
        .catch(() => undefined);
      lock.release(true);
    }
  }
}
