import { testDatabase } from "./competition-fixture.js";
import { IngestionRunner } from "../src/ingestion/runner.js";
import { ChannelRoundRunner } from "../src/ingestion/channel-scheduler.js";
import { initializeSources, configureSource } from "../src/ingestion/store.js";
import {
  BoundedFetcher,
  sources,
  type Channel,
} from "@hehuoda/sicau-connectors/notices";
import { informationArticle } from "./notice-fixtures.js";

const source = sources[0];
const original = source.channels;
const second: Channel = {
  ...original[0],
  id: "students",
  listUrl: `https://${source.host}/students/notices.htm`,
  listPath: "^/students/(?:notices\\.htm|notices/\\d+\\.htm)$",
};
const url = (id: number) => `https://${source.host}/info/1043/${id}.htm`;
const listing = (ids: number[], next = "") =>
  ids
    .map(
      (id) =>
        `<div id="line_u_${id}"><h1 class="content-page-title"><a rel="bookmark" href="${url(id)}">2026年测试竞赛${id}</a></h1><span class="spanTime">2026-10-08</span></div>`,
    )
    .join("") +
  `<div class="p_pages">${next ? `<a href="${next}">下页</a>` : ""}</div>`;
describe("多栏目任务、全局预算与公平持续扫描", () => {
  let db: Awaited<ReturnType<typeof testDatabase>>;
  let clock: number;
  beforeAll(async () => {
    source.channels = [...original, second];
    db = await testDatabase();
  });
  afterAll(async () => {
    source.channels = original;
    await db?.close();
  });
  beforeEach(async () => {
    clock = Date.parse("2026-10-28T04:00:00Z");
    source.channels = [...original, second];
    await db.pool.query("TRUNCATE ingestion_sources CASCADE");
    await db.pool.query("TRUNCATE ingestion_rounds CASCADE");
    await initializeSources(db.pool);
    await db.pool.query(
      "UPDATE ingestion_sources SET enabled=false WHERE id<>$1",
      [source.id],
    );
    await db.pool.query(
      "UPDATE ingestion_channels SET enabled=true,verification_status='verified',activated_on='2026-10-28' WHERE source_id=$1",
      [source.id],
    );
  });
  function scanner(
    pages: Record<string, string>,
    requests: string[],
    failing = new Set<string>(),
  ) {
    return new IngestionRunner(
      db.pool,
      (s, l) =>
        new BoundedFetcher(
          s,
          l,
          async (u) => {
            requests.push(u.toString());
            return {
              status:
                u.pathname === "/robots.txt"
                  ? 404
                  : failing.has(u.toString())
                    ? 429
                    : 200,
              headers: {},
              body: new TextEncoder().encode(
                u.pathname === "/robots.txt"
                  ? ""
                  : (pages[u.toString()] ?? informationArticle),
              ),
            };
          },
          () => clock,
          async (ms) => {
            clock += ms;
          },
        ),
      () => new Date(clock),
    );
  }
  it("轮协调锁阻止手动CLI/API扫描插入工作片之间，所有网络仍全局串行", async () => {
    const coordinator = await db.pool.connect();
    await coordinator.query("SELECT pg_advisory_lock(23006)");
    const requests: string[] = [];
    try {
      expect(
        (
          await scanner({ [source.listUrl]: listing([100]) }, requests).scan({
            sourceId: source.id,
            phase: "fresh",
          })
        ).status,
      ).toBe("locked");
      expect(requests).toHaveLength(0);
      expect(
        (
          await scanner({ [source.listUrl]: listing([100]) }, requests).scan({
            sourceId: source.id,
            phase: "fresh",
            roundId: "00000000-0000-4000-8000-000000000174",
          })
        ).status,
      ).toBe("locked");
    } finally {
      await coordinator.query("SELECT pg_advisory_unlock(23006)");
      coordinator.release(true);
    }
    expect(
      (
        await scanner({ [source.listUrl]: listing([100]) }, requests).scan({
          sourceId: source.id,
          phase: "fresh",
        })
      ).status,
    ).toBe("succeeded");
  });
  it("同一来源双栏目发现同URL只维护一条版本候选链并保留两个关联", async () => {
    const runner = scanner(
      { [source.listUrl]: listing([100]), [second.listUrl]: listing([100]) },
      [],
    );
    expect(
      await runner.scan({ sourceId: source.id, phase: "fresh" }),
    ).toMatchObject({ status: "succeeded", counts: { new: 1 } });
    expect(
      await runner.scan({
        sourceId: source.id,
        channelId: second.id,
        phase: "fresh",
      }),
    ).toMatchObject({ status: "succeeded", counts: { new: 0 } });
    const counts = (
      await db.pool.query(
        "SELECT (SELECT count(*)::int FROM ingestion_notices) notices,(SELECT count(*)::int FROM ingestion_versions) versions,(SELECT count(*)::int FROM ingestion_candidates) candidates,(SELECT count(*)::int FROM ingestion_notice_channels) links",
      )
    ).rows[0];
    expect(counts).toEqual({
      notices: 1,
      versions: 1,
      candidates: 1,
      links: 2,
    });
  });
  it("旧版CLI只更新source时仍同步默认栏目，且不能绕过已拒绝的核验", async () => {
    await db.pool.query(
      "UPDATE ingestion_sources SET enabled=false WHERE id=$1",
      [source.id],
    );
    await db.pool.query(
      "UPDATE ingestion_sources SET enabled=true,settings=settings || '{\"requests\":3}'::jsonb WHERE id=$1",
      [source.id],
    );
    expect(
      (
        await db.pool.query(
          "SELECT enabled,settings FROM ingestion_channels WHERE source_id=$1 AND id='default'",
          [source.id],
        )
      ).rows[0],
    ).toEqual({ enabled: true, settings: {} });
    await db.pool.query(
      "UPDATE ingestion_channels SET enabled=false,verification_status='rejected' WHERE source_id=$1 AND id='default'",
      [source.id],
    );
    await db.pool.query(
      "UPDATE ingestion_sources SET enabled=false WHERE id=$1",
      [source.id],
    );
    await expect(
      db.pool.query("UPDATE ingestion_sources SET enabled=true WHERE id=$1", [
        source.id,
      ]),
    ).rejects.toThrow("核验已失效");
  });
  it("backfill固定366天且预算partial后恢复不分叉，配置变化要求显式重建", async () => {
    await configureSource(db.pool, source, true, { requests: 2, maxPages: 1 });
    const runner = scanner({ [source.listUrl]: listing([100, 101]) }, []);
    const first = await runner.scan({ sourceId: source.id, phase: "backfill" });
    expect(first.status).toBe("partial");
    const task = (
      await db.pool.query(
        "SELECT *,from_date::text AS from_date,to_date::text AS to_date FROM ingestion_scan_tasks WHERE phase='backfill'",
      )
    ).rows[0];
    expect(String(task.from_date).slice(0, 10)).toBe("2025-10-28");
    expect(String(task.to_date).slice(0, 10)).toBe("2026-10-28");
    clock += 86400000;
    const changed = {
      ...original[0],
      version: `${original[0].version}-test-upgrade`,
    };
    source.channels = [changed, second];
    expect(
      await runner.scan({ sourceId: source.id, phase: "backfill" }),
    ).toMatchObject({
      status: "failed",
      errors: [expect.objectContaining({ code: "task-config-changed" })],
    });
    expect(
      (await db.pool.query("SELECT count(*)::int n FROM ingestion_scan_tasks"))
        .rows[0].n,
    ).toBe(1);
    source.channels = [...original, second];
    await configureSource(db.pool, source, true, { requests: 80 });
    const resumed = await runner.scan({
      sourceId: source.id,
      phase: "backfill",
      taskId: task.id,
      from: "2026-10-01",
      to: "2026-10-02",
    });
    expect(resumed.status).toBe("succeeded");
    const persisted = (
      await db.pool.query(
        "SELECT options FROM ingestion_runs ORDER BY started_at DESC,id DESC LIMIT 1",
      )
    ).rows[0].options;
    expect(persisted).toMatchObject({ from: "2025-10-28", to: "2026-10-28" });
    if (!("runId" in first) || !first.runId) throw new Error("缺少run");
    expect(
      (
        await db.pool.query(
          "SELECT count(*)::int n FROM ingestion_runs WHERE options->>'resume'=$1",
          [first.runId],
        )
      ).rows[0].n,
    ).toBe(1);
    expect(
      (await runner.scan({ sourceId: source.id, resume: first.runId })).status,
    ).toBe("failed");
  });
  it("A结构失效时B仍获得新检查机会，失败退避而纯预算partial不退避", async () => {
    const requests: string[] = [];
    const runner = scanner(
      {
        [source.listUrl]: "<html>结构失效</html>",
        [second.listUrl]: listing([101]),
      },
      requests,
    );
    const job = new ChannelRoundRunner(db.pool, runner, () => new Date(clock));
    const result = await job.run({ requests: 8, sliceRequests: 3 });
    expect(result.status).toBe("partial");
    expect(requests).toContain(second.listUrl);
    expect(requests).toContain(url(101));
    const a = (
      await db.pool.query(
        "SELECT failure_count,backoff_until,last_successful_check FROM ingestion_channels WHERE source_id=$1 AND id='default'",
        [source.id],
      )
    ).rows[0];
    expect(a.failure_count).toBe(1);
    expect(a.backoff_until).not.toBeNull();
    expect(a.last_successful_check).toBeNull();
    const b = (
      await db.pool.query(
        "SELECT failure_count,last_successful_check FROM ingestion_channels WHERE source_id=$1 AND id=$2",
        [source.id, second.id],
      )
    ).rows[0];
    expect(b.failure_count).toBe(0);
    expect(b.last_successful_check).not.toBeNull();
    await db.pool.query(
      "UPDATE ingestion_channels SET failure_count=0,backoff_until=NULL WHERE source_id=$1",
      [source.id],
    );
    await configureSource(db.pool, source, true, { requests: 1 });
    expect(
      (await runner.scan({ sourceId: source.id, phase: "backfill" })).status,
    ).toBe("partial");
    expect(
      (
        await db.pool.query(
          "SELECT failure_count FROM ingestion_channels WHERE source_id=$1 AND id='default'",
          [source.id],
        )
      ).rows[0].failure_count,
    ).toBe(0);
  });
  it("工作片重启保留轮转顺序和本轮预算，下一时隙优先给未获机会的栏目", async () => {
    const requests: string[] = [];
    const runner = scanner(
      { [source.listUrl]: listing([100]), [second.listUrl]: listing([101]) },
      requests,
    );
    const first = await new ChannelRoundRunner(
      db.pool,
      runner,
      () => new Date(clock),
    ).run({ requests: 2, sliceRequests: 2 });
    expect(first.status).toBe("partial");
    expect(requests).toContain(source.listUrl);
    expect(requests).not.toContain(second.listUrl);
    requests.length = 0;
    await db.pool.query("UPDATE ingestion_rounds SET budget_usage='{}'::jsonb");
    await new ChannelRoundRunner(db.pool, runner, () => new Date(clock)).run({
      requests: 2,
      sliceRequests: 2,
    });
    expect(requests).toHaveLength(0);
    clock = Date.parse("2026-10-29T04:00:00Z");
    await new ChannelRoundRunner(db.pool, runner, () => new Date(clock)).run({
      requests: 2,
      sliceRequests: 2,
    });
    expect(requests).toContain(second.listUrl);
    expect(requests).not.toContain(source.listUrl);
    expect(
      (await db.pool.query("SELECT count(*)::int n FROM ingestion_rounds"))
        .rows[0].n,
    ).toBe(2);
  });
  it.each(["429", "timeout"])(
    "%s栏目退避后其他栏目仍推进，成功重置且退避封顶6小时",
    async (mode) => {
      let failing = true;
      const requests: string[] = [];
      const runner = new IngestionRunner(
        db.pool,
        (s, l) =>
          new BoundedFetcher(
            s,
            l,
            async (u) => {
              requests.push(u.toString());
              if (
                failing &&
                u.toString() === source.listUrl &&
                mode === "timeout"
              )
                throw new Error("controlled-timeout");
              return {
                status:
                  u.pathname === "/robots.txt"
                    ? 404
                    : failing && u.toString() === source.listUrl
                      ? 429
                      : 200,
                headers: {},
                body: new TextEncoder().encode(
                  u.pathname === "/robots.txt"
                    ? ""
                    : u.pathname.startsWith("/info/")
                      ? informationArticle
                      : listing([100]),
                ),
              };
            },
            () => clock,
            async (ms) => {
              clock += ms;
            },
          ),
        () => new Date(clock),
      );
      await new ChannelRoundRunner(db.pool, runner, () => new Date(clock)).run({
        requests: 10,
        sliceRequests: 4,
      });
      expect(requests).toContain(second.listUrl);
      let state = (
        await db.pool.query(
          "SELECT failure_count,backoff_until FROM ingestion_channels WHERE source_id=$1 AND id='default'",
          [source.id],
        )
      ).rows[0];
      expect(state.failure_count).toBe(1);
      expect(new Date(state.backoff_until).getTime() - clock).toBeGreaterThan(
        0,
      );
      for (const minutes of [30, 60, 120, 240, 360, 360]) {
        clock = new Date(state.backoff_until).getTime() + 1;
        await runner.scan({ sourceId: source.id, phase: "fresh" });
        state = (
          await db.pool.query(
            "SELECT failure_count,backoff_until FROM ingestion_channels WHERE source_id=$1 AND id='default'",
            [source.id],
          )
        ).rows[0];
        expect(new Date(state.backoff_until).getTime() - clock).toBe(
          minutes * 60000,
        );
      }
      failing = false;
      clock = new Date(state.backoff_until).getTime() + 1;
      expect(
        (await runner.scan({ sourceId: source.id, phase: "fresh" })).status,
      ).toBe("succeeded");
      expect(
        (
          await db.pool.query(
            "SELECT failure_count,backoff_until FROM ingestion_channels WHERE source_id=$1 AND id='default'",
            [source.id],
          )
        ).rows[0],
      ).toEqual({ failure_count: 0, backoff_until: null });
    },
  );
  it("剩余预算在所有阶段间有限轮转，无到期或失败不建空revisit/retry，显式重建只生成一个后继且保留旧范围", async () => {
    const runner = scanner(
      { [source.listUrl]: listing([100]), [second.listUrl]: listing([101]) },
      [],
    );
    await new ChannelRoundRunner(db.pool, runner, () => new Date(clock)).run({
      requests: 80,
      sliceRequests: 4,
    });
    expect(
      (
        await db.pool.query(
          "SELECT DISTINCT phase FROM ingestion_scan_tasks ORDER BY phase",
        )
      ).rows.map((r) => r.phase),
    ).toEqual(["backfill", "fresh"]);
    clock += 8 * 86400000;
    await db.pool.query(
      "UPDATE ingestion_notices SET health='needs-check', fetched_at=$2 WHERE url=$1",
      [url(100), new Date(clock - 8 * 86400000)],
    );
    await db.pool.query(
      "UPDATE ingestion_notices SET fetched_at=$2 WHERE url=$1",
      [url(101), new Date(clock - 8 * 86400000)],
    );
    await db.pool.query(
      "INSERT INTO ingestion_runs(id,source_id,channel_id,phase,trigger,status,options,cursor,counts) VALUES('22222222-2222-4222-8222-222222222222',$1,'default','fresh','scheduled','partial','{}'::jsonb,$2,'{\"failed\":1}'::jsonb)",
      [
        source.id,
        JSON.stringify({
          pages: [],
          pending: [{ url: url(102), title: "失败通知", publishedAt: null }],
          seen: [],
        }),
      ],
    );
    await new ChannelRoundRunner(db.pool, runner, () => new Date(clock)).run({
      requests: 80,
      sliceRequests: 4,
    });
    expect(
      (
        await db.pool.query(
          "SELECT DISTINCT phase FROM ingestion_scan_tasks ORDER BY phase",
        )
      ).rows.map((r) => r.phase),
    ).toEqual(["backfill", "fresh", "retry", "revisit"]);
    await db.pool.query(
      "UPDATE ingestion_scan_tasks SET status='superseded' WHERE phase='backfill'",
    );
    await configureSource(db.pool, source, true, { requests: 2 });
    const first = await runner.scan({ sourceId: source.id, phase: "backfill" });
    expect(first.status).toBe("partial");
    const old = (
      await db.pool.query(
        "SELECT id,cursor,from_date::text AS from_date,to_date::text AS to_date FROM ingestion_scan_tasks WHERE phase='backfill' AND status='partial'",
      )
    ).rows[0];
    source.channels = [
      { ...original[0], version: `${original[0].version}-test-upgrade` },
      second,
    ];
    expect(
      (
        await runner.scan({
          sourceId: source.id,
          phase: "backfill",
          rebuildTaskId: old.id,
        })
      ).status,
    ).toBe("partial");
    await runner.scan({
      sourceId: source.id,
      phase: "backfill",
      rebuildTaskId: old.id,
    });
    expect(
      (
        await db.pool.query(
          "SELECT count(*)::int n FROM ingestion_scan_tasks WHERE rebuild_of=$1",
          [old.id],
        )
      ).rows[0].n,
    ).toBe(1);
    const preserved = (
      await db.pool.query(
        "SELECT status,cursor,from_date::text AS from_date,to_date::text AS to_date FROM ingestion_scan_tasks WHERE id=$1",
        [old.id],
      )
    ).rows[0];
    expect(preserved).toEqual({
      status: "superseded",
      cursor: old.cursor,
      from_date: old.from_date,
      to_date: old.to_date,
    });
  });
  it("retry独立接续尚未落库的失败通知，不复制通知版本或改写原阶段范围", async () => {
    let failing = true;
    const runner = new IngestionRunner(
      db.pool,
      (s, l) =>
        new BoundedFetcher(
          s,
          l,
          async (u) => {
            if (failing && u.toString() === url(100))
              throw new Error("controlled-timeout");
            return {
              status: u.pathname === "/robots.txt" ? 404 : 200,
              headers: {},
              body: new TextEncoder().encode(
                u.pathname === "/robots.txt"
                  ? ""
                  : u.pathname.startsWith("/info/")
                    ? informationArticle
                    : listing([100]),
              ),
            };
          },
          () => clock,
          async (ms) => {
            clock += ms;
          },
        ),
      () => new Date(clock),
    );
    expect(
      (await runner.scan({ sourceId: source.id, phase: "fresh" })).status,
    ).toBe("partial");
    const originalTask = (
      await db.pool.query(
        "SELECT id,from_date::text,to_date::text FROM ingestion_scan_tasks WHERE phase='fresh'",
      )
    ).rows[0];
    failing = false;
    expect(
      await runner.scan({ sourceId: source.id, phase: "retry" }),
    ).toMatchObject({ status: "succeeded", counts: { new: 1 } });
    expect(
      (
        await db.pool.query(
          "SELECT id,from_date::text,to_date::text FROM ingestion_scan_tasks WHERE id=$1",
          [originalTask.id],
        )
      ).rows[0],
    ).toEqual(originalTask);
    expect(
      (await db.pool.query("SELECT count(*)::int n FROM ingestion_versions"))
        .rows[0].n,
    ).toBe(1);
  });
  it("缺少状态行的新栏目preview不发请求，backfill新任务不能指定另一范围", async () => {
    await db.pool.query(
      "DELETE FROM ingestion_channels WHERE source_id=$1 AND id=$2",
      [source.id, second.id],
    );
    const requests: string[] = [];
    const runner = scanner({ [second.listUrl]: listing([100]) }, requests);
    expect(
      (
        await runner.scan({
          sourceId: source.id,
          channelId: second.id,
          phase: "fresh",
          preview: true,
        })
      ).status,
    ).toBe("disabled");
    expect(requests).toHaveLength(0);
    expect(
      (
        await runner.scan({
          sourceId: source.id,
          phase: "backfill",
          from: "2026-01-01",
          to: "2026-01-02",
        })
      ).status,
    ).toBe("failed");
    expect(
      (await db.pool.query("SELECT count(*)::int n FROM ingestion_scan_tasks"))
        .rows[0].n,
    ).toBe(0);
  });
  it("任务完成写失败不会留下成功run与running task，恢复后可完成同一任务", async () => {
    await db.pool.query(
      "CREATE FUNCTION reject_task_finish() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='succeeded' THEN RAISE EXCEPTION 'controlled task finish failure'; END IF; RETURN NEW; END; $$; CREATE TRIGGER reject_finish BEFORE UPDATE OF status ON ingestion_scan_tasks FOR EACH ROW EXECUTE FUNCTION reject_task_finish()",
    );
    const runner = scanner({ [source.listUrl]: listing([100]) }, []);
    try {
      expect(
        (await runner.scan({ sourceId: source.id, phase: "fresh" })).status,
      ).toBe("failed");
    } finally {
      await db.pool.query(
        "DROP TRIGGER reject_finish ON ingestion_scan_tasks; DROP FUNCTION reject_task_finish()",
      );
    }
    expect(
      (
        await db.pool.query(
          "SELECT count(*)::int n FROM ingestion_runs r JOIN ingestion_scan_tasks t ON t.leaf_run_id=r.id WHERE r.status='succeeded' AND t.status<>'succeeded'",
        )
      ).rows[0].n,
    ).toBe(0);
    expect(
      (await runner.scan({ sourceId: source.id, phase: "fresh" })).status,
    ).toBe("succeeded");
    expect(
      (
        await db.pool.query(
          "SELECT count(*)::int n FROM ingestion_scan_tasks WHERE status='succeeded'",
        )
      ).rows[0].n,
    ).toBe(1);
  });
  it("在途请求开始前已持久化预算预留，进程退出不会重置本轮网络额度", async () => {
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>((resolve) => {
        enter = resolve;
      }),
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
    const runner = new IngestionRunner(
      db.pool,
      (s, l) =>
        new BoundedFetcher(
          s,
          l,
          async () => {
            enter();
            await gate;
            return { status: 404, headers: {}, body: new Uint8Array() };
          },
          () => clock,
          async (ms) => {
            clock += ms;
          },
        ),
      () => new Date(clock),
    );
    await configureSource(db.pool, source, true, { requests: 1 });
    const pending = runner.scan({ sourceId: source.id, phase: "fresh" });
    await entered;
    try {
      expect(
        (
          await db.pool.query(
            "SELECT budget_usage->>'requests' n FROM ingestion_runs WHERE status='running'",
          )
        ).rows[0].n,
      ).toBe("1");
    } finally {
      release();
    }
    expect((await pending).status).toBe("partial");
  });
  it("preview不写来源栏目任务运行通知或关联，页数与时长预算均保留进度", async () => {
    await configureSource(db.pool, source, true, { maxPages: 1 });
    const before = (
      await db.pool.query(
        "SELECT (SELECT count(*) FROM ingestion_runs) runs,(SELECT count(*) FROM ingestion_scan_tasks) tasks,(SELECT count(*) FROM ingestion_notice_channels) links",
      )
    ).rows[0];
    const runner = scanner(
      {
        [source.listUrl]: listing(
          [100],
          `https://${source.host}/xygl/tz/1.htm`,
        ),
      },
      [],
    );
    expect(
      (
        await runner.scan({
          sourceId: source.id,
          phase: "backfill",
          preview: true,
        })
      ).status,
    ).toBe("partial");
    expect(
      (
        await db.pool.query(
          "SELECT (SELECT count(*) FROM ingestion_runs) runs,(SELECT count(*) FROM ingestion_scan_tasks) tasks,(SELECT count(*) FROM ingestion_notice_channels) links",
        )
      ).rows[0],
    ).toEqual(before);
    await configureSource(db.pool, source, true, { maxPages: 1 });
    expect(
      await runner.scan({ sourceId: source.id, phase: "backfill" }),
    ).toMatchObject({
      status: "partial",
      cursor: { pages: [`https://${source.host}/xygl/tz/1.htm`] },
    });
    await configureSource(db.pool, source, true, { durationMs: 1000 });
    expect(
      await runner.scan({ sourceId: source.id, phase: "fresh" }),
    ).toMatchObject({ status: "partial", counts: { failed: 0 } });
  });
  it("单页栏目本地 backfill 扫描到达单页末尾即结束，且不伪造多页翻页", async () => {
    const horticulture = sources.find((item) => item.id === "horticulture")!;
    await db.pool.query(
      "UPDATE ingestion_sources SET enabled=true WHERE id='horticulture'",
    );
    await db.pool.query(
      "UPDATE ingestion_channels SET enabled=true,verification_status='verified',activated_on='2026-10-28' WHERE source_id='horticulture' AND id='default'",
    );
    const singlePageHtml = `<ul><li id="line_u10_0"><div class="date"><p class="str">2026-10</p><p>21</p></div><div class="xwdd"><h1><a href="../info/1058/9372.htm">2026年测试竞赛报名通知</a></h1></div></li></ul><div class="pb_sys_common"><span class="p_pages"><span class="p_first_d p_fun_d">首页</span><span class="p_prev_d p_fun_d">上页</span><span class="p_no_d">1</span><span class="p_next_d p_fun_d">下页</span><span class="p_last_d p_fun_d">尾页</span></span></div>`;
    const articleHtml = `<form name="_newscontent_fromname"><div class="content"><h3>2026年测试竞赛报名通知</h3><span class="pr">发布日期：2026-10-21</span><div id="vsb_content_2" class="content"><div class="v_news_content"><p>各位同学：现举办2026年测试竞赛校内选拔赛，报名截止2026年10月30日。</p></div></div></div></form>`;
    const requests: string[] = [];
    const runner = new IngestionRunner(
      db.pool,
      (s, l) =>
        new BoundedFetcher(
          s,
          l,
          async (u) => {
            requests.push(u.toString());
            return {
              status: u.pathname === "/robots.txt" ? 404 : 200,
              headers: {},
              body: new TextEncoder().encode(
                u.pathname === "/robots.txt"
                  ? ""
                  : u.toString() === horticulture.listUrl
                    ? singlePageHtml
                    : articleHtml,
              ),
            };
          },
          () => clock,
          async (ms) => {
            clock += ms;
          },
        ),
      () => new Date(clock),
    );
    const result = await runner.scan({
      sourceId: "horticulture",
      channelId: "default",
      phase: "backfill",
    });
    expect(result).toMatchObject({
      status: "succeeded",
      source: "horticulture",
      channelId: "default",
      phase: "backfill",
      budgetUsage: { pages: 1 },
      cursor: { pages: [], pending: [] },
      counts: { discovered: 1, new: 1, failed: 0 },
    });
    expect(requests).toEqual([
      "https://yyx.sicau.edu.cn/robots.txt",
      "https://yyx.sicau.edu.cn/xyxw/xytz.htm",
      "https://yyx.sicau.edu.cn/info/1058/9372.htm",
    ]);
  });

  it("fresh跳过已知且版本一致URL而不改fetched_at，但升级/needs-check/显式url仍重抓", async () => {
    const requests: string[] = [];
    const runner = scanner({ [source.listUrl]: listing([100]) }, requests);
    expect(
      await runner.scan({ sourceId: source.id, phase: "fresh" }),
    ).toMatchObject({ status: "succeeded", counts: { new: 1 } });

    const beforeNotice = (
      await db.pool.query<{ id: string; fetched_at: Date }>(
        "SELECT id, fetched_at FROM ingestion_notices WHERE url=$1",
        [url(100)],
      )
    ).rows[0]!;
    const beforeLink = (
      await db.pool.query<{ last_discovered_at: Date }>(
        "SELECT last_discovered_at FROM ingestion_notice_channels WHERE notice_id=$1 AND channel_id='default'",
        [beforeNotice.id],
      )
    ).rows[0]!;

    await db.pool.query(
      "UPDATE ingestion_candidates SET extraction_key='stale-rule-key' WHERE notice_id=$1",
      [beforeNotice.id],
    );
    clock += 3600_000;
    requests.length = 0;
    expect(
      await runner.scan({ sourceId: source.id, phase: "fresh" }),
    ).toMatchObject({
      status: "succeeded",
      counts: { new: 0, unchanged: 1 },
    });
    expect(requests).toEqual([
      `https://${source.host}/robots.txt`,
      source.listUrl,
    ]);
    const afterNotice = (
      await db.pool.query<{ fetched_at: Date }>(
        "SELECT fetched_at FROM ingestion_notices WHERE id=$1",
        [beforeNotice.id],
      )
    ).rows[0]!;
    expect(afterNotice.fetched_at.getTime()).toBe(
      beforeNotice.fetched_at.getTime(),
    );
    const afterLink = (
      await db.pool.query<{ last_discovered_at: Date }>(
        "SELECT last_discovered_at FROM ingestion_notice_channels WHERE notice_id=$1 AND channel_id='default'",
        [beforeNotice.id],
      )
    ).rows[0]!;
    expect(afterLink.last_discovered_at.getTime()).toBeGreaterThanOrEqual(
      beforeLink.last_discovered_at.getTime(),
    );
    const refreshedKey = (
      await db.pool.query<{ extraction_key: string | null }>(
        "SELECT extraction_key FROM ingestion_candidates WHERE notice_id=$1",
        [beforeNotice.id],
      )
    ).rows[0]!.extraction_key;
    expect(refreshedKey).not.toBe("stale-rule-key");

    // 显式 url 仍真实请求
    requests.length = 0;
    await runner.scan({ sourceId: source.id, phase: "fresh", url: url(100) });
    expect(requests).toContain(url(100));

    // needs-check 仍真实请求
    await db.pool.query(
      "UPDATE ingestion_notices SET health='needs-check' WHERE id=$1",
      [beforeNotice.id],
    );
    requests.length = 0;
    await runner.scan({ sourceId: source.id, phase: "fresh" });
    expect(requests).toContain(url(100));

    // adapter_version 升级仍真实请求
    source.channels = [
      { ...original[0], version: `${original[0].version}-v2` },
      second,
    ];
    requests.length = 0;
    await runner.scan({ sourceId: source.id, phase: "fresh" });
    expect(requests).toContain(url(100));
  });

  it("开启附件时正文已落库但附件因预算中断留pending，fresh续跑不会吞掉附件恢复", async () => {
    const previousAttachments = process.env.INGESTION_ATTACHMENTS_ENABLED;
    process.env.INGESTION_ATTACHMENTS_ENABLED = "true";
    try {
      const requests: string[] = [];
      const runner = new IngestionRunner(
        db.pool,
        (s, l) =>
          new BoundedFetcher(
            s,
            l,
            async (u) => {
              requests.push(u.toString());
              if (u.pathname === "/robots.txt")
                return {
                  status: 404,
                  headers: {} as Record<string, string>,
                  body: new Uint8Array(),
                };
              if (u.pathname.endsWith("download.jsp"))
                return {
                  status: 200,
                  headers: { "content-type": "application/pdf" } as Record<
                    string,
                    string
                  >,
                  body: Buffer.from("%PDF-1.7\nrule"),
                };
              return {
                status: 200,
                headers: { etag: '"v1"' } as Record<string, string>,
                body: Buffer.from(
                  u.toString() === source.listUrl
                    ? listing([100])
                    : informationArticle,
                ),
              };
            },
            () => clock,
            async (ms) => {
              clock += ms;
            },
          ),
        () => new Date(clock),
        async (_bytes, mediaType) => ({
          mediaType,
          extractorVersion: "test/1",
          status: "extracted",
          segments: [{ kind: "page", index: 1, text: "参赛规则" }],
        }),
      );
      await configureSource(db.pool, source, true, { requests: 3 });
      const first = await runner.scan({ sourceId: source.id, phase: "fresh" });
      expect(first.status).toBe("partial");
      const attBefore = (
        await db.pool.query<{ state: string }>(
          "SELECT state FROM ingestion_attachments",
        )
      ).rows[0]!;
      expect(attBefore.state).toBe("pending");

      await configureSource(db.pool, source, true, { requests: 10 });
      requests.length = 0;
      const resumed = await runner.scan({
        sourceId: source.id,
        phase: "fresh",
      });
      expect(resumed.status).toBe("succeeded");
      expect(requests.some((u) => u.includes("download.jsp"))).toBe(true);
      const attAfter = (
        await db.pool.query<{ state: string }>(
          "SELECT state FROM ingestion_attachments",
        )
      ).rows[0]!;
      expect(attAfter.state).toBe("extracted");
    } finally {
      if (previousAttachments === undefined)
        delete process.env.INGESTION_ATTACHMENTS_ENABLED;
      else process.env.INGESTION_ATTACHMENTS_ENABLED = previousAttachments;
    }
  });

  it("历史partial fresh游标全已知时0请求清退且不误标当日首页为checked", async () => {
    const requests: string[] = [];
    const runner = scanner(
      { [source.listUrl]: listing([100]), [second.listUrl]: listing([100]) },
      requests,
    );
    expect(
      await runner.scan({ sourceId: source.id, phase: "fresh" }),
    ).toMatchObject({ status: "succeeded", counts: { new: 1 } });

    const oldRoundId = "33333333-3333-4333-8333-333333333333";
    const oldTaskId = "44444444-4444-4444-8444-444444444444";
    const { channelFingerprint } =
      await import("../src/ingestion/channel-store.js");
    const hash = channelFingerprint(source, original[0]!);
    await db.pool.query(
      "INSERT INTO ingestion_rounds(id,due_at,next_due_at,status,started_at) VALUES($1,'2026-10-27T04:00:00Z','2026-10-28T04:00:00Z','partial','2026-10-27T04:00:00Z')",
      [oldRoundId],
    );
    await db.pool.query(
      "INSERT INTO ingestion_scan_tasks(id,source_id,channel_id,round_id,phase,from_date,to_date,config_hash,cursor,status) VALUES($1,$2,'default',$3,'fresh','2026-08-01','2026-10-27',$4,$5,'partial')",
      [
        oldTaskId,
        source.id,
        oldRoundId,
        hash,
        JSON.stringify({
          pages: [],
          pending: [
            {
              url: url(100),
              title: "2026年测试竞赛100",
              publishedAt: "2026-10-08",
            },
          ],
          seen: [source.listUrl],
        }),
      ],
    );

    await db.pool.query(
      "UPDATE ingestion_channels SET backoff_until=NULL, last_successful_check=NULL WHERE source_id=$1",
      [source.id],
    );
    // 直接清空 pending-only 历史任务：0 网络请求（不发 robots.txt），且不误更新 last_successful_check
    requests.length = 0;
    const drained = await runner.scan({
      sourceId: source.id,
      phase: "fresh",
      taskId: oldTaskId,
    });
    expect(drained).toMatchObject({
      status: "succeeded",
      budgetUsage: { requests: 0, pages: 0 },
      counts: { unchanged: 1 },
    });
    expect(requests).toHaveLength(0);
    expect(
      (
        await db.pool.query<{ last_successful_check: Date | null }>(
          "SELECT last_successful_check FROM ingestion_channels WHERE source_id=$1 AND id='default'",
          [source.id],
        )
      ).rows[0]!.last_successful_check,
    ).toBeNull();

    // 重新建回 partial，放进 ChannelRoundRunner 验证：清退旧 partial fresh 后旧任务完成，且当日 fresh[default] 仍有独立新任务
    await db.pool.query(
      "UPDATE ingestion_scan_tasks SET status='partial', cursor=$2 WHERE id=$1",
      [
        oldTaskId,
        JSON.stringify({
          pages: [],
          pending: [
            {
              url: url(100),
              title: "2026年测试竞赛100",
              publishedAt: "2026-10-08",
            },
          ],
          seen: [source.listUrl],
        }),
      ],
    );
    await db.pool.query(
      "UPDATE ingestion_channels SET backoff_until=NULL, last_successful_check=NULL WHERE source_id=$1",
      [source.id],
    );
    const roundRes = await new ChannelRoundRunner(
      db.pool,
      runner,
      () => new Date(clock),
    ).run({ requests: 20, sliceRequests: 4 });
    expect(roundRes.status).toBe("succeeded");
    expect(
      (
        await db.pool.query<{ status: string }>(
          "SELECT status FROM ingestion_scan_tasks WHERE id=$1",
          [oldTaskId],
        )
      ).rows[0]!.status,
    ).toBe("succeeded");
    const todayRound = (
      await db.pool.query<{
        fresh_check_status: Record<string, { status: string; taskId?: string }>;
      }>("SELECT fresh_check_status FROM ingestion_rounds WHERE id=$1", [
        roundRes.roundId,
      ])
    ).rows[0]!;
    expect(
      todayRound.fresh_check_status["information-engineering/default"]?.taskId,
    ).not.toBe(oldTaskId);
  });

  it("revisit遵循7天冷却、排除non_competition(含override与NULL)、防90天外及名单饥饿，手动不受冷却拦截", async () => {
    const { persistArticle } = await import("../src/ingestion/store.js");
    const { extractArticle, parseCandidate } =
      await import("@hehuoda/sicau-connectors/notices");
    const seedNotice = async (
      id: number,
      title: string,
      publishedDate: string,
      fetchedAtIso: string,
      opts: {
        nonComp?: boolean;
        override?: "suspected" | "non_competition" | null;
        dropCandidate?: boolean;
        legacyTitle?: string;
      } = {},
    ) => {
      const html = informationArticle
        .replaceAll("2026年测试竞赛报名通知", title)
        .replace("2026/10/08", publishedDate.replaceAll("-", "/"));
      const finalHtml = opts.nonComp
        ? html.replace(
            /<div class="v_news_content">[\s\S]*?<\/div>/,
            '<div class="v_news_content"><p>各位同学及老师：本周五下午召开学院常规行政办公会议，请各教研室按时参会并做好会议记录工作。</p></div>',
          )
        : html;
      const article = extractArticle(finalHtml, url(id), source);
      article.publishedAt = publishedDate;
      const res = await persistArticle(
        db.pool,
        source,
        url(id),
        {
          status: 200,
          headers: {},
          body: new TextEncoder().encode(finalHtml),
          html: finalHtml,
          url: url(id),
        },
        article,
        parseCandidate(article, url(id), []),
        "default",
      );
      await db.pool.query(
        "UPDATE ingestion_notices SET fetched_at=$2 WHERE id=$1",
        [res.noticeId, fetchedAtIso],
      );
      if (opts.legacyTitle)
        await db.pool.query(
          "UPDATE ingestion_versions SET article=jsonb_set(article,'{title}',to_jsonb($2::text)) WHERE notice_id=$1",
          [res.noticeId, opts.legacyTitle],
        );
      if (opts.dropCandidate) {
        await db.pool.query(
          "DELETE FROM ingestion_extraction_revisions WHERE candidate_id IN (SELECT id FROM ingestion_candidates WHERE notice_id=$1)",
          [res.noticeId],
        );
        await db.pool.query(
          "DELETE FROM ingestion_candidates WHERE notice_id=$1",
          [res.noticeId],
        );
      } else if (opts.override !== undefined)
        await db.pool.query(
          "UPDATE ingestion_candidates SET classification_override=$2 WHERE notice_id=$1",
          [res.noticeId, opts.override],
        );
    };

    // 1. 超过150条 90天外老通知 + 名单通知，均不应挡住近期活跃通知
    const oldNoticeIds = Array.from(
      { length: 155 },
      (_, i) => `old-n-${i + 1}`,
    );
    const oldVersionIds = Array.from(
      { length: 155 },
      (_, i) => `old-v-${i + 1}`,
    );
    const oldUrls = Array.from({ length: 155 }, (_, i) => url(1001 + i));
    const oldArticles = Array.from({ length: 155 }, (_, i) =>
      JSON.stringify({
        title: `2025年测试竞赛${i + 1}`,
        publishedAt: "2025-01-01",
        text: "测试正文",
        paragraphs: ["测试正文"],
        attachments: [],
      }),
    );
    await db.pool.query(
      `INSERT INTO ingestion_notices(id,source_id,url,final_url,fetched_at,health)
       SELECT id,$1,u,u,'2026-09-01T00:00:00Z'::timestamptz,'available'
       FROM unnest($2::text[],$3::text[]) AS t(id,u)`,
      [source.id, oldNoticeIds, oldUrls],
    );
    await db.pool.query(
      `INSERT INTO ingestion_versions(id,notice_id,revision,body_hash,adapter_version,fetched_at,article,extracted,raw_response,response_headers)
       SELECT vid,nid,1,vid,$1,'2026-09-01T00:00:00Z'::timestamptz,art::jsonb,'{}'::jsonb,'\\x'::bytea,'{}'::jsonb
       FROM unnest($2::text[],$3::text[],$4::text[]) AS t(vid,nid,art)`,
      [source.version, oldVersionIds, oldNoticeIds, oldArticles],
    );
    await db.pool.query(
      `UPDATE ingestion_notices SET latest_version = 'old-v-' || substring(id from 7) WHERE id = ANY($1::text[])`,
      [oldNoticeIds],
    );
    await db.pool.query(
      `INSERT INTO ingestion_notice_channels(notice_id,source_id,channel_id)
       SELECT id,$1,'default' FROM unnest($2::text[]) AS t(id)`,
      [source.id, oldNoticeIds],
    );
    await seedNotice(
      2000,
      "2026年测试竞赛报名通知",
      "2026-10-08",
      "2026-09-02T00:00:00Z",
      { legacyTitle: "2026年测试竞赛报名人员名单" },
    );
    // 2. 8天前非赛事（未覆盖）-> 应被排除
    await seedNotice(
      2001,
      "学院办公会议纪要",
      "2026-10-08",
      "2026-10-18T00:00:00Z",
      {
        nonComp: true,
      },
    );
    // 3. 8天前非赛事但人工恢复为 suspected -> 应参与 revisit
    await seedNotice(
      2002,
      "学院办公通知误判恢复",
      "2026-10-08",
      "2026-10-18T00:00:00Z",
      {
        nonComp: true,
        override: "suspected",
      },
    );
    // 4. 8天前无 candidate 行（c.notice_id IS NULL）-> 应参与 revisit
    await seedNotice(
      2003,
      "2026年测试竞赛无候选",
      "2026-10-08",
      "2026-10-18T00:00:00Z",
      {
        dropCandidate: true,
      },
    );
    // 5. 3天前刚抓过的活跃赛事（在7天冷却期内）-> 定时 revisit 不得抓，手动 revisit 仍可抓
    await seedNotice(
      2004,
      "2026年测试竞赛冷却期内",
      "2026-10-10",
      "2026-10-25T00:00:00Z",
    );

    const requests: string[] = [];
    const runner = scanner({}, requests);
    // 定时 revisit 只应命中 2002 和 2003
    const scheduledRes = await runner.scan({
      sourceId: source.id,
      channelId: "default",
      phase: "revisit",
      trigger: "scheduled",
    });
    expect(scheduledRes.status).toBe("succeeded");
    expect(requests).toContain(url(2002));
    expect(requests).toContain(url(2003));
    expect(requests).not.toContain(url(2001));
    expect(requests).not.toContain(url(2004));
    expect(requests).not.toContain(url(1001));
    expect(requests).not.toContain(url(2000));

    // 紧接着再次定时 revisit：此时 2002、2003 fetched_at 已更新到 clock，全在冷却期内 -> 应锁内 skipped，0 请求，不写任务/运行
    const taskCountBefore = (
      await db.pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM ingestion_scan_tasks",
      )
    ).rows[0]!.n;
    const runCountBefore = (
      await db.pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM ingestion_runs",
      )
    ).rows[0]!.n;
    requests.length = 0;
    const emptySkip = await runner.scan({
      sourceId: source.id,
      channelId: "default",
      phase: "revisit",
      trigger: "scheduled",
    });
    expect(emptySkip).toMatchObject({
      status: "skipped",
      reason: "empty-phase",
    });
    expect(requests).toHaveLength(0);
    expect(
      (
        await db.pool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM ingestion_scan_tasks",
        )
      ).rows[0]!.n,
    ).toBe(taskCountBefore);
    expect(
      (
        await db.pool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM ingestion_runs",
        )
      ).rows[0]!.n,
    ).toBe(runCountBefore);

    // 手动 revisit 不受 7 天冷却拦截，仍可立即复查 2004
    requests.length = 0;
    const manualRes = await runner.scan({
      sourceId: source.id,
      channelId: "default",
      phase: "revisit",
      trigger: "manual",
    });
    expect(manualRes.status).toBe("succeeded");
    expect(requests).toContain(url(2004));
  });

  it("remaining=1不发空片且不推rotation_seq，requests=1零进展不推而报错栏目仍推进", async () => {
    const requests: string[] = [];
    const runner = scanner(
      { [source.listUrl]: listing([100]), [second.listUrl]: listing([101]) },
      requests,
    );
    // default 消耗 3 请求（robots + list + url(100)），剩 1 请求时不再为 students 发空片
    await new ChannelRoundRunner(db.pool, runner, () => new Date(clock)).run({
      requests: 4,
      sliceRequests: 3,
    });
    expect(requests).not.toContain(second.listUrl);
    const seqAfterRemain1 = (
      await db.pool.query<{ id: string; rotation_seq: string }>(
        "SELECT id, rotation_seq FROM ingestion_channels WHERE source_id=$1 ORDER BY id",
        [source.id],
      )
    ).rows;
    expect(seqAfterRemain1).toEqual([
      { id: "default", rotation_seq: "1" },
      { id: "students", rotation_seq: "0" },
    ]);

    // 次日 students（队首）优先
    clock += 86400_000;
    requests.length = 0;
    await new ChannelRoundRunner(db.pool, runner, () => new Date(clock)).run({
      requests: 3,
      sliceRequests: 3,
    });
    expect(requests).toContain(second.listUrl);
    expect(requests).not.toContain(source.listUrl);

    // requests=1 极值零进展（仅 robots.txt，pages=0）不推进队首 rotation_seq
    await db.pool.query(
      "UPDATE ingestion_channels SET rotation_seq=0 WHERE source_id=$1",
      [source.id],
    );
    clock += 86400_000;
    await new ChannelRoundRunner(db.pool, runner, () => new Date(clock)).run({
      requests: 1,
      sliceRequests: 1,
    });
    const seqAfterZero = (
      await db.pool.query<{ id: string; rotation_seq: string }>(
        "SELECT id, rotation_seq FROM ingestion_channels WHERE source_id=$1 ORDER BY id",
        [source.id],
      )
    ).rows;
    expect(seqAfterZero).toEqual([
      { id: "default", rotation_seq: "0" },
      { id: "students", rotation_seq: "0" },
    ]);

    // 报错栏目（failed>0）仍推进 rotation_seq，不卡死队首
    clock += 86400_000;
    const errRunner = scanner(
      {
        [source.listUrl]: "<html>结构失效</html>",
        [second.listUrl]: listing([101]),
      },
      [],
    );
    await new ChannelRoundRunner(db.pool, errRunner, () => new Date(clock)).run(
      {
        requests: 6,
        sliceRequests: 3,
      },
    );
    const seqAfterErr = (
      await db.pool.query<{ id: string; rotation_seq: string }>(
        "SELECT id, rotation_seq FROM ingestion_channels WHERE source_id=$1 ORDER BY id",
        [source.id],
      )
    ).rows;
    expect(
      Number(seqAfterErr.find((r) => r.id === "default")!.rotation_seq),
    ).toBeGreaterThan(0);
  });

  it("stale附件轮转复读退避与最小3请求护栏，共享日预算耗尽及时中止", async () => {
    const prevAttachments = process.env.INGESTION_ATTACHMENTS_ENABLED;
    process.env.INGESTION_ATTACHMENTS_ENABLED = "true";
    try {
      const { persistArticle } = await import("../src/ingestion/store.js");
      const { persistAttachment } =
        await import("../src/ingestion/attachment-store.js");
      const { extractArticle, parseCandidate } =
        await import("@hehuoda/sicau-connectors/notices");
      const { scheduledWindow } =
        await import("../src/ingestion/schedule-window.js");
      const seedStale = async (id: number, channelId: string) => {
        const article = extractArticle(informationArticle, url(id), source);
        const saved = await persistArticle(
          db.pool,
          source,
          url(id),
          {
            status: 200,
            headers: {},
            body: Buffer.from(informationArticle),
            html: informationArticle,
            url: url(id),
          },
          article,
          parseCandidate(article, url(id), []),
          channelId,
        );
        const latestVersion = (
          await db.pool.query<{ latest_version: string }>(
            "SELECT latest_version FROM ingestion_notices WHERE id=$1",
            [saved.noticeId],
          )
        ).rows[0]!.latest_version;
        await persistAttachment(db.pool, {
          noticeId: saved.noticeId,
          noticeVersion: latestVersion,
          url: `https://${source.host}/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=1`,
          mediaType: "application/pdf",
          extractorVersion: "test/1",
          status: "extracted",
          segments: [{ kind: "page", index: 1, text: "规则" }],
          body: Buffer.from("%PDF-1.7\nrule"),
          fetchedAt: new Date(clock),
        });
        await db.pool.query(
          "UPDATE ingestion_attachments SET state='stale' WHERE notice_id=$1",
          [saved.noticeId],
        );
      };
      await seedStale(100, "default");
      await seedStale(101, "students");
      // 102 为 students 首页已入库且无待处理附件的通知，确保 Phase 1 students 仅耗 2 请求
      const cleanHtml = informationArticle.replace(
        /<a href="\/system\/_content\/download\.jsp[^"]*">[^<]*<\/a>/,
        "",
      );
      const cleanArt = extractArticle(cleanHtml, url(102), source);
      await persistArticle(
        db.pool,
        source,
        url(102),
        {
          status: 200,
          headers: {},
          body: Buffer.from(cleanHtml),
          html: cleanHtml,
          url: url(102),
        },
        cleanArt,
        parseCandidate(cleanArt, url(102), []),
        "students",
      );

      const requests: string[] = [];
      const transportRunner = new IngestionRunner(
        db.pool,
        (s, l) =>
          new BoundedFetcher(
            s,
            l,
            async (u) => {
              requests.push(u.toString());
              if (u.pathname === "/robots.txt")
                return {
                  status: 404,
                  headers: {} as Record<string, string>,
                  body: new Uint8Array(),
                };
              if (u.pathname.endsWith("download.jsp"))
                return {
                  status: 200,
                  headers: { "content-type": "application/pdf" } as Record<
                    string,
                    string
                  >,
                  body: Buffer.from("%PDF-1.7\nrule"),
                };
              return {
                status: 200,
                headers: {} as Record<string, string>,
                body: Buffer.from(
                  u.toString() === source.listUrl
                    ? "<html>结构失效</html>"
                    : u.toString() === second.listUrl
                      ? listing([102])
                      : u.toString() === url(102)
                        ? cleanHtml
                        : informationArticle,
                ),
              };
            },
            () => clock,
            async (ms) => {
              clock += ms;
            },
          ),
        () => new Date(clock),
        async (_bytes, mediaType) => ({
          mediaType,
          extractorVersion: "test/1",
          status: "extracted",
          segments: [{ kind: "page", index: 1, text: "规则" }],
        }),
      );

      // 1. remaining=2 (<3) 时不发 stale 附件片（default 2 请求失败退避 + students 2 请求 = 4）
      await new ChannelRoundRunner(
        db.pool,
        transportRunner,
        () => new Date(clock),
      ).run({ requests: 6, sliceRequests: 4 });
      expect(requests.some((u) => u.includes("download.jsp"))).toBe(false);

      // 2. 新一日重置轮（default 仍在 backoff_until 期内或再次在 Phase 1 退避），剩余>=3：
      //    Phase 1 刚退避的 default 不得进入 stale 轮转，仅 students 附件被刷新
      await db.pool.query(
        "TRUNCATE ingestion_rounds, ingestion_scan_tasks, ingestion_runs CASCADE",
      );
      await db.pool.query(
        "UPDATE ingestion_channels SET backoff_until=NULL,failure_count=0 WHERE source_id=$1",
        [source.id],
      );
      await db.pool.query("TRUNCATE ingestion_network_windows");
      requests.length = 0;
      await new ChannelRoundRunner(
        db.pool,
        transportRunner,
        () => new Date(clock),
      ).run({ requests: 10, sliceRequests: 4 });
      expect(requests.filter((u) => u.includes("download.jsp"))).toHaveLength(
        1,
      );
      const attStates = (
        await db.pool.query<{ url: string; state: string }>(
          "SELECT n.url, a.state FROM ingestion_attachments a JOIN ingestion_notices n ON n.id=a.notice_id ORDER BY n.url",
        )
      ).rows;
      expect(attStates).toEqual([
        { url: url(100), state: "stale" },
        { url: url(101), state: "extracted" },
      ]);

      // 3. 共享日预算耗尽时立即中止，0 请求不空转
      await db.pool.query(
        "TRUNCATE ingestion_rounds, ingestion_scan_tasks, ingestion_runs CASCADE",
      );
      await db.pool.query(
        "UPDATE ingestion_channels SET backoff_until=NULL,failure_count=0 WHERE source_id=$1",
        [source.id],
      );
      const { dueAt } = scheduledWindow(new Date(clock));
      await db.pool.query(
        "INSERT INTO ingestion_network_windows(due_at,requests) VALUES($1,200) ON CONFLICT(due_at) DO UPDATE SET requests=200",
        [dueAt],
      );
      requests.length = 0;
      const exhausted = await new ChannelRoundRunner(
        db.pool,
        transportRunner,
        () => new Date(clock),
      ).run({ requests: 200, sliceRequests: 10 });
      expect(exhausted.status).toBe("partial");
      expect(requests).toHaveLength(0);
      expect(
        (
          await db.pool.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM ingestion_scan_tasks",
          )
        ).rows[0]!.n,
      ).toBe(0);
    } finally {
      if (prevAttachments === undefined)
        delete process.env.INGESTION_ATTACHMENTS_ENABLED;
      else process.env.INGESTION_ATTACHMENTS_ENABLED = prevAttachments;
    }
  });

  it("Phase 2 attempted去重且收尾补标不误标缺席栏目，26启用栏目在200请求内完成fresh并推进backfill", async () => {
    // 1. 缺席未执行的栏目不得在次轮被误标为 succeeded
    const runner = scanner(
      { [source.listUrl]: listing([100]), [second.listUrl]: listing([101]) },
      [],
    );
    const round1 = await new ChannelRoundRunner(
      db.pool,
      runner,
      () => new Date(clock),
    ).run({ requests: 3, sliceRequests: 3 });
    expect(round1.status).toBe("partial");
    clock += 86400_000;
    const round2 = await new ChannelRoundRunner(
      db.pool,
      runner,
      () => new Date(clock),
    ).run({ requests: 40, sliceRequests: 4 });
    expect(round2.status).toBe("succeeded");
    const r1Row = (
      await db.pool.query<{ status: string; finished_at: Date | null }>(
        "SELECT status, finished_at FROM ingestion_rounds WHERE id=$1",
        [round1.roundId],
      )
    ).rows[0]!;
    expect(r1Row).toEqual({ status: "partial", finished_at: null });

    // 2. Phase 2 pending 任务片 partial 后同轮不重复命中
    const { channelFingerprint } =
      await import("../src/ingestion/channel-store.js");
    const partialRevisitId = "55555555-5555-4555-8555-555555555555";
    await db.pool.query(
      "INSERT INTO ingestion_scan_tasks(id,source_id,channel_id,phase,from_date,to_date,config_hash,cursor,status) VALUES($1,$2,'default','revisit','2026-08-01','2026-10-29',$3,$4,'partial')",
      [
        partialRevisitId,
        source.id,
        channelFingerprint(source, original[0]!),
        JSON.stringify({
          pages: [],
          pending: [
            {
              url: url(100),
              title: "2026年测试竞赛100",
              publishedAt: "2026-10-08",
            },
            {
              url: url(102),
              title: "2026年测试竞赛102",
              publishedAt: "2026-10-08",
            },
          ],
          seen: [],
        }),
      ],
    );
    clock += 86400_000;
    await new ChannelRoundRunner(db.pool, runner, () => new Date(clock)).run({
      requests: 30,
      sliceRequests: 2,
    });
    expect(
      (
        await db.pool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM ingestion_runs WHERE task_id=$1",
          [partialRevisitId],
        )
      ).rows[0]!.n,
    ).toBe(1);

    // 3. 26 启用栏目（>24）在 200 请求内全量完成 fresh 并推进 Phase 2 backfill
    const extraChannels: Channel[] = Array.from({ length: 24 }, (_, i) => ({
      ...original[0]!,
      id: `ch-${String(i + 1).padStart(2, "0")}`,
      listUrl: `https://${source.host}/ch${i + 1}/notices.htm`,
      listPath: `^/ch${i + 1}/(?:notices\\.htm|notices/\\d+\\.htm)$`,
    }));
    source.channels = [...original, second, ...extraChannels];
    try {
      await db.pool.query(
        "TRUNCATE ingestion_sources, ingestion_rounds CASCADE",
      );
      await initializeSources(db.pool);
      await db.pool.query(
        "UPDATE ingestion_sources SET enabled=false WHERE id<>$1",
        [source.id],
      );
      await db.pool.query(
        "UPDATE ingestion_channels SET enabled=true,verification_status='verified',activated_on='2026-10-28' WHERE source_id=$1",
        [source.id],
      );
      // 预置 1 条已知通知，各栏目首页仅消耗 robots + list = 2 请求（26 * 2 = 52 请求），余下预算推进 Phase 2 backfill
      const { persistArticle } = await import("../src/ingestion/store.js");
      const { extractArticle, parseCandidate } =
        await import("@hehuoda/sicau-connectors/notices");
      const art = extractArticle(informationArticle, url(100), source);
      await persistArticle(
        db.pool,
        source,
        url(100),
        {
          status: 200,
          headers: {},
          body: Buffer.from(informationArticle),
          html: informationArticle,
          url: url(100),
        },
        art,
        parseCandidate(art, url(100), []),
        "default",
      );
      const pages: Record<string, string> = Object.fromEntries(
        source.channels.map((ch) => [ch.listUrl, listing([100])]),
      );
      const round26 = await new ChannelRoundRunner(
        db.pool,
        scanner(pages, []),
        () => new Date(clock),
      ).run({ requests: 200, sliceRequests: 10 });
      expect(round26.requests).toBeLessThanOrEqual(200);
      const r26Row = (
        await db.pool.query<{
          fresh_check_status: Record<string, { status: string }>;
        }>("SELECT fresh_check_status FROM ingestion_rounds WHERE id=$1", [
          round26.roundId,
        ])
      ).rows[0]!;
      expect(Object.keys(r26Row.fresh_check_status)).toHaveLength(26);
      expect(
        Object.values(r26Row.fresh_check_status).every(
          (v) => v.status === "checked",
        ),
      ).toBe(true);
      expect(
        (
          await db.pool.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM ingestion_scan_tasks WHERE phase='backfill'",
          )
        ).rows[0]!.n,
      ).toBeGreaterThan(0);
    } finally {
      source.channels = [...original, second];
    }
  }, 30000);
});
