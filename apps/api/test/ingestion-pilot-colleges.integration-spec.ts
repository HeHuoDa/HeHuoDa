import { testDatabase } from "./competition-fixture.js";
import { IngestionRunner } from "../src/ingestion/runner.js";
import { ChannelRoundRunner } from "../src/ingestion/channel-scheduler.js";
import { channelFingerprint } from "../src/ingestion/channel-store.js";
import { initializeSources } from "../src/ingestion/store.js";
import {
  BoundedFetcher,
  sources,
  type HttpResponse,
} from "@hehuoda/sicau-connectors/notices";

const science = sources.find((source) => source.id === "science")!;
const artsMedia = sources.find((source) => source.id === "arts-media")!;
const foodScience = sources.find((source) => source.id === "food-science")!;
const economics = sources.find((source) => source.id === "economics")!;
const publicAdmin = sources.find(
  (source) => source.id === "public-administration",
)!;

const body = (title: string) =>
  `<p>${title}</p><p>参赛对象：全校学生。</p><p>报名截止：2026年10月20日。</p>`;
// 首页在 /xwjtz/ 下用 ../info，历史页在 /xwjtz/tzgg/ 下用 ../../info，按页面深度区分。
const scienceRow = (
  id: number,
  title: string,
  date: string,
  prefix = "../info",
) =>
  `<li id="line_u8_${id}"><a href="${prefix}/1071/${id}.htm"><span class="fl">${title}</span><span class="fr orage">[${date}]</span></a></li>`;
const sciencePage = (rows: string, next?: string) =>
  `<ul>${rows}</ul><div class="pb_sys_common"><span class="p_pages">${next ? `<span class="p_next p_fun"><a href="${next}">下页</a></span>` : `<span class="p_next_d p_fun_d">下页</span>`}</span></div>`;
const scienceArticle = (title: string, date = "2026-09-22") =>
  `<p class="burl">${title}</p><p class="time">${date}</p><div class="wenzan" id="vsb_content"><div class="v_news_content">${body(title)}</div></div>`;
const scienceLectureTitle = "【学术报告】理学讲堂第36期";
const scienceLecturePoster =
  '<p><img class="img_vsb_content" src="/__local/A/12/34/POSTER.jpg"></p>';
const artsRow = (id: number, title: string, date: string) =>
  `<li id="line_u5_${id}"><span>${date}</span><a href="../../info/1053/${id}.htm" title="${title}">${title}</a></li>`;
const artsPage = (rows: string) =>
  `<div id="newlist"><ul>${rows}</ul></div><div class="pb_sys_common"><span class="p_t">共310条</span><span class="p_pages"><span class="p_next_d p_fun_d">下页</span></span></div>`;
const artsArticle = (title: string) =>
  `<div id="mainContent"><div id="newscontent"><div id="newsconttitle"><h1>${title}</h1><p>2026-10-26 10:00:00 来源: </p></div><div id="newcontent"><div id="vsb_content"><div class="v_news_content">${body(title)}</div></div></div></div><div id="articeBottom"></div><ul style="list-style-type:none;"><li>附件【<a href="/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=2">附件：报名表.xlsx</a>】</li></ul></div>`;
// 农学院列表把日期拆成「日」和「年-月」两块，用于验证 listDatePattern 驱动范围过滤。
const agriculture = sources.find((source) => source.id === "agriculture")!;
const agricultureRow = (
  id: number,
  title: string,
  day: string,
  yearMonth: string,
) =>
  `<li class="cleafix" id="line_u8_${id}"><a href="../info/1269/${id}.htm" title="${title}"><div class="list-data fl"><p class="day">${day}</p><p class="year">${yearMonth}</p></div><div class="list-box fr"><div class="list-boxfl"><h2>${title}</h2></div></div></a></li>`;
const agriculturePage = (rows: string) =>
  `<ul class="list cleafix">${rows}</ul><div class="pb_sys_common"><span class="p_pages"><span class="p_next_d p_fun_d">下页</span></span></div>`;
const agricultureArticle = (title: string, date: string) =>
  `<form name="_newscontent_fromname"><div class="con_nav"><h2>${title}</h2><div class="ly">时间:${date}</div><div id="vsb_content_7" class="hznr"><div class="v_news_content">${body(title)}</div></div></div></form>`;
// 管理学院列表只有「月-日 时:分」没有年份，正文日期才是发布日期。
const management = sources.find((source) => source.id === "management")!;
const managementRow = (id: number, title: string, date: string) =>
  `<li id="line_u6_${id}"><a href="../info/1076/${id}.htm"> <span class="leftDate">${date}</span> <span class="title" title="${title}">${title}</span> </a></li>`;
const managementPage = (rows: string) =>
  `<ul>${rows}</ul><div class="pb_sys_common"><span class="p_pages"><span class="p_next_d p_fun_d">下页</span></span></div>`;
const managementArticle = (title: string, date: string) =>
  `<form name="_newscontent_fromname"><div class="article_w on"><h1>${title}</h1><p>${date}</p><div id="vsb_content"><div class="v_news_content">${body(title)}</div></div></div></form>`;

