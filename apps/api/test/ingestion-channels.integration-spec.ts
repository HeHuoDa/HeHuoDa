import { testDatabase } from "./competition-fixture.js";
import { IngestionRunner } from "../src/ingestion/runner.js";
import { ChannelRoundRunner } from "../src/ingestion/channel-scheduler.js";
import { initializeSources, configureSource } from "../src/ingestion/store.js";
import {
  BoundedFetcher,
  sources,
  type Channel,
  type HttpResponse,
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
    await db.pool.query(
      "TRUNCATE ingestion_sources, ingestion_rounds, ingestion_network_windows CASCADE",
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
    const pastDiscovered = "2026-10-01T00:00:00Z";
    await db.pool.query(
      "UPDATE ingestion_notice_channels SET first_discovered_at=$2, last_discovered_at=$2 WHERE notice_id=$1 AND channel_id='default'",
      [beforeNotice.id, pastDiscovered],
    );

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
    expect(afterLink.last_discovered_at.getTime()).toBeGreaterThan(
      Date.parse(pastDiscovered),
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

    // 重新建回真实 partial（leaf_run_id 指向真实 partial run，避免被 431 行自动修成 succeeded），放进 ChannelRoundRunner 验证：
    // 1) Phase 2 为 oldTaskId 生成 0 请求 0 页的 succeeded 新 run；
    // 2) 当日 fresh[default] 有独立新 taskId 且真实请求首页；
    // 3) 仅当旧任务存在 pages>0 运行时才可补标 oldRound，全 0 页旧任务不可误补 oldRound。
    const oldTask2Id = "44444444-4444-4444-8444-444444444445";
    const oldRoundZeroId = "33333333-3333-4333-8333-333333333334";
    const oldPartialRunId = "66666666-6666-4666-8666-666666666666";
    const oldTaskWithPagesId = "44444444-4444-4444-8444-444444444446";
    const oldRoundWithPagesId = "33333333-3333-4333-8333-333333333335";
    const oldWithPagesRunId = "66666666-6666-4666-8666-666666666667";
    const pendingCursor = JSON.stringify({
      pages: [],
      pending: [
        {
          url: url(100),
          title: "2026年测试竞赛100",
          publishedAt: "2026-10-08",
        },
      ],
      seen: [source.listUrl],
    });
    await db.pool.query(
      "INSERT INTO ingestion_rounds(id,due_at,next_due_at,status,started_at,fresh_check_status,budget_usage) VALUES($1,'2026-10-26T04:00:00Z','2026-10-27T04:00:00Z','partial','2026-10-26T04:00:00Z',$2,$3)",
      [
        oldRoundZeroId,
        JSON.stringify({
          "information-engineering/default": {
            status: "pending",
            taskId: oldTask2Id,
          },
          "information-engineering/students": { status: "checked" },
        }),
        JSON.stringify({ taskIds: [oldTask2Id] }),
      ],
    );
    await db.pool.query(
      "INSERT INTO ingestion_scan_tasks(id,source_id,channel_id,round_id,phase,from_date,to_date,config_hash,cursor,status) VALUES($1,$2,'default',$3,'fresh','2026-08-01','2026-10-26',$4,$5,'partial')",
      [oldTask2Id, source.id, oldRoundZeroId, hash, pendingCursor],
    );
    await db.pool.query(
      "INSERT INTO ingestion_runs(id,source_id,channel_id,phase,task_id,round_id,trigger,status,options,cursor,counts,budget_usage) VALUES($1,$2,'default','fresh',$3,$4,'scheduled','partial','{}'::jsonb,$5,'{}'::jsonb,'{\"requests\":0,\"pages\":0}'::jsonb)",
      [oldPartialRunId, source.id, oldTask2Id, oldRoundZeroId, pendingCursor],
    );
    await db.pool.query(
      "UPDATE ingestion_scan_tasks SET leaf_run_id=$2 WHERE id=$1",
      [oldTask2Id, oldPartialRunId],
    );

    // 另一旧轮含真实抓页（pages: 1）的 failed/partial fresh 任务，完成后应被补标为 succeeded
    await db.pool.query(
      "INSERT INTO ingestion_rounds(id,due_at,next_due_at,status,started_at,fresh_check_status,budget_usage) VALUES($1,'2026-10-25T04:00:00Z','2026-10-26T04:00:00Z','partial','2026-10-25T04:00:00Z',$2,$3)",
      [
        oldRoundWithPagesId,
        JSON.stringify({
          "information-engineering/students": {
            status: "failed",
            taskId: oldTaskWithPagesId,
          },
          "information-engineering/default": { status: "checked" },
        }),
        JSON.stringify({ taskIds: [oldTaskWithPagesId] }),
      ],
    );
    await db.pool.query(
      "INSERT INTO ingestion_scan_tasks(id,source_id,channel_id,round_id,phase,from_date,to_date,config_hash,cursor,status) VALUES($1,$2,'students',$3,'fresh','2026-08-01','2026-10-25',$4,$5,'partial')",
      [
        oldTaskWithPagesId,
        source.id,
        oldRoundWithPagesId,
        channelFingerprint(source, second),
        pendingCursor,
      ],
    );
    await db.pool.query(
      "INSERT INTO ingestion_runs(id,source_id,channel_id,phase,task_id,round_id,trigger,status,options,cursor,counts,budget_usage) VALUES($1,$2,'students','fresh',$3,$4,'scheduled','partial','{}'::jsonb,$5,'{}'::jsonb,'{\"requests\":2,\"pages\":1}'::jsonb)",
      [
        oldWithPagesRunId,
        source.id,
        oldTaskWithPagesId,
        oldRoundWithPagesId,
        pendingCursor,
      ],
    );
    await db.pool.query(
      "UPDATE ingestion_scan_tasks SET leaf_run_id=$2 WHERE id=$1",
      [oldTaskWithPagesId, oldWithPagesRunId],
    );

    await db.pool.query(
      "UPDATE ingestion_channels SET backoff_until=NULL, last_successful_check=NULL WHERE source_id=$1",
      [source.id],
    );
    requests.length = 0;
    const roundRes = await new ChannelRoundRunner(
      db.pool,
      runner,
      () => new Date(clock),
    ).run({ requests: 20, sliceRequests: 4 });
    expect(roundRes.status).toBe("succeeded");
    expect(requests).toContain(source.listUrl);
    const oldTask2Run = (
      await db.pool.query<{
        status: string;
        budget_usage: { requests: number; pages: number };
      }>(
        "SELECT status, budget_usage FROM ingestion_runs WHERE task_id=$1 AND id<>$2",
        [oldTask2Id, oldPartialRunId],
      )
    ).rows[0];
    expect(oldTask2Run).toMatchObject({
      status: "succeeded",
      budget_usage: { requests: 0, pages: 0 },
    });
    const todayRound = (
      await db.pool.query<{
        fresh_check_status: Record<string, { status: string; taskId?: string }>;
      }>("SELECT fresh_check_status FROM ingestion_rounds WHERE id=$1", [
        roundRes.roundId,
      ])
    ).rows[0]!;
    const todayDefaultTaskId =
      todayRound.fresh_check_status["information-engineering/default"]?.taskId;
    expect(typeof todayDefaultTaskId).toBe("string");
    expect(todayDefaultTaskId).not.toBe(oldTask2Id);
    expect(todayDefaultTaskId).not.toBe(oldTaskId);
    expect(
      (
        await db.pool.query<{
          status: string;
          phase: string;
          round_id: string;
          pages: number;
        }>(
          "SELECT status, phase, round_id, COALESCE((budget_usage->>'pages')::int,0) AS pages FROM ingestion_runs WHERE task_id=$1",
          [todayDefaultTaskId],
        )
      ).rows,
    ).toEqual([
      {
        status: "succeeded",
        phase: "fresh",
        round_id: roundRes.roundId,
        pages: 1,
      },
    ]);
    expect(
      (
        await db.pool.query<{ status: string; finished_at: Date | null }>(
          "SELECT status, finished_at FROM ingestion_rounds WHERE id=$1",
          [oldRoundZeroId],
        )
      ).rows[0],
    ).toEqual({ status: "partial", finished_at: null });
    expect(
      (
        await db.pool.query<{
          status: string;
          finished_at: Date | null;
          fresh_check_status: Record<string, { status: string }>;
        }>(
          "SELECT status, finished_at, fresh_check_status FROM ingestion_rounds WHERE id=$1",
          [oldRoundWithPagesId],
        )
      ).rows[0],
    ).toMatchObject({
      status: "succeeded",
      finished_at: expect.any(Date),
      fresh_check_status: {
        "information-engineering/students": { status: "checked" },
      },
    });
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

    // 紧接着显式固定 fetched_at 为当前可控时钟（都在7天冷却期内），再次定时 revisit -> 应锁内 skipped，0 请求，不写任务/运行
    await db.pool.query(
      "UPDATE ingestion_notices SET fetched_at=$1 WHERE url=ANY($2::text[])",
      [new Date(clock), [url(2002), url(2003)]],
    );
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

    // 恰好7天边界（fetched_at == now - 7 days）：严格小于才到期，故仍跳过；再早 1ms 则到期命中
    await db.pool.query(
      "UPDATE ingestion_notices SET fetched_at=$2 WHERE url=$1",
      [url(2002), new Date(clock - 7 * 86400_000)],
    );
    requests.length = 0;
    expect(
      await runner.scan({
        sourceId: source.id,
        channelId: "default",
        phase: "revisit",
        trigger: "scheduled",
      }),
    ).toMatchObject({ status: "skipped", reason: "empty-phase" });
    expect(requests).toHaveLength(0);

    await db.pool.query(
      "UPDATE ingestion_notices SET fetched_at=$2 WHERE url=$1",
      [url(2002), new Date(clock - 7 * 86400_000 - 1)],
    );
    requests.length = 0;
    expect(
      (
        await runner.scan({
          sourceId: source.id,
          channelId: "default",
          phase: "revisit",
          trigger: "scheduled",
        })
      ).status,
    ).toBe("succeeded");
    expect(requests).toContain(url(2002));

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
    expect(requests).toEqual([
      `https://${source.host}/robots.txt`,
      source.listUrl,
      url(100),
    ]);
    expect(
      (
        await db.pool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM ingestion_runs WHERE channel_id='students'",
        )
      ).rows[0]!.n,
    ).toBe(0);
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

      // 1. remaining=2 (<3) 时不发 stale 附件片（default 2 + students 2 后剩 2，仅合法推进 Phase 2 backfill）
      await new ChannelRoundRunner(
        db.pool,
        transportRunner,
        () => new Date(clock),
      ).run({ requests: 6, sliceRequests: 4 });
      expect(requests).toEqual([
        `https://${source.host}/robots.txt`,
        source.listUrl,
        `https://${source.host}/robots.txt`,
        second.listUrl,
        `https://${source.host}/robots.txt`,
        second.listUrl,
      ]);
      expect(
        (
          await db.pool.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM ingestion_runs WHERE options->>'url'=$1",
            [url(101)],
          )
        ).rows[0]!.n,
      ).toBe(0);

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

  it("S1: revisit 同微秒(.123456+00)150条名单不死循环且仅抓取1次活跃记录", async () => {
    const microTs = "2026-10-01 00:00:00.123456+00";
    const listIds = Array.from(
      { length: 150 },
      (_, i) => `m-list-${String(i + 1).padStart(3, "0")}`,
    );
    const listVerIds = Array.from(
      { length: 150 },
      (_, i) => `m-ver-${String(i + 1).padStart(3, "0")}`,
    );
    const listUrls = Array.from({ length: 150 }, (_, i) => url(3001 + i));
    const listArticles = Array.from({ length: 150 }, (_, i) =>
      JSON.stringify({
        title: `2026年竞赛报名人员名单${i + 1}`,
        publishedAt: "2026-10-08",
        text: "名单",
        paragraphs: ["名单"],
        attachments: [],
      }),
    );
    await db.pool.query(
      `INSERT INTO ingestion_notices(id,source_id,url,final_url,fetched_at,health)
       SELECT id,$1,u,u,$4::timestamptz,'available'
       FROM unnest($2::text[],$3::text[]) AS t(id,u)`,
      [source.id, listIds, listUrls, microTs],
    );
    await db.pool.query(
      `INSERT INTO ingestion_versions(id,notice_id,revision,body_hash,adapter_version,fetched_at,article,extracted,raw_response,response_headers)
       SELECT vid,nid,1,vid,$1,$5::timestamptz,art::jsonb,'{}'::jsonb,'\\x'::bytea,'{}'::jsonb
       FROM unnest($2::text[],$3::text[],$4::text[]) AS t(vid,nid,art)`,
      [source.version, listVerIds, listIds, listArticles, microTs],
    );
    await db.pool.query(
      `UPDATE ingestion_notices SET latest_version = 'm-ver-' || substring(id from 8) WHERE id = ANY($1::text[])`,
      [listIds],
    );
    await db.pool.query(
      `INSERT INTO ingestion_notice_channels(notice_id,source_id,channel_id)
       SELECT id,$1,'default' FROM unnest($2::text[]) AS t(id)`,
      [source.id, listIds],
    );

    const activeId = "z-active-001";
    const activeUrl = url(3999);
    await db.pool.query(
      "INSERT INTO ingestion_notices(id,source_id,url,final_url,fetched_at,health) VALUES($1,$2,$3,$3,$4::timestamptz,'available')",
      [activeId, source.id, activeUrl, microTs],
    );
    await db.pool.query(
      "INSERT INTO ingestion_versions(id,notice_id,revision,body_hash,adapter_version,fetched_at,article,extracted,raw_response,response_headers) VALUES('z-active-v1',$1,1,'z-active-v1',$2,$3::timestamptz,$4::jsonb,'{}'::jsonb,'\\x'::bytea,'{}'::jsonb)",
      [
        activeId,
        source.version,
        microTs,
        JSON.stringify({
          title: "2026年同微秒活跃竞赛",
          publishedAt: "2026-10-08",
          text: "活跃竞赛正文",
          paragraphs: ["活跃竞赛正文"],
          attachments: [],
        }),
      ],
    );
    await db.pool.query(
      "UPDATE ingestion_notices SET latest_version='z-active-v1' WHERE id=$1",
      [activeId],
    );
    await db.pool.query(
      "INSERT INTO ingestion_notice_channels(notice_id,source_id,channel_id) VALUES($1,$2,'default')",
      [activeId, source.id],
    );

    const requests: string[] = [];
    const res = await scanner({}, requests).scan({
      sourceId: source.id,
      channelId: "default",
      phase: "revisit",
      trigger: "scheduled",
    });
    expect(res.status).toBe("succeeded");
    expect(requests.filter((u) => u === activeUrl)).toHaveLength(1);
    expect(requests).toHaveLength(2); // robots + activeUrl
  });

  it("S2+A2: V1 blocked升级为V2合格且预算中断时fresh恢复，同字节复检与当前版本隐私拒绝均正常跳过", async () => {
    const prevAttachments = process.env.INGESTION_ATTACHMENTS_ENABLED;
    process.env.INGESTION_ATTACHMENTS_ENABLED = "true";
    try {
      const attUrl = `https://${source.host}/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=1`;
      let articleHtml = informationArticle
        .replaceAll("2026年测试竞赛报名通知", "2026年测试竞赛报名人员名单")
        .replace("附件：规则.docx", "报名人员名单.pdf");
      let pdfParserMode: "extracted" | "blocked" = "extracted";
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
                headers: {} as Record<string, string>,
                body: Buffer.from(
                  u.toString() === source.listUrl
                    ? listing([100])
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
        async (_bytes, mediaType) =>
          pdfParserMode === "blocked"
            ? {
                mediaType,
                extractorVersion: "test/1",
                status: "blocked",
                segments: [],
                errorCode: "applicant-list",
              }
            : {
                mediaType,
                extractorVersion: "test/1",
                status: "extracted",
                segments: [{ kind: "page", index: 1, text: "规则内容" }],
              },
      );

      // 1. V1: 通过手动 url 入库且附件因标题含名单被标记 blocked（模拟旧版 blocked 身份行）
      const { persistArticle } = await import("../src/ingestion/store.js");
      const { persistAttachment } =
        await import("../src/ingestion/attachment-store.js");
      const { extractArticle, parseCandidate } =
        await import("@hehuoda/sicau-connectors/notices");
      const v1CleanHtml = informationArticle.replace(
        "附件：规则.docx",
        "活动安排补充说明.pdf",
      );
      const v1Art = extractArticle(v1CleanHtml, url(100), source);
      const v1Saved = await persistArticle(
        db.pool,
        source,
        url(100),
        {
          status: 200,
          headers: {},
          body: Buffer.from(v1CleanHtml),
          html: v1CleanHtml,
          url: url(100),
        },
        v1Art,
        parseCandidate(v1Art, url(100), []),
        "default",
      );
      const v1Ver = (
        await db.pool.query<{ latest_version: string }>(
          "SELECT latest_version FROM ingestion_notices WHERE id=$1",
          [v1Saved.noticeId],
        )
      ).rows[0]!.latest_version;
      await persistAttachment(db.pool, {
        noticeId: v1Saved.noticeId,
        noticeVersion: v1Ver,
        url: attUrl,
        mediaType: "application/octet-stream",
        extractorVersion: "test/1",
        status: "blocked",
        segments: [],
        body: new Uint8Array(),
        persistContent: false,
        errorCode: "applicant-list",
      });

      // 2. V2 变为合格竞赛规则附件，经单篇/复查落库 V2 正文并在下载前因预算中断（attachment 仍保留旧 V1 blocked 行）
      articleHtml = informationArticle;
      await configureSource(db.pool, source, true, { requests: 2 });
      const v2First = await runner.scan({ sourceId: source.id, url: url(100) });
      expect(v2First.status).toBe("partial");
      expect(
        (
          await db.pool.query<{ state: string }>(
            "SELECT state FROM ingestion_attachments WHERE notice_id=$1",
            [v1Saved.noticeId],
          )
        ).rows[0]!.state,
      ).toBe("blocked");

      // 3. 次次 fresh 不得被旧 V1 blocked 行吞掉，必须恢复下载并落库为 extracted
      await configureSource(db.pool, source, true, { requests: 10 });
      requests.length = 0;
      const v2Resumed = await runner.scan({
        sourceId: source.id,
        phase: "fresh",
      });
      expect(v2Resumed.status).toBe("succeeded");
      expect(requests.some((u) => u.includes("download.jsp"))).toBe(true);
      expect(
        (
          await db.pool.query<{ state: string }>(
            "SELECT state FROM ingestion_attachments WHERE notice_id=$1",
            [v1Saved.noticeId],
          )
        ).rows[0]!.state,
      ).toBe("extracted");

      const v2Notice = (
        await db.pool.query<{ latest_version: string }>(
          "SELECT latest_version FROM ingestion_notices WHERE id=$1",
          [v1Saved.noticeId],
        )
      ).rows[0]!;
      const v2Att = (
        await db.pool.query<{
          latest_version: string;
          state: string;
        }>(
          "SELECT latest_version, state FROM ingestion_attachments WHERE notice_id=$1",
          [v1Saved.noticeId],
        )
      ).rows[0]!;
      expect(v2Notice.latest_version).not.toBe(v1Ver);
      expect(v2Att.state).toBe("extracted");

      // 4. V2 -> V3（正文版本升级，同 URL 同字节附件）：正文版本已变、附件版本复用并恢复 extracted，后续 fresh 不重抓详情
      articleHtml = informationArticle.replace("10月20日", "10月22日");
      await runner.scan({ sourceId: source.id, url: url(100) });
      const v3Notice = (
        await db.pool.query<{ latest_version: string }>(
          "SELECT latest_version FROM ingestion_notices WHERE id=$1",
          [v1Saved.noticeId],
        )
      ).rows[0]!;
      const v3Att = (
        await db.pool.query<{
          latest_version: string;
          state: string;
          notice_version: string;
        }>(
          "SELECT a.latest_version, a.state, v.notice_version FROM ingestion_attachments a JOIN ingestion_attachment_versions v ON v.id=a.latest_version WHERE a.notice_id=$1",
          [v1Saved.noticeId],
        )
      ).rows[0]!;
      expect(v3Notice.latest_version).not.toBe(v2Notice.latest_version);
      expect(v3Att).toEqual({
        latest_version: v2Att.latest_version,
        state: "extracted",
        notice_version: v2Notice.latest_version,
      });
      requests.length = 0;
      const skipAfterRecheck = await runner.scan({
        sourceId: source.id,
        phase: "fresh",
      });
      expect(skipAfterRecheck).toMatchObject({
        status: "succeeded",
        counts: { unchanged: 1 },
      });
      expect(requests).toEqual([
        `https://${source.host}/robots.txt`,
        source.listUrl,
      ]);

      // 5. V4 与 V5 连续两次正文版本都由解析器拒绝且摘要为空：第二次拒绝必须绑定 V5 新正文版本，且每次拒绝后 fresh 均可跳过
      pdfParserMode = "blocked";
      articleHtml = informationArticle.replace("10月20日", "10月21日");
      await runner.scan({ sourceId: source.id, url: url(100) });
      const v4Notice = (
        await db.pool.query<{ latest_version: string }>(
          "SELECT latest_version FROM ingestion_notices WHERE id=$1",
          [v1Saved.noticeId],
        )
      ).rows[0]!;
      const v4Att = (
        await db.pool.query<{
          latest_version: string;
          state: string;
          notice_version: string;
          sha256: string | null;
        }>(
          "SELECT a.latest_version, a.state, v.notice_version, v.sha256 FROM ingestion_attachments a JOIN ingestion_attachment_versions v ON v.id=a.latest_version WHERE a.notice_id=$1",
          [v1Saved.noticeId],
        )
      ).rows[0]!;
      expect(v4Att).toEqual({
        latest_version: expect.any(String),
        state: "blocked",
        notice_version: v4Notice.latest_version,
        sha256: null,
      });
      requests.length = 0;
      const skipV4Blocked = await runner.scan({
        sourceId: source.id,
        phase: "fresh",
      });
      expect(skipV4Blocked).toMatchObject({
        status: "succeeded",
        counts: { unchanged: 1 },
      });
      expect(requests).toEqual([
        `https://${source.host}/robots.txt`,
        source.listUrl,
      ]);

      articleHtml = informationArticle.replace("10月20日", "10月23日");
      await runner.scan({ sourceId: source.id, url: url(100) });
      const v5Notice = (
        await db.pool.query<{ latest_version: string }>(
          "SELECT latest_version FROM ingestion_notices WHERE id=$1",
          [v1Saved.noticeId],
        )
      ).rows[0]!;
      const v5Att = (
        await db.pool.query<{
          latest_version: string;
          state: string;
          notice_version: string;
          sha256: string | null;
        }>(
          "SELECT a.latest_version, a.state, v.notice_version, v.sha256 FROM ingestion_attachments a JOIN ingestion_attachment_versions v ON v.id=a.latest_version WHERE a.notice_id=$1",
          [v1Saved.noticeId],
        )
      ).rows[0]!;
      expect(v5Notice.latest_version).not.toBe(v4Notice.latest_version);
      expect(v5Att.latest_version).not.toBe(v4Att.latest_version);
      expect(v5Att).toEqual({
        latest_version: expect.any(String),
        state: "blocked",
        notice_version: v5Notice.latest_version,
        sha256: null,
      });
      requests.length = 0;
      const skipCurrentBlocked = await runner.scan({
        sourceId: source.id,
        phase: "fresh",
      });
      expect(skipCurrentBlocked).toMatchObject({
        status: "succeeded",
        counts: { unchanged: 1 },
      });
      expect(requests).toEqual([
        `https://${source.host}/robots.txt`,
        source.listUrl,
      ]);
    } finally {
      if (prevAttachments === undefined)
        delete process.env.INGESTION_ATTACHMENTS_ENABLED;
      else process.env.INGESTION_ATTACHMENTS_ENABLED = prevAttachments;
    }
  });

  it("S3: 显式url走独立单通知扫描，不被partial fresh或空retry覆盖且拒绝与resume/taskId同传", async () => {
    const { channelFingerprint } =
      await import("../src/ingestion/channel-store.js");
    const partialFreshId = "77777777-7777-4777-8777-777777777771";
    const partialRunId = "77777777-7777-4777-8777-777777777772";
    const initialCursor = {
      pages: [],
      pending: [
        {
          url: url(100),
          title: "2026年测试竞赛100",
          publishedAt: "2026-10-08",
        },
      ],
      seen: [source.listUrl],
    };
    await db.pool.query(
      "INSERT INTO ingestion_scan_tasks(id,source_id,channel_id,phase,from_date,to_date,config_hash,cursor,status) VALUES($1,$2,'default','fresh','2026-10-01','2026-10-28',$3,$4,'partial')",
      [
        partialFreshId,
        source.id,
        channelFingerprint(source, original[0]!),
        JSON.stringify(initialCursor),
      ],
    );
    await db.pool.query(
      "INSERT INTO ingestion_runs(id,source_id,channel_id,phase,task_id,trigger,status,options,cursor,counts) VALUES($1,$2,'default','fresh',$3,'manual','partial','{}'::jsonb,$4,'{}'::jsonb)",
      [partialRunId, source.id, partialFreshId, JSON.stringify(initialCursor)],
    );
    await db.pool.query(
      "UPDATE ingestion_scan_tasks SET leaf_run_id=$2 WHERE id=$1",
      [partialFreshId, partialRunId],
    );

    const requests: string[] = [];
    const runner = scanner({}, requests);
    // 传 phase: "fresh" + url(200)：仅抓 url(200)，旧 partial fresh 游标与 leaf_run_id 原封不动
    const freshWithUrl = await runner.scan({
      sourceId: source.id,
      phase: "fresh",
      url: url(200),
    });
    expect(freshWithUrl).toMatchObject({
      status: "succeeded",
      counts: { new: 1 },
    });
    expect(requests).toEqual([`https://${source.host}/robots.txt`, url(200)]);
    const preserved = (
      await db.pool.query<{
        status: string;
        leaf_run_id: string;
        cursor: unknown;
      }>(
        "SELECT status, leaf_run_id, cursor FROM ingestion_scan_tasks WHERE id=$1",
        [partialFreshId],
      )
    ).rows[0]!;
    expect(preserved).toEqual({
      status: "partial",
      leaf_run_id: partialRunId,
      cursor: initialCursor,
    });

    // 传 phase: "retry" + url(201)（即使 retry 无任何失效记录）：不得被跳过，真实抓取 url(201)
    requests.length = 0;
    const retryWithUrl = await runner.scan({
      sourceId: source.id,
      phase: "retry",
      url: url(201),
    });
    expect(retryWithUrl).toMatchObject({
      status: "succeeded",
      counts: { new: 1 },
    });
    expect(requests).toEqual([`https://${source.host}/robots.txt`, url(201)]);

    // 冲突校验：url 与 resume / taskId / rebuildTaskId 不得同时指定
    await expect(
      runner.scan({ sourceId: source.id, url: url(200), resume: partialRunId }),
    ).rejects.toThrow("单通知重跑");
    await expect(
      runner.scan({
        sourceId: source.id,
        phase: "fresh",
        url: url(200),
        taskId: partialFreshId,
      }),
    ).rejects.toThrow("单通知重跑");
  });

  it("S4: 详情前robots失败(超时/拒绝/预算)仅核验一次并保持未访问通知health", async () => {
    const { persistArticle } = await import("../src/ingestion/store.js");
    const { extractArticle, parseCandidate } =
      await import("@hehuoda/sicau-connectors/notices");
    for (const id of [100, 101]) {
      const art = extractArticle(informationArticle, url(id), source);
      await persistArticle(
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
        art,
        parseCandidate(art, url(id), []),
        "default",
      );
    }

    for (const mode of [
      "timeout",
      "forbidden",
      "budget",
      "robots-budget",
    ] as const) {
      await db.pool.query(
        "UPDATE ingestion_channels SET backoff_until=NULL, failure_count=0 WHERE source_id=$1",
        [source.id],
      );
      await db.pool.query(
        "UPDATE ingestion_notices SET health='available' WHERE source_id=$1",
        [source.id],
      );
      await configureSource(
        db.pool,
        source,
        true,
        mode === "budget" || mode === "robots-budget"
          ? { requests: 1 }
          : { requests: 80 },
      );
      const requests: string[] = [];
      const runner = new IngestionRunner(
        db.pool,
        (s, l) =>
          new BoundedFetcher(
            s,
            l,
            async (u) => {
              requests.push(u.toString());
              if (u.pathname === "/robots.txt") {
                if (mode === "timeout") throw new Error("robots-timeout");
                if (mode === "forbidden")
                  return {
                    status: 403,
                    headers: {} as Record<string, string>,
                    body: new Uint8Array(),
                  };
                if (mode === "robots-budget")
                  return {
                    status: 302,
                    headers: {
                      location: source.listUrl,
                    } as Record<string, string>,
                    body: new Uint8Array(),
                  };
                return {
                  status: 404,
                  headers: {} as Record<string, string>,
                  body: new Uint8Array(),
                };
              }
              return {
                status: 200,
                headers: {} as Record<string, string>,
                body: Buffer.from(informationArticle),
              };
            },
            () => clock,
            async (ms) => {
              clock += ms;
            },
          ),
        () => new Date(clock),
      );
      // 传入带 2 条 pending 且无 list 页的手动 revisit，触发在通知循环内首次 checkRobots()
      // (mode === "budget" 在第 1 次 robots 后即由 fetcher.get(url(100)) 触发；mode === "robots-budget" 在 checkRobots() 重定向消耗第 1 次额度后于其内部触发预算耗尽)
      const res = await runner.scan({
        sourceId: source.id,
        channelId: "default",
        phase: "revisit",
        trigger: "manual",
      });
      if (mode === "budget" || mode === "robots-budget") {
        expect(res.status).toBe("partial");
        expect(requests).toEqual([`https://${source.host}/robots.txt`]);
        expect(
          res.cursor.pending.map((item: { url: string }) => item.url),
        ).toEqual([url(100), url(101)]);
        expect(res.errors).toEqual([
          expect.objectContaining({
            kind: "budget",
            url:
              mode === "robots-budget"
                ? `https://${source.host}/robots.txt`
                : url(100),
          }),
        ]);
      } else {
        expect(res.status).toBe(
          mode === "forbidden" ? "interrupted" : "failed",
        );
        const robotsCalls = requests.filter((u) => u.endsWith("/robots.txt"));
        expect(robotsCalls).toHaveLength(mode === "timeout" ? 3 : 1); // timeout 经 BoundedFetcher 单次 checkRobots 内部重试2次后抛出；仅进入 1 次 checkRobots
        expect(requests.filter((u) => u.includes("/info/"))).toHaveLength(0);
      }
      const healths = (
        await db.pool.query<{ health: string }>(
          "SELECT DISTINCT health FROM ingestion_notices WHERE source_id=$1",
          [source.id],
        )
      ).rows.map((r) => r.health);
      expect(healths).toEqual(["available"]);
    }
  });

  it("S5: 单栏目低durationMs耗尽局部超时不永久阻断同轮或次日正常栏目与Phase 2推进", async () => {
    const { persistArticle } = await import("../src/ingestion/store.js");
    const { extractArticle, parseCandidate } =
      await import("@hehuoda/sicau-connectors/notices");
    // 为正常栏目 students 预置 10 天前通知（次日到期 revisit），第 1 日给 B 配置 2 页列表用于验证 Phase 2 backfill 推进
    const bOldArt = extractArticle(informationArticle, url(201), source);
    const savedB = await persistArticle(
      db.pool,
      source,
      url(201),
      {
        status: 200,
        headers: {},
        body: Buffer.from(informationArticle),
        html: informationArticle,
        url: url(201),
      },
      bOldArt,
      parseCandidate(bOldArt, url(201), []),
      "students",
    );
    await db.pool.query(
      "UPDATE ingestion_notices SET fetched_at='2026-10-10T00:00:00Z' WHERE id=$1",
      [savedB.noticeId],
    );

    await db.pool.query(
      "UPDATE ingestion_channels SET settings=$2 WHERE source_id=$1 AND id='default'",
      [source.id, { durationMs: 1000, intervalMs: 2000 }],
    );
    const secondPage2 = `https://${source.host}/students/notices/2.htm`;
    const requests: string[] = [];
    const runner = scanner(
      {
        [source.listUrl]: listing([100]),
        [second.listUrl]: listing([101], secondPage2),
        [secondPage2]: listing([102]),
      },
      requests,
    );
    const round1 = await new ChannelRoundRunner(
      db.pool,
      runner,
      () => new Date(clock),
    ).run({
      requests: 20,
      sliceRequests: 4,
    });
    expect(round1.status).toBe("partial");
    expect(requests.filter((u) => u === second.listUrl)).toHaveLength(2);
    expect(requests).toContain(url(201));
    expect(requests).not.toContain(source.listUrl);
    const round1Row = (
      await db.pool.query<{
        fresh_check_status: Record<string, { status: string }>;
      }>("SELECT fresh_check_status FROM ingestion_rounds WHERE id=$1", [
        round1.roundId,
      ])
    ).rows[0]!;
    expect(
      round1Row.fresh_check_status["information-engineering/default"]?.status,
    ).toBe("pending");
    expect(
      round1Row.fresh_check_status["information-engineering/students"]?.status,
    ).toBe("checked");
    expect(
      (
        await db.pool.query<{ phase: string }>(
          "SELECT DISTINCT phase FROM ingestion_runs WHERE round_id=$1 AND channel_id='students' AND phase IN ('backfill','revisit') ORDER BY phase",
          [round1.roundId],
        )
      ).rows.map((r) => r.phase),
    ).toEqual(["backfill", "revisit"]);

    // A 纯预算零进展不推进 rotation_seq 也不记失败，保留原任务位置；次日 B 仍正常拿首页并继续 Phase 2（续跑 backfill 第 2 页）
    const chRows = (
      await db.pool.query<{
        id: string;
        failure_count: number;
        rotation_seq: string;
      }>(
        "SELECT id, failure_count, rotation_seq FROM ingestion_channels WHERE source_id=$1 ORDER BY id",
        [source.id],
      )
    ).rows;
    expect(chRows).toEqual([
      { id: "default", failure_count: 0, rotation_seq: "0" },
      { id: "students", failure_count: 0, rotation_seq: expect.any(String) },
    ]);
    expect(Number(chRows[1]!.rotation_seq)).toBeGreaterThan(0);

    clock += 86400_000;
    requests.length = 0;
    const round2 = await new ChannelRoundRunner(
      db.pool,
      runner,
      () => new Date(clock),
    ).run({
      requests: 20,
      sliceRequests: 4,
    });
    expect(round2.status).toBe("partial");
    expect(requests).toContain(second.listUrl);
    expect(requests).toContain(secondPage2);
    expect(requests).not.toContain(source.listUrl);
    const round2Row = (
      await db.pool.query<{
        fresh_check_status: Record<string, { status: string }>;
      }>("SELECT fresh_check_status FROM ingestion_rounds WHERE id=$1", [
        round2.roundId,
      ])
    ).rows[0]!;
    expect(
      round2Row.fresh_check_status["information-engineering/default"]?.status,
    ).toBe("pending");
  });

  it("S6: Phase 2对同栏目不同轮次的两个partial fresh任务双键判重，同轮不重复分配", async () => {
    const { channelFingerprint } =
      await import("../src/ingestion/channel-store.js");
    const hash = channelFingerprint(source, original[0]!);
    const t1 = "88888888-8888-4888-8888-888888888881";
    const t2 = "88888888-8888-4888-8888-888888888882";
    const r1 = "88888888-8888-4888-8888-888888888891";
    const r2 = "88888888-8888-4888-8888-888888888892";
    for (const [rid, dueAt] of [
      [r1, "2026-10-25T04:00:00Z"],
      [r2, "2026-10-26T04:00:00Z"],
    ] as const) {
      await db.pool.query(
        "INSERT INTO ingestion_rounds(id,due_at,next_due_at,status,started_at) VALUES($1,$2,$2,'partial',$2)",
        [rid, dueAt],
      );
    }
    const cursorA = JSON.stringify({
      pages: [],
      pending: [
        {
          url: url(501),
          title: "2026年测试竞赛501",
          publishedAt: "2026-10-08",
        },
        {
          url: url(502),
          title: "2026年测试竞赛502",
          publishedAt: "2026-10-08",
        },
      ],
      seen: [source.listUrl],
    });
    const cursorB = JSON.stringify({
      pages: [],
      pending: [
        {
          url: url(503),
          title: "2026年测试竞赛503",
          publishedAt: "2026-10-08",
        },
        {
          url: url(504),
          title: "2026年测试竞赛504",
          publishedAt: "2026-10-08",
        },
      ],
      seen: [source.listUrl],
    });
    await db.pool.query(
      "INSERT INTO ingestion_scan_tasks(id,source_id,channel_id,round_id,phase,from_date,to_date,config_hash,cursor,status) VALUES($1,$2,'default',$3,'fresh','2026-08-01','2026-10-25',$4,$5,'partial')",
      [t1, source.id, r1, hash, cursorA],
    );
    await db.pool.query(
      "INSERT INTO ingestion_scan_tasks(id,source_id,channel_id,round_id,phase,from_date,to_date,config_hash,cursor,status) VALUES($1,$2,'default',$3,'fresh','2026-08-01','2026-10-26',$4,$5,'partial')",
      [t2, source.id, r2, hash, cursorB],
    );

    const requests: string[] = [];
    const runner = scanner(
      { [source.listUrl]: listing([100]), [second.listUrl]: listing([101]) },
      requests,
    );
    await new ChannelRoundRunner(db.pool, runner, () => new Date(clock)).run({
      requests: 30,
      sliceRequests: 2,
    });
    // default 的两个 partial fresh 在 Phase 2 同轮合计最多只被分配 1 次（t1 执行 1 片后 t2 被同阶段双键拦截）
    const phase2RunsOnDefaultFresh = (
      await db.pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM ingestion_runs WHERE task_id = ANY($1::text[])",
        [[t1, t2]],
      )
    ).rows[0]!.n;
    expect(phase2RunsOnDefaultFresh).toBe(1);
  });

  it("S7: 共享日窗口余量纳入最小片门槛(198/199/200边界)", async () => {
    const prevAttachments = process.env.INGESTION_ATTACHMENTS_ENABLED;
    process.env.INGESTION_ATTACHMENTS_ENABLED = "true";
    try {
      const { scheduledWindow } =
        await import("../src/ingestion/schedule-window.js");
      const { persistArticle } = await import("../src/ingestion/store.js");
      const { persistAttachment } =
        await import("../src/ingestion/attachment-store.js");
      const { extractArticle, parseCandidate } =
        await import("@hehuoda/sicau-connectors/notices");
      const { dueAt } = scheduledWindow(new Date(clock));

      // 准备一条已知通知 + stale 附件（用于测试 198 余量=2 时可起常规 fresh=2 但不得起 stale=3）
      const cleanHtml = informationArticle.replace(
        /<a href="\/system\/_content\/download\.jsp[^"]*">[^<]*<\/a>/,
        "",
      );
      const art = extractArticle(cleanHtml, url(100), source);
      const saved = await persistArticle(
        db.pool,
        source,
        url(100),
        {
          status: 200,
          headers: {},
          body: Buffer.from(cleanHtml),
          html: cleanHtml,
          url: url(100),
        },
        art,
        parseCandidate(art, url(100), []),
        "default",
      );
      const ver = (
        await db.pool.query<{ latest_version: string }>(
          "SELECT latest_version FROM ingestion_notices WHERE id=$1",
          [saved.noticeId],
        )
      ).rows[0]!.latest_version;
      await persistAttachment(db.pool, {
        noticeId: saved.noticeId,
        noticeVersion: ver,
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

      const requests: string[] = [];
      const runner = scanner(
        { [source.listUrl]: listing([100]), [second.listUrl]: listing([100]) },
        requests,
      );

      // 1. 已用 200（余量 0）：0 请求不起片
      await db.pool.query(
        "INSERT INTO ingestion_network_windows(due_at,requests) VALUES($1,200) ON CONFLICT(due_at) DO UPDATE SET requests=200",
        [dueAt],
      );
      await new ChannelRoundRunner(db.pool, runner, () => new Date(clock)).run({
        requests: 200,
        sliceRequests: 10,
      });
      expect(requests).toHaveLength(0);

      // 2. 已用 199（余量 1 < 常规门槛 2）：0 请求，不空烧 robots
      await db.pool.query(
        "TRUNCATE ingestion_rounds, ingestion_scan_tasks, ingestion_runs CASCADE",
      );
      await db.pool.query(
        "UPDATE ingestion_network_windows SET requests=199 WHERE due_at=$1",
        [dueAt],
      );
      requests.length = 0;
      await new ChannelRoundRunner(db.pool, runner, () => new Date(clock)).run({
        requests: 200,
        sliceRequests: 10,
      });
      expect(requests).toHaveLength(0);
      expect(
        (
          await db.pool.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM ingestion_runs",
          )
        ).rows[0]!.n,
      ).toBe(0);

      // 3. 已用 198（余量 2）：只够起 1 个常规 fresh 片（robots + listUrl = 2），余量归 0，既不起第二个栏目也不起 stale(门槛3)
      await db.pool.query(
        "TRUNCATE ingestion_rounds, ingestion_scan_tasks, ingestion_runs CASCADE",
      );
      await db.pool.query(
        "UPDATE ingestion_network_windows SET requests=198 WHERE due_at=$1",
        [dueAt],
      );
      requests.length = 0;
      await new ChannelRoundRunner(db.pool, runner, () => new Date(clock)).run({
        requests: 200,
        sliceRequests: 10,
      });
      expect(requests).toEqual([
        `https://${source.host}/robots.txt`,
        source.listUrl,
      ]);
      expect(
        (
          await db.pool.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM ingestion_runs",
          )
        ).rows[0]!.n,
      ).toBe(1);
    } finally {
      if (prevAttachments === undefined)
        delete process.env.INGESTION_ATTACHMENTS_ENABLED;
      else process.env.INGESTION_ATTACHMENTS_ENABLED = prevAttachments;
    }
  });

  it("S8: revisit安全统一null/空串/斜杠/非字符串JSON与非法闰日等历史发布日期，不抛异常且排除窗口外日期", async () => {
    const cases: [number, unknown, boolean][] = [
      [4001, null, true],
      [4002, "", true],
      [4003, "2026/10/08", true],
      [4004, "2026-09-99", true],
      [4005, "2025-01-01", false],
      [4006, 20261008, true],
      [4007, "2025-02-29", true],
      [4008, "2025/01/01", false],
    ];
    for (const [id, rawDate] of cases) {
      const nid = `s8-${id}`;
      const vid = `s8-v-${id}`;
      await db.pool.query(
        "INSERT INTO ingestion_notices(id,source_id,url,final_url,fetched_at,health) VALUES($1,$2,$3,$3,'2026-10-01T00:00:00Z','available')",
        [nid, source.id, url(id)],
      );
      await db.pool.query(
        "INSERT INTO ingestion_versions(id,notice_id,revision,body_hash,adapter_version,fetched_at,article,extracted,raw_response,response_headers) VALUES($1,$2,1,$1,$3,'2026-10-01T00:00:00Z',$4::jsonb,'{}'::jsonb,'\\x'::bytea,'{}'::jsonb)",
        [
          vid,
          nid,
          source.version,
          JSON.stringify({
            title: `2026年测试竞赛${id}`,
            publishedAt: rawDate,
            text: "测试正文",
            paragraphs: ["测试正文"],
            attachments: [],
          }),
        ],
      );
      await db.pool.query(
        "UPDATE ingestion_notices SET latest_version=$2 WHERE id=$1",
        [nid, vid],
      );
      await db.pool.query(
        "INSERT INTO ingestion_notice_channels(notice_id,source_id,channel_id) VALUES($1,$2,'default')",
        [nid, source.id],
      );
    }

    const requests: string[] = [];
    const res = await scanner({}, requests).scan({
      sourceId: source.id,
      channelId: "default",
      phase: "revisit",
      trigger: "scheduled",
    });
    expect(res.status).toBe("succeeded");
    for (const [id, , shouldVisit] of cases) {
      if (shouldVisit) expect(requests).toContain(url(id));
      else expect(requests).not.toContain(url(id));
    }
  });

  it("静态模式跨午间12:00 stale轮转跳过历史download.jsp并消费economics静态PDF，收尾不卡死且关闭后到期仍撤批", async () => {
    const prevFull = process.env.INGESTION_ATTACHMENTS_ENABLED;
    const prevStatic = process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
    delete process.env.INGESTION_ATTACHMENTS_ENABLED;
    delete process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
    try {
      const { persistAttachment, queueDueAttachments } =
        await import("../src/ingestion/attachment-store.js");
      const { exportReview, approveReview } =
        await import("../src/ingestion/review.js");
      const { importBatch } = await import("../src/competitions/import.js");
      const { directory } = await import("./competition-fixture.js");
      const { correctedReview } = await import("./ingestion-fixture.js");
      await importBatch(db.pool, { colleges: directory });
      const { extractArticle, parseCandidate, sourceById } =
        await import("@hehuoda/sicau-connectors/notices");
      const { scheduledWindow } =
        await import("../src/ingestion/schedule-window.js");
      const economics = sourceById("economics");

      await db.pool.query("UPDATE ingestion_sources SET enabled=(id=$1) ", [
        economics.id,
      ]);
      await db.pool.query(
        "UPDATE ingestion_channels SET enabled=(source_id=$1),verification_status='verified',activated_on='2026-10-28' WHERE source_id=$1",
        [economics.id],
      );

      const jspNoticeUrl = `https://${economics.host}/info/1074/100.htm`;
      const pdfNoticeUrl = `https://${economics.host}/info/1074/101.htm`;
      const pdfFileUrl = `https://${economics.host}/__local/A/BB/CC/stale_pdf.pdf`;
      const jspFileUrl = `https://${economics.host}/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=1`;

      const jspHtml = `<form name="_newscontent_fromname"><div><h1>2026年历史竞赛通知</h1><p>2026-10-27</p></div><div id="vsb_content"><div class="v_news_content"><p>参赛对象：全校学生。报名截止：2026年11月1日。</p></div></div><ul><li><a href="/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=1">规则.pdf</a></li></ul></form>`;
      const pdfHtml = `<form name="_newscontent_fromname"><div><h1>2026年小班辩论赛通知</h1><p>2026-10-27</p></div><div id="vsb_content"><div class="v_news_content"><script>showVsbpdfIframe("/__local/A/BB/CC/stale_pdf.pdf","800","1000");</script></div></div></form>`;
      const econList = `<ul><li id="line_u9_0"><span>2026-10-27</span><a href="../../info/1074/100.htm">2026年历史竞赛通知</a></li><li id="line_u9_1"><span>2026-10-27</span><a href="../../info/1074/101.htm">2026年小班辩论赛通知</a></li></ul><span class="p_pages"></span>`;

      const jspNoticeId = "00000000-0000-4000-8000-000000000001";
      const jspVerId = "00000000-0000-4000-8000-000000000002";
      const jspCandId = "00000000-0000-4000-8000-000000000003";
      const jspArt = extractArticle(jspHtml, jspNoticeUrl, economics);
      const jspParsed = parseCandidate(jspArt, jspNoticeUrl, []);
      await db.pool.query(
        "INSERT INTO ingestion_notices(id,source_id,url,final_url,fetched_at,health,evidence_state) VALUES($1,$2,$3,$3,'2026-10-28T01:00:00Z','available','review-required')",
        [jspNoticeId, economics.id, jspNoticeUrl],
      );
      await db.pool.query(
        "INSERT INTO ingestion_versions(id,notice_id,revision,body_hash,adapter_version,fetched_at,article,extracted,raw_response,response_headers) VALUES($1,$2,1,'h1',$3,'2026-10-28T01:00:00Z',$4::jsonb,$5::jsonb,'\\x'::bytea,'{}'::jsonb)",
        [
          jspVerId,
          jspNoticeId,
          economics.version,
          JSON.stringify(jspArt),
          JSON.stringify(jspParsed),
        ],
      );
      await db.pool.query(
        "UPDATE ingestion_notices SET latest_version=$2 WHERE id=$1",
        [jspNoticeId, jspVerId],
      );
      await db.pool.query(
        "INSERT INTO ingestion_notice_channels(notice_id,source_id,channel_id) VALUES($1,$2,'default')",
        [jspNoticeId, economics.id],
      );
      await db.pool.query(
        "INSERT INTO ingestion_candidates(id,notice_id,source_version,status,data) VALUES($1,$2,$3,'pending',$4::jsonb)",
        [jspCandId, jspNoticeId, jspVerId, JSON.stringify(jspParsed)],
      );
      await persistAttachment(db.pool, {
        noticeId: jspNoticeId,
        noticeVersion: jspVerId,
        url: jspFileUrl,
        mediaType: "application/pdf",
        extractorVersion: "test/1",
        status: "extracted",
        segments: [{ kind: "page", index: 1, text: "旧JSP规则" }],
        body: Buffer.from("%PDF-1.7\nold"),
        fetchedAt: new Date("2026-10-28T01:00:00Z"),
      });

      const pdfNoticeId = "ffffffff-ffff-4fff-8fff-fffffffffff1";
      const pdfVerId = "ffffffff-ffff-4fff-8fff-fffffffffff2";
      const pdfCandId = "ffffffff-ffff-4fff-8fff-fffffffffff3";
      const pdfArt = extractArticle(pdfHtml, pdfNoticeUrl, economics);
      const pdfParsed = parseCandidate(pdfArt, pdfNoticeUrl, []);
      await db.pool.query(
        "INSERT INTO ingestion_notices(id,source_id,url,final_url,fetched_at,health) VALUES($1,$2,$3,$3,'2026-10-28T01:00:00Z','available')",
        [pdfNoticeId, economics.id, pdfNoticeUrl],
      );
      await db.pool.query(
        "INSERT INTO ingestion_versions(id,notice_id,revision,body_hash,adapter_version,fetched_at,article,extracted,raw_response,response_headers) VALUES($1,$2,1,'h2',$3,'2026-10-28T01:00:00Z',$4::jsonb,$5::jsonb,'\\x'::bytea,'{}'::jsonb)",
        [
          pdfVerId,
          pdfNoticeId,
          economics.version,
          JSON.stringify(pdfArt),
          JSON.stringify(pdfParsed),
        ],
      );
      await db.pool.query(
        "UPDATE ingestion_notices SET latest_version=$2 WHERE id=$1",
        [pdfNoticeId, pdfVerId],
      );
      await db.pool.query(
        "INSERT INTO ingestion_notice_channels(notice_id,source_id,channel_id) VALUES($1,$2,'default')",
        [pdfNoticeId, economics.id],
      );
      await db.pool.query(
        "INSERT INTO ingestion_candidates(id,notice_id,source_version,status,data) VALUES($1,$2,$3,'pending',$4::jsonb)",
        [pdfCandId, pdfNoticeId, pdfVerId, JSON.stringify(pdfParsed)],
      );
      await persistAttachment(db.pool, {
        noticeId: pdfNoticeId,
        noticeVersion: pdfVerId,
        url: pdfFileUrl,
        mediaType: "application/pdf",
        extractorVersion: "test/1",
        status: "extracted",
        segments: [{ kind: "page", index: 1, text: "旧静态PDF" }],
        body: Buffer.from("%PDF-1.7\nv1"),
        fetchedAt: new Date("2026-10-28T01:00:00Z"),
      });

      // 构造前一日未补记的旧轮，验证仅含历史JSP stale时不阻断旧轮补标
      const { randomUUID } = await import("node:crypto");
      const oldTaskId = randomUUID();
      const oldRunId = randomUUID();
      const oldRoundId = randomUUID();
      const prevWin = scheduledWindow(new Date("2026-10-28T05:00:00Z"));
      await db.pool.query(
        `INSERT INTO ingestion_scan_tasks(id,source_id,channel_id,phase,from_date,to_date,config_hash,cursor,status)
         VALUES($1,$2,'default','fresh','2026-10-28','2026-10-28','h','{}'::jsonb,'succeeded')`,
        [oldTaskId, economics.id],
      );
      await db.pool.query(
        `INSERT INTO ingestion_runs(id,task_id,source_id,channel_id,trigger,status,options,cursor,counts,budget_usage)
         VALUES($1,$2,$3,'default','scheduled','succeeded','{}'::jsonb,'{}'::jsonb,'{}'::jsonb,'{"pages":1}'::jsonb)`,
        [oldRunId, oldTaskId, economics.id],
      );
      await db.pool.query(
        `INSERT INTO ingestion_rounds(id,due_at,next_due_at,status,started_at,fresh_check_status)
         VALUES($1,$2,$3,'partial',$2,$4::jsonb)`,
        [
          oldRoundId,
          prevWin.dueAt,
          prevWin.nextDueAt,
          JSON.stringify({
            "economics/default": { status: "pending", taskId: oldTaskId },
          }),
        ],
      );

      clock = Date.parse("2026-10-29T04:05:00Z");
      const requests: string[] = [];
      const roundRunner = new ChannelRoundRunner(
        db.pool,
        new IngestionRunner(
          db.pool,
          (s, l) =>
            new BoundedFetcher(
              s,
              l,
              async (u): Promise<HttpResponse> => {
                requests.push(u.toString());
                if (u.pathname === "/robots.txt")
                  return { status: 404, headers: {}, body: new Uint8Array() };
                if (u.toString() === pdfFileUrl)
                  return {
                    status: 200,
                    headers: { "content-type": "application/pdf" },
                    body: Buffer.from("%PDF-1.7\nv2"),
                  };
                return {
                  status: 200,
                  headers: { "content-type": "text/html" },
                  body: Buffer.from(
                    u.toString() === economics.listUrl
                      ? econList
                      : u.toString() === pdfNoticeUrl
                        ? pdfHtml
                        : jspHtml,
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
            segments: [{ kind: "page", index: 1, text: "新静态PDF" }],
          }),
        ),
        () => new Date(clock),
      );

      const roundResult = await roundRunner.run({
        requests: 50,
        sliceRequests: 10,
      });
      expect(roundResult.status).toBe("succeeded");
      expect(requests.some((u) => u.includes("download.jsp"))).toBe(false);
      expect(requests).toContain(pdfFileUrl);
      expect(
        (
          await db.pool.query<{ state: string }>(
            "SELECT state FROM ingestion_attachments WHERE notice_id=$1",
            [pdfNoticeId],
          )
        ).rows[0]!.state,
      ).toBe("extracted");
      // 历史 download.jsp 仍维持 stale 且在管理审批门禁继续受阻
      expect(
        (
          await db.pool.query<{ state: string }>(
            "SELECT state FROM ingestion_attachments WHERE notice_id=$1",
            [jspNoticeId],
          )
        ).rows[0]!.state,
      ).toBe("stale");
      await expect(
        approveReview(
          db.pool,
          correctedReview(await exportReview(db.pool, jspCandId)),
          "maintainer",
        ),
      ).rejects.toThrow("核对");
      // 旧轮已完成补记
      expect(
        (
          await db.pool.query<{ status: string }>(
            "SELECT status FROM ingestion_rounds WHERE id=$1",
            [oldRoundId],
          )
        ).rows[0]!.status,
      ).toBe("succeeded");

      // 关闭静态自动提取后，次日12:00到期仍置stale并撤批，不放行旧批准
      process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED = "false";
      const nextDue = new Date(Date.now() + 60_000);
      await queueDueAttachments(db.pool, nextDue);
      expect(
        (
          await db.pool.query<{ state: string }>(
            "SELECT state FROM ingestion_attachments WHERE notice_id=$1",
            [pdfNoticeId],
          )
        ).rows[0]!.state,
      ).toBe("stale");
    } finally {
      if (prevFull === undefined)
        delete process.env.INGESTION_ATTACHMENTS_ENABLED;
      else process.env.INGESTION_ATTACHMENTS_ENABLED = prevFull;
      if (prevStatic === undefined)
        delete process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
      else process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED = prevStatic;
    }
  });

  it("静态模式 stale 轮转支持跨50行多附件分页游标并完成已激活转blocked脱敏", async () => {
    const prevFull = process.env.INGESTION_ATTACHMENTS_ENABLED;
    const prevStatic = process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
    delete process.env.INGESTION_ATTACHMENTS_ENABLED;
    delete process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
    try {
      const { persistAttachment } =
        await import("../src/ingestion/attachment-store.js");
      const { extractArticle, parseCandidate, sourceById } =
        await import("@hehuoda/sicau-connectors/notices");
      const economics = sourceById("economics");

      await db.pool.query("UPDATE ingestion_sources SET enabled=(id=$1)", [
        economics.id,
      ]);
      await db.pool.query(
        "UPDATE ingestion_channels SET enabled=(source_id=$1),verification_status='verified',activated_on='2026-10-28' WHERE source_id=$1",
        [economics.id],
      );

      // 1. 多附件通知跨 LIMIT 50 边界：前 50 行为非内嵌 manual 链接，第 51 行为可恢复静态 PDF
      const pageNoticeId = "00000000-0000-4000-8000-000000000010";
      const pageVerId = "00000000-0000-4000-8000-000000000011";
      const pageNoticeUrl = `https://${economics.host}/info/1074/201.htm`;
      const manualAnchors = Array.from(
        { length: 50 },
        (_, i) =>
          `<li><a href="/__local/A/BB/CC/manual_${String(i + 1).padStart(2, "0")}.pdf">附件${i + 1}.pdf</a></li>`,
      ).join("");
      const recoverablePdfUrl = `https://${economics.host}/__local/A/BB/CC/recoverable_51.pdf`;
      const pageHtml = `<form name="_newscontent_fromname"><div><h1>2026年小班辩论赛分页通知</h1><p>2026-10-27</p></div><div id="vsb_content"><div class="v_news_content"><script>showVsbpdfIframe("/__local/A/BB/CC/recoverable_51.pdf","800","1000");</script></div></div><ul>${manualAnchors}</ul></form>`;
      const pageArt = extractArticle(pageHtml, pageNoticeUrl, economics);
      const pageParsed = parseCandidate(pageArt, pageNoticeUrl, []);

      await db.pool.query(
        "INSERT INTO ingestion_notices(id,source_id,url,final_url,fetched_at,health,evidence_state) VALUES($1,$2,$3,$3,'2026-10-28T01:00:00Z','available','review-required')",
        [pageNoticeId, economics.id, pageNoticeUrl],
      );
      await db.pool.query(
        "INSERT INTO ingestion_versions(id,notice_id,revision,body_hash,adapter_version,fetched_at,article,extracted,raw_response,response_headers) VALUES($1,$2,1,'hp1',$3,'2026-10-28T01:00:00Z',$4::jsonb,$5::jsonb,'\\x'::bytea,'{}'::jsonb)",
        [
          pageVerId,
          pageNoticeId,
          economics.version,
          JSON.stringify(pageArt),
          JSON.stringify(pageParsed),
        ],
      );
      await db.pool.query(
        "UPDATE ingestion_notices SET latest_version=$2 WHERE id=$1",
        [pageNoticeId, pageVerId],
      );
      await db.pool.query(
        "INSERT INTO ingestion_notice_channels(notice_id,source_id,channel_id) VALUES($1,$2,'default')",
        [pageNoticeId, economics.id],
      );
      const manualAttIds = Array.from(
        { length: 50 },
        (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      );
      const manualUrls = Array.from(
        { length: 50 },
        (_, i) =>
          `https://${economics.host}/__local/A/BB/CC/manual_${String(i + 1).padStart(2, "0")}.pdf`,
      );
      await db.pool.query(
        `INSERT INTO ingestion_attachments(id,notice_id,canonical_url,discovered_version,state)
         SELECT id::uuid,$1,u,$2,'stale' FROM unnest($3::text[],$4::text[]) AS t(id,u)`,
        [pageNoticeId, pageVerId, manualAttIds, manualUrls],
      );
      const recoverableAttId = "ffffffff-ffff-4fff-8fff-fffffffffff9";
      await db.pool.query(
        "INSERT INTO ingestion_attachments(id,notice_id,canonical_url,discovered_version,state) VALUES($1::uuid,$2,$3,$4,'stale')",
        [recoverableAttId, pageNoticeId, recoverablePdfUrl, pageVerId],
      );

      // 2. 已提取静态 PDF 在 v2 新增名单锚点变 blocked 并标 stale，轮转须脱敏转 blocked 且零 PDF 下载
      const blkNoticeId = "00000000-0000-4000-8000-000000000020";
      const blkVerId1 = "00000000-0000-4000-8000-000000000021";
      const blkVerId2 = "00000000-0000-4000-8000-000000000022";
      const blkNoticeUrl = `https://${economics.host}/info/1074/202.htm`;
      const blkPdfUrl = `https://${economics.host}/__local/A/BB/CC/round_blocked.pdf`;
      const blkHtml1 = `<form name="_newscontent_fromname"><div><h1>2026年小班辩论赛脱敏通知</h1><p>2026-10-27</p></div><div id="vsb_content"><div class="v_news_content"><script>showVsbpdfIframe("/__local/A/BB/CC/round_blocked.pdf","800","1000");</script></div></div></form>`;
      const blkHtml2 = `<form name="_newscontent_fromname"><div><h1>2026年小班辩论赛脱敏通知</h1><p>2026-10-27</p></div><div id="vsb_content"><div class="v_news_content"><script>showVsbpdfIframe("/__local/A/BB/CC/round_blocked.pdf","800","1000");</script></div></div><ul><li><a href="/__local/A/BB/CC/round_blocked.pdf">参赛名单.pdf</a></li></ul></form>`;
      const blkArt2 = extractArticle(blkHtml2, blkNoticeUrl, economics);
      const blkParsed2 = parseCandidate(blkArt2, blkNoticeUrl, []);

      await db.pool.query(
        "INSERT INTO ingestion_notices(id,source_id,url,final_url,fetched_at,health,evidence_state) VALUES($1,$2,$3,$3,'2026-10-28T01:00:00Z','available','review-required')",
        [blkNoticeId, economics.id, blkNoticeUrl],
      );
      await db.pool.query(
        "INSERT INTO ingestion_versions(id,notice_id,revision,body_hash,adapter_version,fetched_at,article,extracted,raw_response,response_headers) VALUES($1,$2,1,'hb1',$3,'2026-10-28T01:00:00Z',$4::jsonb,$5::jsonb,'\\x'::bytea,'{}'::jsonb)",
        [
          blkVerId1,
          blkNoticeId,
          economics.version,
          JSON.stringify(extractArticle(blkHtml1, blkNoticeUrl, economics)),
          JSON.stringify(blkParsed2),
        ],
      );
      await db.pool.query(
        "UPDATE ingestion_notices SET latest_version=$2 WHERE id=$1",
        [blkNoticeId, blkVerId1],
      );
      await persistAttachment(db.pool, {
        noticeId: blkNoticeId,
        noticeVersion: blkVerId1,
        url: blkPdfUrl,
        mediaType: "application/pdf",
        extractorVersion: "test/1",
        status: "extracted",
        segments: [{ kind: "page", index: 1, text: "敏感旧正文" }],
        body: Buffer.from("%PDF-1.7\nsecret"),
        fetchedAt: new Date("2026-10-28T01:00:00Z"),
      });
      await db.pool.query(
        "INSERT INTO ingestion_versions(id,notice_id,revision,body_hash,adapter_version,fetched_at,article,extracted,raw_response,response_headers) VALUES($1,$2,2,'hb2',$3,'2026-10-28T02:00:00Z',$4::jsonb,$5::jsonb,'\\x'::bytea,'{}'::jsonb)",
        [
          blkVerId2,
          blkNoticeId,
          economics.version,
          JSON.stringify(blkArt2),
          JSON.stringify(blkParsed2),
        ],
      );
      await db.pool.query(
        "UPDATE ingestion_notices SET latest_version=$2 WHERE id=$1",
        [blkNoticeId, blkVerId2],
      );
      await db.pool.query(
        "UPDATE ingestion_attachments SET state='stale',error_code='notice-version-changed' WHERE notice_id=$1",
        [blkNoticeId],
      );
      await db.pool.query(
        "INSERT INTO ingestion_notice_channels(notice_id,source_id,channel_id) VALUES($1,$2,'default')",
        [blkNoticeId, economics.id],
      );

      const freshUrl = `https://${economics.host}/info/1074/200.htm`;
      const freshHtml = `<form name="_newscontent_fromname"><div><h1>2026年常规新闻通知</h1><p>2026-10-29</p></div><div id="vsb_content"><div class="v_news_content"><p>各位同学：本周五下午学院召开常规教学与行政办公例会，请各教研室与年级辅导员提前做好会议记录及工作安排汇总。</p></div></div></form>`;
      const econList = `<ul><li id="line_u9_0"><span>2026-10-29</span><a href="../../info/1074/200.htm">2026年常规新闻通知</a></li></ul><span class="p_pages"></span>`;
      clock = Date.parse("2026-10-29T04:05:00Z");
      const requests: string[] = [];
      const roundRunner = new ChannelRoundRunner(
        db.pool,
        new IngestionRunner(
          db.pool,
          (s, l) =>
            new BoundedFetcher(
              s,
              l,
              async (u): Promise<HttpResponse> => {
                requests.push(u.toString());
                if (u.pathname === "/robots.txt")
                  return { status: 404, headers: {}, body: new Uint8Array() };
                if (u.toString() === recoverablePdfUrl)
                  return {
                    status: 200,
                    headers: { "content-type": "application/pdf" },
                    body: Buffer.from("%PDF-1.7\nrec51"),
                  };
                return {
                  status: 200,
                  headers: { "content-type": "text/html" },
                  body: Buffer.from(
                    u.toString() === economics.listUrl
                      ? econList
                      : u.toString() === freshUrl
                        ? freshHtml
                        : u.toString() === pageNoticeUrl
                          ? pageHtml
                          : blkHtml2,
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
            segments: [{ kind: "page", index: 1, text: "跨页恢复规则" }],
          }),
        ),
        () => new Date(clock),
      );

      const roundResult = await roundRunner.run({
        requests: 50,
        sliceRequests: 10,
      });
      expect(requests).toContain(recoverablePdfUrl);
      expect(requests).not.toContain(blkPdfUrl);
      expect(requests.some((u) => u.includes("manual_"))).toBe(false);
      expect(
        (
          await db.pool.query<{ state: string }>(
            "SELECT state FROM ingestion_attachments WHERE id=$1::uuid",
            [recoverableAttId],
          )
        ).rows[0]!.state,
      ).toBe("extracted");
      expect(
        (
          await db.pool.query<{
            state: string;
            error_code: string;
            body: Buffer | null;
          }>(
            `SELECT a.state, a.error_code, v.body
               FROM ingestion_attachments a
               LEFT JOIN ingestion_attachment_versions v ON v.id=a.latest_version
              WHERE a.notice_id=$1`,
            [blkNoticeId],
          )
        ).rows[0],
      ).toEqual({
        state: "blocked",
        error_code: "applicant-list",
        body: null,
      });
      expect(
        (
          await db.pool.query(
            "SELECT phase, status FROM ingestion_scan_tasks WHERE status NOT IN ('succeeded','superseded')",
          )
        ).rows,
      ).toEqual([]);
      expect(roundResult.status).toBe("succeeded");
    } finally {
      if (prevFull === undefined)
        delete process.env.INGESTION_ATTACHMENTS_ENABLED;
      else process.env.INGESTION_ATTACHMENTS_ENABLED = prevFull;
      if (prevStatic === undefined)
        delete process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
      else process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED = prevStatic;
    }
  });

  it("静态模式先到期 stale 的 download.jsp 后改稿变 blocked 时，仍计入可恢复计数并由轮转零下载脱敏", async () => {
    const prevFull = process.env.INGESTION_ATTACHMENTS_ENABLED;
    const prevStatic = process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
    delete process.env.INGESTION_ATTACHMENTS_ENABLED;
    delete process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
    try {
      const { persistAttachment, queueDueAttachments } =
        await import("../src/ingestion/attachment-store.js");
      const { countRecoverableStaleAttachments } =
        await import("../src/ingestion/channel-scheduler.js");
      const { persistArticle } = await import("../src/ingestion/store.js");
      const { extractArticle, parseCandidate, sourceById } =
        await import("@hehuoda/sicau-connectors/notices");
      const economics = sourceById("economics");

      await db.pool.query("UPDATE ingestion_sources SET enabled=(id=$1)", [
        economics.id,
      ]);
      await db.pool.query(
        "UPDATE ingestion_channels SET enabled=(source_id=$1),verification_status='verified',activated_on='2026-10-28' WHERE source_id=$1",
        [economics.id],
      );

      const noticeUrl = `https://${economics.host}/info/1074/203.htm`;
      const jspUrl = `https://${economics.host}/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=1&wbfileid=9001`;
      const htmlV1 = `<form name="_newscontent_fromname"><div><h1>2026年小班辩论赛通知</h1><p>2026-10-27</p></div><div id="vsb_content"><div class="v_news_content"><p>参赛对象：全校学生。报名截止：2026年11月1日。请各学院同学按要求提交竞赛报名材料。</p></div></div><ul><li><a href="/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=1&wbfileid=9001">竞赛规则.pdf</a></li></ul></form>`;
      const htmlV2 = `<form name="_newscontent_fromname"><div><h1>2026年小班辩论赛通知</h1><p>2026-10-27</p></div><div id="vsb_content"><div class="v_news_content"><p>参赛对象：全校学生。报名截止：2026年11月1日。请各学院同学按要求提交竞赛报名材料。</p></div></div><ul><li><a href="/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=1&wbfileid=9001">参赛名单.pdf</a></li></ul></form>`;
      const artV1 = extractArticle(htmlV1, noticeUrl, economics);
      const savedV1 = await persistArticle(
        db.pool,
        economics,
        noticeUrl,
        {
          status: 200,
          headers: {},
          body: Buffer.from(htmlV1),
          html: htmlV1,
          url: noticeUrl,
        },
        artV1,
        parseCandidate(artV1, noticeUrl, []),
        "default",
      );
      const v1VersionId = (
        await db.pool.query<{ latest_version: string }>(
          "SELECT latest_version FROM ingestion_notices WHERE id=$1",
          [savedV1.noticeId],
        )
      ).rows[0]!.latest_version;
      await persistAttachment(db.pool, {
        noticeId: savedV1.noticeId,
        noticeVersion: v1VersionId,
        url: jspUrl,
        mediaType: "application/pdf",
        extractorVersion: "test/1",
        status: "extracted",
        segments: [{ kind: "page", index: 1, text: "敏感旧规则" }],
        body: Buffer.from("%PDF-1.7\njsp-secret"),
        fetchedAt: new Date("2026-10-27T01:00:00Z"),
      });

      // 先于 12:00 到期置 stale（error_code 仍为 NULL）
      await queueDueAttachments(db.pool, new Date("2026-10-28T04:00:00Z"));
      expect(
        (
          await db.pool.query<{ state: string; error_code: string | null }>(
            "SELECT state, error_code FROM ingestion_attachments WHERE notice_id=$1",
            [savedV1.noticeId],
          )
        ).rows[0],
      ).toEqual({ state: "stale", error_code: null });

      // 再改稿为名单锚点（blocked）；因先前已是 stale，error_code 仍非 notice-version-changed
      const artV2 = extractArticle(htmlV2, noticeUrl, economics);
      await persistArticle(
        db.pool,
        economics,
        noticeUrl,
        {
          status: 200,
          headers: {},
          body: Buffer.from(htmlV2),
          html: htmlV2,
          url: noticeUrl,
        },
        artV2,
        parseCandidate(artV2, noticeUrl, []),
        "default",
      );
      expect(
        (
          await db.pool.query<{ state: string; error_code: string | null }>(
            "SELECT state, error_code FROM ingestion_attachments WHERE notice_id=$1",
            [savedV1.noticeId],
          )
        ).rows[0],
      ).toEqual({ state: "stale", error_code: null });

      const countClient = await db.pool.connect();
      try {
        expect(await countRecoverableStaleAttachments(countClient)).toBe(1);
      } finally {
        countClient.release();
      }

      const freshUrl = `https://${economics.host}/info/1074/204.htm`;
      const freshHtml = `<form name="_newscontent_fromname"><div><h1>2026年常规教学会议通知</h1><p>2026-10-29</p></div><div id="vsb_content"><div class="v_news_content"><p>各位同学：本周五下午学院召开常规教学与行政办公例会，请各教研室与年级辅导员提前做好会议记录及工作安排汇总。</p></div></div></form>`;
      const econList = `<ul><li id="line_u9_0"><span>2026-10-29</span><a href="../../info/1074/204.htm">2026年常规教学会议通知</a></li></ul><span class="p_pages"></span>`;
      clock = Date.parse("2026-10-29T04:05:00Z");
      const requests: string[] = [];
      const roundRunner = new ChannelRoundRunner(
        db.pool,
        new IngestionRunner(
          db.pool,
          (s, l) =>
            new BoundedFetcher(
              s,
              l,
              async (u): Promise<HttpResponse> => {
                requests.push(u.toString());
                if (u.pathname === "/robots.txt")
                  return { status: 404, headers: {}, body: new Uint8Array() };
                return {
                  status: 200,
                  headers: { "content-type": "text/html" },
                  body: Buffer.from(
                    u.toString() === economics.listUrl
                      ? econList
                      : u.toString() === freshUrl
                        ? freshHtml
                        : htmlV2,
                  ),
                };
              },
              () => clock,
              async (ms) => {
                clock += ms;
              },
            ),
          () => new Date(clock),
        ),
        () => new Date(clock),
      );

      const roundResult = await roundRunner.run({
        requests: 50,
        sliceRequests: 10,
      });
      expect(roundResult.status).toBe("succeeded");
      expect(requests.some((u) => u.includes("download.jsp"))).toBe(false);
      expect(
        (
          await db.pool.query<{
            state: string;
            error_code: string;
            body: Buffer | null;
          }>(
            `SELECT a.state, a.error_code, v.body
               FROM ingestion_attachments a
               LEFT JOIN ingestion_attachment_versions v ON v.id=a.latest_version
              WHERE a.notice_id=$1`,
            [savedV1.noticeId],
          )
        ).rows[0],
      ).toEqual({
        state: "blocked",
        error_code: "applicant-list",
        body: null,
      });
      const afterClient = await db.pool.connect();
      try {
        expect(await countRecoverableStaleAttachments(afterClient)).toBe(0);
      } finally {
        afterClient.release();
      }
    } finally {
      if (prevFull === undefined)
        delete process.env.INGESTION_ATTACHMENTS_ENABLED;
      else process.env.INGESTION_ATTACHMENTS_ENABLED = prevFull;
      if (prevStatic === undefined)
        delete process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
      else process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED = prevStatic;
    }
  });
});