describe("四院试点新来源的隔离库扫描", () => {
  let db: Awaited<ReturnType<typeof testDatabase>>;
  let clock: number;
  beforeAll(async () => {
    db = await testDatabase();
    await initializeSources(db.pool);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    clock = Date.parse("2026-10-31T01:00:00Z");
    await db.pool.query("TRUNCATE ingestion_sources CASCADE");
    await initializeSources(db.pool);
    await db.pool.query(
      "UPDATE ingestion_sources SET enabled=true WHERE id = ANY($1)",
      [[science.id, artsMedia.id, agriculture.id]],
    );
    await db.pool.query(
      "UPDATE ingestion_channels SET enabled=true,verification_status='verified',activated_on='2026-10-31' WHERE source_id = ANY($1)",
      [[science.id, artsMedia.id, agriculture.id]],
    );
  });
  function scanner(pages: Record<string, string>, requests: string[]) {
    return new IngestionRunner(
      db.pool,
      (s, l) =>
        new BoundedFetcher(
          s,
          l,
          async (url) => {
            requests.push(url.toString());
            return {
              status: url.pathname === "/robots.txt" ? 404 : 200,
              headers: {},
              body: new TextEncoder().encode(
                url.pathname === "/robots.txt"
                  ? ""
                  : (pages[url.toString()] ?? ""),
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

  it("理学讲堂纯海报记为跳过，首页仍采集后续竞赛通知", async () => {
    const poster = `https://${science.host}/info/1071/21793.htm`;
    const competition = "2026年测试竞赛报名通知";
    const competitionUrl = `https://${science.host}/info/1071/101.htm`;
    const requests: string[] = [];
    const runner = scanner(
      {
        [science.listUrl]: sciencePage(
          scienceRow(21793, scienceLectureTitle, "2026年09月22日") +
            scienceRow(101, competition, "2026年09月22日"),
        ),
        [poster]: scienceArticle(scienceLectureTitle).replace(
          body(scienceLectureTitle),
          scienceLecturePoster,
        ),
        [competitionUrl]: scienceArticle(competition),
      },
      requests,
    );

    expect(
      await runner.scan({ sourceId: science.id, phase: "fresh" }),
    ).toMatchObject({
      status: "succeeded",
      counts: { ignored: 1, new: 1, failed: 0 },
      errors: [
        { url: poster, kind: "skipped", code: "science-academic-poster" },
      ],
      cursor: { pending: [] },
    });
    expect(requests).toEqual([
      `https://${science.host}/robots.txt`,
      science.listUrl,
      poster,
      competitionUrl,
    ]);
  });

  it.each([
    [scienceLectureTitle, ""],
    ["2026年测试竞赛报名通知", scienceLecturePoster],
  ])("理学院 %s 缺少可读正文时保留错误", async (title, content) => {
    const url = `https://${science.host}/info/1071/101.htm`;
    const runner = scanner(
      {
        [science.listUrl]: sciencePage(
          scienceRow(101, title, "2026年09月22日"),
        ),
        [url]: scienceArticle(title).replace(body(title), content),
      },
      [],
    );

    expect(
      await runner.scan({ sourceId: science.id, phase: "fresh" }),
    ).toMatchObject({
      status: "partial",
      counts: { ignored: 0, new: 0, failed: 1 },
      errors: [{ url, code: "empty-article" }],
    });
  });

  it("理学院首页与历史页去重后保留置顶旧通知，日期与正文入库", async () => {
    const pinned = "【置顶】2025年旧竞赛报名通知";
    const current = "2026年测试竞赛报名通知";
    const later = "2026年第二页竞赛报名通知";
    const pages = {
      [science.listUrl]: sciencePage(
        scienceRow(100, pinned, "2025年11月05日") +
          scienceRow(101, current, "2026年09月22日"),
        "tzgg/6.htm",
      ),
      "https://lixueyuan.sicau.edu.cn/xwjtz/tzgg/6.htm": sciencePage(
        scienceRow(100, pinned, "2025年11月05日", "../../info") +
          scienceRow(102, later, "2026年06月10日", "../../info"),
      ),
      "https://lixueyuan.sicau.edu.cn/info/1071/100.htm": scienceArticle(
        pinned,
        "2025-11-05",
      ),
      "https://lixueyuan.sicau.edu.cn/info/1071/101.htm":
        scienceArticle(current),
      "https://lixueyuan.sicau.edu.cn/info/1071/102.htm": scienceArticle(
        later,
        "2026-06-10",
      ),
    };
    const requests: string[] = [];
    const runner = scanner(pages, requests);
    expect(
      await runner.scan({ sourceId: science.id, phase: "fresh" }),
    ).toMatchObject({ status: "succeeded", counts: { new: 1 } });
    expect(
      await runner.scan({ sourceId: science.id, phase: "backfill" }),
    ).toMatchObject({ status: "succeeded" });
    const rows = (
      await db.pool.query<{ url: string; published: string | null }>(
        `SELECT n.url, v.article->>'publishedAt' AS published
           FROM ingestion_notices n
           JOIN ingestion_versions v ON v.id = n.latest_version
          WHERE n.source_id = $1
          ORDER BY n.url`,
        [science.id],
      )
    ).rows;
    expect(rows).toEqual([
      {
        url: "https://lixueyuan.sicau.edu.cn/info/1071/100.htm",
        published: "2025-11-05",
      },
      {
        url: "https://lixueyuan.sicau.edu.cn/info/1071/101.htm",
        published: "2026-09-22",
      },
      {
        url: "https://lixueyuan.sicau.edu.cn/info/1071/102.htm",
        published: "2026-06-10",
      },
    ]);
    const candidates = (
      await db.pool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM ingestion_candidates",
      )
    ).rows[0].count;
    expect(candidates).toBe("3");
  });

  it("艺术与传媒学院列表标题取 title 属性，正文外附件不进入候选附件", async () => {
    const title = "艺传学院关于举办大学生职业规划大赛院内选拔赛的通知";
    const pages = {
      [artsMedia.listUrl]: artsPage(artsRow(100, title, "2026-10-26")),
      "https://yscm.sicau.edu.cn/info/1053/100.htm": artsArticle(title),
    };
    const requests: string[] = [];
    expect(
      await scanner(pages, requests).scan({
        sourceId: artsMedia.id,
        phase: "fresh",
      }),
    ).toMatchObject({ status: "succeeded", counts: { new: 1 } });
    expect(requests).toEqual([
      "https://yscm.sicau.edu.cn/robots.txt",
      artsMedia.listUrl,
      "https://yscm.sicau.edu.cn/info/1053/100.htm",
    ]);
    const row = (
      await db.pool.query<{ title: string; published: string | null }>(
        `SELECT v.article->>'title' AS title, v.article->>'publishedAt' AS published
           FROM ingestion_notices n
           JOIN ingestion_versions v ON v.id = n.latest_version
          WHERE n.source_id = $1`,
        [artsMedia.id],
      )
    ).rows[0];
    expect(row).toEqual({ title, published: "2026-10-26" });
  });
  it("农学院按「日 + 年-月」过滤范围，超期通知在 backfill 才入库", async () => {
    const recent = "2026年近期竞赛报名通知";
    const older = "2026年早期竞赛报名通知";
    const pages = {
      [agriculture.listUrl]: agriculturePage(
        agricultureRow(100, recent, "22", "2026-10") +
          agricultureRow(101, older, "22", "2026-03"),
      ),
      "https://nxy.sicau.edu.cn/info/1269/100.htm": agricultureArticle(
        recent,
        "2026-10-22",
      ),
      "https://nxy.sicau.edu.cn/info/1269/101.htm": agricultureArticle(
        older,
        "2026-03-22",
      ),
    };
    const runner = scanner(pages, []);
    expect(
      await runner.scan({ sourceId: agriculture.id, phase: "fresh" }),
    ).toMatchObject({ status: "succeeded" });
    const afterFresh = await db.pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM ingestion_notices WHERE source_id=$1",
      [agriculture.id],
    );
    expect(afterFresh.rows[0].count).toBe(1);
    expect(
      await runner.scan({ sourceId: agriculture.id, phase: "backfill" }),
    ).toMatchObject({ status: "succeeded" });
    const dates = await db.pool.query<{ published: string }>(
      `SELECT v.article->>'publishedAt' AS published
         FROM ingestion_notices n
         JOIN ingestion_versions v ON v.id = n.latest_version
        WHERE n.source_id = $1
        ORDER BY published`,
      [agriculture.id],
    );
    expect(dates.rows.map((row) => row.published)).toEqual([
      "2026-03-22",
      "2026-10-22",
    ]);
  });
  it("管理学院列表无年份日期不截断分页，范围以正文日期为准", async () => {
    const recent = "2026年近期竞赛报名通知";
    const older = "2026年早期竞赛报名通知";
    const pages = {
      [management.listUrl]: managementPage(
        managementRow(200, recent, "10-29 22:19") +
          managementRow(201, older, "03-22 10:00"),
      ),
      "https://glxy.sicau.edu.cn/info/1076/200.htm": managementArticle(
        recent,
        "2026年10月29日",
      ),
      "https://glxy.sicau.edu.cn/info/1076/201.htm": managementArticle(
        older,
        "2026年03月22日",
      ),
    };
    await db.pool.query(
      "UPDATE ingestion_sources SET enabled=true WHERE id=$1",
      [management.id],
    );
    await db.pool.query(
      "UPDATE ingestion_channels SET enabled=true,verification_status='verified',activated_on='2026-10-31' WHERE source_id=$1",
      [management.id],
    );
    const runner = scanner(pages, []);
    expect(
      await runner.scan({ sourceId: management.id, phase: "fresh" }),
    ).toMatchObject({ status: "succeeded" });
    const afterFresh = await db.pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM ingestion_notices WHERE source_id=$1",
      [management.id],
    );
    expect(afterFresh.rows[0].count).toBe(1);
    expect(
      await runner.scan({ sourceId: management.id, phase: "backfill" }),
    ).toMatchObject({ status: "succeeded" });
    const dates = await db.pool.query<{ published: string }>(
      `SELECT v.article->>'publishedAt' AS published
         FROM ingestion_notices n
         JOIN ingestion_versions v ON v.id = n.latest_version
        WHERE n.source_id = $1
        ORDER BY published`,
      [management.id],
    );
    expect(dates.rows.map((row) => row.published)).toEqual([
      "2026-03-22",
      "2026-10-29",
    ]);
  });
  it("名单类通知只跳过该条，后续竞赛通知照常入库", async () => {
    const first = "2026年测试竞赛报名通知";
    const sensitive = "2026年测试竞赛结果通知";
    const awardList = "关于2025-2026学年度国家助学金拟评名单的公示";
    const last = "2026年第二次测试竞赛报名通知";
    const sensitiveArticle = (title: string, date: string) =>
      `<p class="burl">${title}</p><p class="time">${date}</p><div class="wenzan" id="vsb_content"><div class="v_news_content"><p>${title}</p><p>参赛对象：全校学生。</p><p>现将参赛学生名单公示如下：张三、李四、王五。</p></div></div>`;
    const pages = {
      [science.listUrl]: sciencePage(
        scienceRow(300, first, "2026年10月20日") +
          scienceRow(301, sensitive, "2026年10月21日") +
          scienceRow(302, awardList, "2026年10月21日") +
          scienceRow(303, last, "2026年10月22日"),
      ),
      "https://lixueyuan.sicau.edu.cn/info/1071/300.htm": scienceArticle(
        first,
        "2026-10-20",
      ),
      "https://lixueyuan.sicau.edu.cn/info/1071/301.htm": sensitiveArticle(
        sensitive,
        "2026-10-21",
      ),
      "https://lixueyuan.sicau.edu.cn/info/1071/303.htm": scienceArticle(
        last,
        "2026-10-22",
      ),
    };
    const result = await scanner(pages, []).scan({
      sourceId: science.id,
      phase: "fresh",
    });
    expect(result).toMatchObject({
      status: "succeeded",
      counts: { ignored: 2, new: 2, failed: 0 },
    });
    expect(result.errors).toEqual([
      expect.objectContaining({
        url: "https://lixueyuan.sicau.edu.cn/info/1071/301.htm",
        code: "applicant-list",
        kind: "skipped",
      }),
      expect.objectContaining({
        url: "https://lixueyuan.sicau.edu.cn/info/1071/302.htm",
        code: "applicant-list",
        kind: "skipped",
      }),
    ]);
    const stored = await db.pool.query<{ url: string }>(
      "SELECT url FROM ingestion_notices WHERE source_id=$1 ORDER BY url",
      [science.id],
    );
    expect(stored.rows.map((row) => row.url)).toEqual([
      "https://lixueyuan.sicau.edu.cn/info/1071/300.htm",
      "https://lixueyuan.sicau.edu.cn/info/1071/303.htm",
    ]);
  });

  it("食品学院关闭全局附件开关时内嵌PDF入库疑似待审并保留链接，支持旧任务重建", async () => {
    const previousAttachments = process.env.INGESTION_ATTACHMENTS_ENABLED;
    process.env.INGESTION_ATTACHMENTS_ENABLED = "false";
    try {
      await db.pool.query(
        "UPDATE ingestion_sources SET enabled=true WHERE id=$1",
        [foodScience.id],
      );
      await db.pool.query(
        "UPDATE ingestion_channels SET enabled=true,verification_status='verified',activated_on='2026-10-31' WHERE source_id=$1",
        [foodScience.id],
      );
      const pdfNoticeUrl = `https://${foodScience.host}/info/1021/152891.htm`;
      const competitionUrl = `https://${foodScience.host}/info/1021/152871.htm`;
      const foodList = (rows: string) =>
        `<div class="newlist1"><ul class="list">${rows}</ul></div><div class="pb_sys_common"><span class="p_pages"><span class="p_next_d p_fun_d">下页</span></span></div>`;
      const foodRow = (id: number, title: string, date: string) =>
        `<li><a href="../info/1021/${id}.htm" class="flex wl"><h3 class="l1 txt1">${title}</h3><span>${date}</span></a></li>`;
      const foodArticle = (title: string, contentHtml: string, extra = "") =>
        `<div class="article"><h2 class="tit">${title}</h2><p class="conttime"><span>发布时间：2026-10-29</span></p><div class="cont" id="vsb_content"><div class="v_news_content">${contentHtml}</div>${extra}</div></div>`;
      const pdfHtml = foodArticle(
        "食品质量与安全专业工程教育认证工作通知",
        '<p><script>showVsbpdfIframe("/__local/D/8C/D1/E082D7AD83D29BA3C6B1C18F797_51E5D4F7_178AD.pdf","100%","600");</script></p>',
        '<ul><li>附件【<a href="/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=2&wbfileid=42B76B57">附件1：工作指南.pdf</a>】</li></ul>',
      );
      const compTitle = "2026年食品安全与营养健康知识竞赛通知";
      const pages = {
        [foodScience.listUrl]: foodList(
          foodRow(
            152891,
            "食品质量与安全专业工程教育认证工作通知",
            "2026-10-29",
          ) + foodRow(152871, compTitle, "2026-10-29"),
        ),
        [pdfNoticeUrl]: pdfHtml,
        [competitionUrl]: foodArticle(compTitle, body(compTitle)),
      };
      const requests: string[] = [];
      const runner = scanner(pages, requests);

      const staleTaskId = "11111111-1111-4111-8111-111111111111";
      const v1Hash = channelFingerprint(foodScience, {
        ...foodScience.channels[0]!,
        version: "1",
      });
      await db.pool.query(
        "INSERT INTO ingestion_scan_tasks(id,source_id,channel_id,phase,from_date,to_date,config_hash,cursor,status) VALUES($1,$2,'default','fresh','2026-10-24','2026-10-31',$3,$4,'partial')",
        [
          staleTaskId,
          foodScience.id,
          v1Hash,
          JSON.stringify({
            pages: [],
            pending: [
              {
                url: competitionUrl,
                title: compTitle,
                publishedAt: "2026-10-29",
              },
              {
                url: pdfNoticeUrl,
                title: "食品质量与安全专业工程教育认证工作通知",
                publishedAt: "2026-10-29",
              },
            ],
            seen: [foodScience.listUrl],
          }),
        ],
      );

      expect(
        await runner.scan({ sourceId: foodScience.id, phase: "fresh" }),
      ).toMatchObject({
        status: "failed",
        errors: [expect.objectContaining({ code: "task-config-changed" })],
      });

      const rebuilt = await runner.scan({
        sourceId: foodScience.id,
        phase: "fresh",
        rebuildTaskId: staleTaskId,
      });
      expect(rebuilt).toMatchObject({
        status: "succeeded",
        counts: { new: 2, failed: 0 },
        cursor: { pending: [] },
      });
      expect(
        requests.some((u) => u.includes("download.jsp") || u.endsWith(".pdf")),
      ).toBe(false);
      expect(
        (
          await db.pool.query<{ status: string }>(
            "SELECT status FROM ingestion_scan_tasks WHERE id=$1",
            [staleTaskId],
          )
        ).rows[0].status,
      ).toBe("superseded");

      const candidates = (
        await db.pool.query<{
          url: string;
          classification: string;
          status: string;
          attachments: { url: string }[];
        }>(
          `SELECT n.url, c.classification, c.status, v.article->'attachments' AS attachments
             FROM ingestion_notices n
             JOIN ingestion_versions v ON v.id = n.latest_version
             JOIN ingestion_candidates c ON c.notice_id = n.id
            WHERE n.source_id = $1
            ORDER BY n.url`,
          [foodScience.id],
        )
      ).rows;
      expect(candidates).toHaveLength(2);
      expect(candidates[0]).toMatchObject({
        url: competitionUrl,
        classification: "definite",
        status: "pending",
      });
      expect(candidates[1]).toMatchObject({
        url: pdfNoticeUrl,
        classification: "suspected",
        status: "pending",
      });
      expect(candidates[1].attachments.map((a) => a.url)).toEqual(
        expect.arrayContaining([
          "https://spxy.sicau.edu.cn/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=2&wbfileid=42B76B57",
          "https://spxy.sicau.edu.cn/__local/D/8C/D1/E082D7AD83D29BA3C6B1C18F797_51E5D4F7_178AD.pdf",
        ]),
      );
      expect(
        (
          await db.pool.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM ingestion_attachments",
          )
        ).rows[0].count,
      ).toBe(0);
    } finally {
      if (previousAttachments === undefined)
        delete process.env.INGESTION_ATTACHMENTS_ENABLED;
      else process.env.INGESTION_ATTACHMENTS_ENABLED = previousAttachments;
    }
  });

  it("公共管理学院纯图公管大讲堂海报跳过不建候选，后续竞赛正常且预算截断可续跑", async () => {
    await db.pool.query(
      "UPDATE ingestion_sources SET enabled=true WHERE id = ANY($1)",
      [[foodScience.id, publicAdmin.id]],
    );
    await db.pool.query(
      "UPDATE ingestion_channels SET enabled=true,verification_status='verified',activated_on='2026-10-31' WHERE source_id = ANY($1)",
      [[foodScience.id, publicAdmin.id]],
    );
    const fpaList = (rows: string) =>
      `<ul>${rows}</ul><table><tr><td nowrap align="left"><div><span class="PrevDisabled">首页</span><a href="xsl/16.htm" class="Next">下页</a></div></td></tr></table>`;
    const fpaRow = (id: number, title: string, date: string) =>
      `<li id="line_u9_${id}"><span>${date}</span><a href="../../info/1074/${id}.htm" title="${title}">${title}</a></li>`;
    const fpaArticle = (title: string, contentHtml: string) =>
      `<div id="newsconttitle"><h1>${title}</h1><p>2026-10-29</p></div><form name="_newscontent_fromname"><div id="vsb_content"><div class="v_news_content">${contentHtml}</div></div></form>`;
    const posterUrl = `https://${publicAdmin.host}/info/1074/9440.htm`;
    const compUrl = `https://${publicAdmin.host}/info/1074/9400.htm`;
    const posterTitle = "公管大讲堂：新时代的土地经济学";
    const compTitle = "第二届公共管理案例挑战大赛决赛通知";
    const posterImg =
      '<p><img class="img_vsb_content" src="/__local/D/7A/04/1DE077AB97CF96C02406F60B484_64140804_DB707.jpg"></p>';

    const pages: Record<string, string> = {
      [publicAdmin.listUrl]: fpaList(
        fpaRow(9440, posterTitle, "2026-10-29") +
          fpaRow(9400, compTitle, "2026-10-29"),
      ),
      [posterUrl]: fpaArticle(posterTitle, posterImg),
      [compUrl]: fpaArticle(compTitle, body(compTitle)),
    };
    const requests: string[] = [];
    const runner = scanner(pages, requests);

    const first = await runner.scan({
      sourceId: publicAdmin.id,
      phase: "fresh",
    });
    expect(first).toMatchObject({
      status: "succeeded",
      counts: { ignored: 1, new: 1, failed: 0 },
      errors: [
        expect.objectContaining({
          url: posterUrl,
          kind: "skipped",
          code: "public-administration-academic-poster",
        }),
      ],
      cursor: { pending: [] },
    });
    expect(
      (
        await db.pool.query<{ url: string }>(
          "SELECT url FROM ingestion_notices WHERE source_id=$1 ORDER BY url",
          [publicAdmin.id],
        )
      ).rows.map((r) => r.url),
    ).toEqual([compUrl]);
    expect(
      (
        await db.pool.query<{
          failure_count: number;
          backoff_until: Date | null;
        }>(
          "SELECT failure_count, backoff_until FROM ingestion_channels WHERE source_id=$1 AND id='default'",
          [publicAdmin.id],
        )
      ).rows[0],
    ).toEqual({ failure_count: 0, backoff_until: null });

    // 清空后再测「预算耗尽后在同轮 Phase 2 续跑出后续竞赛（9400 / 152871 场景）」
    await db.pool.query(
      "TRUNCATE ingestion_notices, ingestion_runs, ingestion_scan_tasks, ingestion_rounds CASCADE",
    );
    const foodList = (rows: string) =>
      `<div class="newlist1"><ul class="list">${rows}</ul></div><div class="pb_sys_common"><span class="p_pages"><span class="p_next_d p_fun_d">下页</span></span></div>`;
    const foodRow = (id: number, title: string, date: string) =>
      `<li><a href="../info/1021/${id}.htm" class="flex wl"><h3 class="l1 txt1">${title}</h3><span>${date}</span></a></li>`;
    const foodArticle = (title: string, contentHtml: string) =>
      `<div class="article"><h2 class="tit">${title}</h2><p class="conttime"><span>发布时间：2026-10-29</span></p><div class="cont" id="vsb_content"><div class="v_news_content">${contentHtml}</div></div></div>`;

    const foodPdfUrl = `https://${foodScience.host}/info/1021/152891.htm`;
    const foodCompUrl = `https://${foodScience.host}/info/1021/152871.htm`;
    const foodCompTitle = "2026年食品安全与营养健康知识竞赛通知";
    pages[foodScience.listUrl] = foodList(
      foodRow(152891, "食品质量与安全专业工程教育认证工作通知", "2026-10-29") +
        foodRow(152871, foodCompTitle, "2026-10-29"),
    );
    pages[foodPdfUrl] = foodArticle(
      "食品质量与安全专业工程教育认证工作通知",
      '<p><script>showVsbpdfIframe("/__local/D/8C/D1/E082D7AD83D29BA3C6B1C18F797_51E5D4F7_178AD.pdf","100%","600");</script></p>',
    );
    pages[foodCompUrl] = foodArticle(foodCompTitle, body(foodCompTitle));

    const roundRunner = new ChannelRoundRunner(
      db.pool,
      runner,
      () => new Date(clock),
    );
    // 每片仅 3 次请求（robots + 列表 + 1 条详情），第二条竞赛（152871 / 9400）先触发 budget，随后在同轮 Phase 2 续跑入库。
    await roundRunner.run({
      requests: 30,
      sliceRequests: 3,
    });
    const roundRow = (
      await db.pool.query<{
        fresh_check_status: Record<string, { status: string }>;
      }>(
        "SELECT fresh_check_status FROM ingestion_rounds ORDER BY started_at DESC LIMIT 1",
      )
    ).rows[0];
    expect(roundRow.fresh_check_status["food-science/default"]?.status).toBe(
      "checked",
    );
    expect(
      roundRow.fresh_check_status["public-administration/default"]?.status,
    ).toBe("checked");

    const phase1BudgetRuns = (
      await db.pool.query<{
        source_id: string;
        errors: { kind?: string; url: string }[];
      }>(
        `SELECT DISTINCT ON (source_id) source_id, errors
           FROM ingestion_runs
          WHERE source_id = ANY($1)
          ORDER BY source_id, started_at ASC`,
        [[foodScience.id, publicAdmin.id]],
      )
    ).rows;
    expect(phase1BudgetRuns).toEqual([
      {
        source_id: foodScience.id,
        errors: [expect.objectContaining({ kind: "budget", url: foodCompUrl })],
      },
      {
        source_id: publicAdmin.id,
        errors: expect.arrayContaining([
          expect.objectContaining({
            kind: "skipped",
            code: "public-administration-academic-poster",
            url: posterUrl,
          }),
          expect.objectContaining({ kind: "budget", url: compUrl }),
        ]),
      },
    ]);

    const ingestedUrls = (
      await db.pool.query<{ url: string }>(
        "SELECT url FROM ingestion_notices WHERE source_id = ANY($1) ORDER BY url",
        [[foodScience.id, publicAdmin.id]],
      )
    ).rows.map((r) => r.url);
    expect(ingestedUrls).toEqual(
      expect.arrayContaining([compUrl, foodCompUrl, foodPdfUrl]),
    );
    expect(ingestedUrls).not.toContain(posterUrl);

    // 负向边界：公管学院纯图竞赛或空容器继续报 empty-article 并计入失败退避。
    for (const [badTitle, badBody] of [
      ["公管大讲堂：挑战杯竞赛专题", posterImg],
      [posterTitle, "<p><br></p>"],
    ] as const) {
      await db.pool.query(
        "UPDATE ingestion_channels SET failure_count=0,backoff_until=NULL WHERE source_id=$1",
        [publicAdmin.id],
      );
      await db.pool.query("TRUNCATE ingestion_scan_tasks CASCADE");
      const badUrl = `https://${publicAdmin.host}/info/1074/9441.htm`;
      const badPages = {
        [publicAdmin.listUrl]: fpaList(fpaRow(9441, badTitle, "2026-10-29")),
        [badUrl]: fpaArticle(badTitle, badBody),
      };
      expect(
        await scanner(badPages, []).scan({
          sourceId: publicAdmin.id,
          phase: "fresh",
        }),
      ).toMatchObject({
        status: "partial",
        counts: { ignored: 0, new: 0, failed: 1 },
        errors: [
          expect.objectContaining({ url: badUrl, code: "empty-article" }),
        ],
      });
      const channelState = (
        await db.pool.query<{
          failure_count: number;
          backoff_until: Date | null;
        }>(
          "SELECT failure_count, backoff_until FROM ingestion_channels WHERE source_id=$1 AND id='default'",
          [publicAdmin.id],
        )
      ).rows[0];
      expect(channelState.failure_count).toBe(1);
      expect(channelState.backoff_until).not.toBeNull();
    }
  });

  it("默认态仅对economics静态内嵌赛事PDF自动提取且download.jsp零命中，四开关组合与food-science零影响", async () => {
    const prevFull = process.env.INGESTION_ATTACHMENTS_ENABLED;
    const prevStatic = process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
    delete process.env.INGESTION_ATTACHMENTS_ENABLED;
    delete process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
    const samplePdf = (() => {
      const stream = "BT /F1 12 Tf 10 100 Td (Debate rules) Tj ET";
      const objs = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      ];
      let pdf = "%PDF-1.4\n";
      const offsets = [0];
      objs.forEach((o, i) => {
        offsets.push(Buffer.byteLength(pdf));
        pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
      });
      const xref = Buffer.byteLength(pdf);
      pdf += `xref\n0 6\n0000000000 65535 f \n${offsets
        .slice(1)
        .map((off) => String(off).padStart(10, "0") + " 00000 n \n")
        .join(
          "",
        )}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
      return Buffer.from(pdf);
    })();
    try {
      await db.pool.query(
        "UPDATE ingestion_sources SET enabled=true WHERE id=ANY($1)",
        [[economics.id, foodScience.id]],
      );
      await db.pool.query(
        "UPDATE ingestion_channels SET enabled=true,verification_status='verified',activated_on='2026-10-31' WHERE source_id=ANY($1)",
        [[economics.id, foodScience.id]],
      );
      const econList = (rows: string) =>
        `<ul>${rows}</ul><span class="p_pages"></span>`;
      const econRow = (id: number, title: string) =>
        `<li id="line_u9_${id}"><span>2026-10-29</span><a href="../../info/1074/${id}.htm" title="${title}">${title}</a></li>`;
      const econArticle = (title: string, pdfPath: string, extra = "") =>
        `<form name="_newscontent_fromname"><div><h1>${title}</h1><p>2026-10-29 作者：学院</p></div><div id="vsb_content"><div class="v_news_content"><script>showVsbpdfIframe("${pdfPath}","800","1000");</script></div></div>${extra}</form>`;
      const foodList = `<div class="newlist1"><ul class="list"><li><a href="../info/1021/152891.htm" class="flex wl"><h3 class="l1 txt1">食品质量与安全专业工程教育认证工作通知</h3><span>2026-10-29</span></a></li></ul></div><div class="pb_sys_common"><span class="p_pages"><span class="p_next_d p_fun_d">下页</span></span></div>`;
      const food152891Html = `<div class="article"><h2 class="tit">食品质量与安全专业工程教育认证工作通知</h2><p class="conttime"><span>发布时间：2026-10-29</span></p><div class="cont" id="vsb_content"><div class="v_news_content"><p><script>showVsbpdfIframe("/__local/D/8C/D1/E082D7AD83D29BA3C6B1C18F797_51E5D4F7_178AD.pdf","100%","600");</script></p></div></div></div>`;

      const pages: Record<string, string | Buffer> = {
        [economics.listUrl]: econList(
          econRow(25512, "关于举办经济学院2026年“经世致用”小班辩论赛的通知") +
            econRow(25012, "商业银行模拟经营对抗赛通知") +
            econRow(23832, "第二十届挑战杯预选赛通知") +
            econRow(24662, "关于2026年本科生奖学金评选的通知") +
            econRow(24882, "新生班团委选举通知"),
        ),
        [`https://${economics.host}/info/1074/25512.htm`]: econArticle(
          "关于举办经济学院2026年“经世致用”小班辩论赛的通知",
          "/__local/A/BB/CC/debate_25512.pdf",
          '<ul><li><a href="/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=1&wbfileid=1">报名附件.docx</a></li></ul>',
        ),
        [`https://${economics.host}/info/1074/25012.htm`]: econArticle(
          "商业银行模拟经营对抗赛通知",
          "/__local/A/BB/CC/bank_25012.pdf",
        ),
        [`https://${economics.host}/info/1074/23832.htm`]: econArticle(
          "第二十届挑战杯预选赛通知",
          "/__local/A/BB/CC/cup_23832.pdf",
        ),
        [`https://${economics.host}/info/1074/24662.htm`]: econArticle(
          "关于2026年本科生奖学金评选的通知",
          "/__local/A/BB/CC/scholarship_24662.pdf",
        ),
        [`https://${economics.host}/info/1074/24882.htm`]: econArticle(
          "新生班团委选举通知",
          "/__local/A/BB/CC/election_24882.pdf",
        ),
        [`https://${economics.host}/__local/A/BB/CC/debate_25512.pdf`]:
          samplePdf,
        [`https://${economics.host}/__local/A/BB/CC/bank_25012.pdf`]: samplePdf,
        [`https://${economics.host}/__local/A/BB/CC/cup_23832.pdf`]: samplePdf,
        [foodScience.listUrl]: foodList,
        [`https://${foodScience.host}/info/1021/152891.htm`]: food152891Html,
      };
      const requests: string[] = [];
      const econRunner = new IngestionRunner(
        db.pool,
        (s, l) =>
          new BoundedFetcher(
            s,
            l,
            async (target): Promise<HttpResponse> => {
              requests.push(target.toString());
              if (target.pathname === "/robots.txt")
                return { status: 404, headers: {}, body: new Uint8Array() };
              const payload = pages[target.toString()];
              if (!payload)
                return { status: 404, headers: {}, body: new Uint8Array() };
              return {
                status: 200,
                headers: {
                  "content-type": Buffer.isBuffer(payload)
                    ? "application/pdf"
                    : "text/html; charset=utf-8",
                },
                body: Buffer.isBuffer(payload) ? payload : Buffer.from(payload),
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
          segments: [{ kind: "page", index: 1, text: "辩论赛规则" }],
        }),
      );

      const econRes = await econRunner.scan({
        sourceId: economics.id,
        phase: "fresh",
      });
      expect(econRes).toMatchObject({
        status: "succeeded",
        counts: { new: 5, failed: 0 },
      });
      expect(requests.some((u) => u.includes("download.jsp"))).toBe(false);
      expect(requests).not.toContain(
        `https://${economics.host}/__local/A/BB/CC/scholarship_24662.pdf`,
      );
      expect(requests).not.toContain(
        `https://${economics.host}/__local/A/BB/CC/election_24882.pdf`,
      );
      const econAttachments = (
        await db.pool.query<{ canonical_url: string; state: string }>(
          "SELECT a.canonical_url, a.state FROM ingestion_attachments a JOIN ingestion_notices n ON n.id=a.notice_id WHERE n.source_id=$1 ORDER BY a.canonical_url",
          [economics.id],
        )
      ).rows;
      expect(econAttachments).toEqual([
        {
          canonical_url: `https://${economics.host}/__local/A/BB/CC/bank_25012.pdf`,
          state: "extracted",
        },
        {
          canonical_url: `https://${economics.host}/__local/A/BB/CC/cup_23832.pdf`,
          state: "extracted",
        },
        {
          canonical_url: `https://${economics.host}/__local/A/BB/CC/debate_25512.pdf`,
          state: "extracted",
        },
      ]);
      expect(
        (
          await db.pool.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM ingestion_network_windows",
          )
        ).rows[0].count,
      ).toBe(0);

      requests.length = 0;
      await econRunner.scan({ sourceId: foodScience.id, phase: "fresh" });
      expect(
        requests.some((u) => u.endsWith(".pdf") || u.includes("download.jsp")),
      ).toBe(false);
      expect(
        (
          await db.pool.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM ingestion_attachments a JOIN ingestion_notices n ON n.id=a.notice_id WHERE n.source_id=$1",
            [foodScience.id],
          )
        ).rows[0].count,
      ).toBe(0);

      // 显式关闭静态开关时，新增单条静态内嵌PDF通知不再注册或下载
      process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED = "false";
      const offUrl = `https://${economics.host}/info/1074/25513.htm`;
      pages[offUrl] = econArticle(
        "关于举办经济学院2026年辩论赛补充通知",
        "/__local/A/BB/CC/off_25513.pdf",
      );
      requests.length = 0;
      await econRunner.scan({ sourceId: economics.id, url: offUrl });
      expect(requests.some((u) => u.endsWith(".pdf"))).toBe(false);
      expect(
        (
          await db.pool.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM ingestion_attachments a JOIN ingestion_notices n ON n.id=a.notice_id WHERE n.url=$1",
            [offUrl],
          )
        ).rows[0].count,
      ).toBe(0);

      // 双关闭同样零下载；全量开启最高优先时恢复抓取（包括 download.jsp）
      process.env.INGESTION_ATTACHMENTS_ENABLED = "false";
      const bothOffUrl = `https://${economics.host}/info/1074/25514.htm`;
      pages[bothOffUrl] = econArticle(
        "关于举办经济学院2026年辩论赛再补充通知",
        "/__local/A/BB/CC/both_off_25514.pdf",
      );
      requests.length = 0;
      await econRunner.scan({ sourceId: economics.id, url: bothOffUrl });
      expect(requests.some((u) => u.endsWith(".pdf"))).toBe(false);

      process.env.INGESTION_ATTACHMENTS_ENABLED = "true";
      pages[`https://${economics.host}/__local/A/BB/CC/both_off_25514.pdf`] =
        samplePdf;
      requests.length = 0;
      await econRunner.scan({ sourceId: economics.id, url: bothOffUrl });
      expect(requests).toContain(
        `https://${economics.host}/__local/A/BB/CC/both_off_25514.pdf`,
      );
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
