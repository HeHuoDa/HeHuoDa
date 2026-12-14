import {
  BoundedFetcher,
  sources,
  sourceById,
  type HttpResponse,
  extractArticle,
  parseCandidate,
  AttachmentParseError,
} from "@hehuoda/sicau-connectors/notices";
import {
  persistArticle,
  initializeSources,
  configureSource,
} from "../src/ingestion/store.js";
import {
  AttachmentRunner,
  checkNoticeAttachments,
} from "../src/ingestion/attachment-runner.js";
import { testDatabase } from "./competition-fixture.js";
import { informationArticle } from "./notice-fixtures.js";
import { IngestionRunner } from "../src/ingestion/runner.js";
import { exportReview } from "../src/ingestion/review.js";
import { scheduledWindow } from "../src/ingestion/schedule-window.js";
import {
  listAttachments,
  listAttachmentVersions,
} from "../src/ingestion/attachment-store.js";

describe("HTML 未变时的附件复查", () => {
  let db: Awaited<ReturnType<typeof testDatabase>>;
  const previous = process.env.INGESTION_ATTACHMENTS_ENABLED;
  beforeAll(async () => {
    db = await testDatabase();
    await initializeSources(db.pool);
    process.env.INGESTION_ATTACHMENTS_ENABLED = "true";
  });
  afterAll(async () => {
    if (previous === undefined)
      delete process.env.INGESTION_ATTACHMENTS_ENABLED;
    else process.env.INGESTION_ATTACHMENTS_ENABLED = previous;
    await db?.close();
  });
  it("重复规范URL的任一标题指向名单时禁止下载", async () => {
    const source = sources[0],
      url = `https://${source.host}/info/1043/345.htm`,
      fileUrl = `https://${source.host}/system/_content/download.jsp?id=7`;
    const article = extractArticle(informationArticle, url, source);
    article.attachments = [
      { url: fileUrl + "&utm_source=first", title: "报名名单.xlsx" },
      { url: fileUrl, title: "竞赛规则附件.pdf" },
    ];
    const saved = await persistArticle(
      db.pool,
      source,
      url,
      {
        status: 200,
        headers: {},
        body: Buffer.from(informationArticle),
        url,
        html: informationArticle,
      },
      article,
      parseCandidate(article, url, []),
    );
    let downloads = 0,
      time = 0;
    const fetcher = new BoundedFetcher(
      source,
      undefined,
      async (target) => {
        if (target.pathname !== "/robots.txt") downloads++;
        return {
          status: target.pathname === "/robots.txt" ? 404 : 200,
          headers: { "content-type": "application/pdf" },
          body: Buffer.from("%PDF-test"),
        };
      },
      () => time,
      async (ms) => {
        time += ms;
      },
    );
    await fetcher.checkRobots();
    await checkNoticeAttachments(
      db.pool,
      fetcher,
      saved.noticeId,
      async (_bytes, mediaType) => ({
        mediaType,
        extractorVersion: "test/1",
        status: "extracted",
        segments: [{ kind: "page", index: 1, text: "规则" }],
      }),
    );
    expect(downloads).toBe(0);
    expect((await listAttachments(db.pool, saved.noticeId))[0].state).toBe(
      "blocked",
    );
  });
  it("304仍获取附件同URL的新字节，保留旧版本并递增审核基线", async () => {
    const source = sources[0];
    const noticeUrl = `https://${source.host}/info/1043/100.htm`;
    let round = 0,
      time = 0;
    const requests: string[] = [];
    const runner = new IngestionRunner(
      db.pool,
      (s, l) =>
        new BoundedFetcher(
          s,
          l,
          async (url): Promise<HttpResponse> => {
            requests.push(url.pathname);
            if (url.pathname === "/robots.txt")
              return { status: 404, headers: {}, body: new Uint8Array() };
            if (url.pathname.endsWith("download.jsp"))
              return {
                status: 200,
                headers: { "content-type": "application/pdf" },
                body: Buffer.from(`%PDF-1.7\nfixture-${round}`),
              };
            return {
              status: round ? 304 : 200,
              headers: { etag: "same-html" },
              body: round
                ? new Uint8Array()
                : Buffer.from(
                    informationArticle.replace(
                      "owner=1",
                      "owner=1&utm_source=test",
                    ),
                  ),
            };
          },
          () => time,
          async (ms) => {
            time += ms;
          },
        ),
      () => new Date("2026-10-28T10:00:00Z"),
      async (_bytes, mediaType) => ({
        mediaType,
        extractorVersion: "test-process/1",
        status: "extracted",
        segments: [
          { kind: "page", index: 1, text: round ? "规则二" : "规则一" },
        ],
      }),
    );
    await runner.scan({ sourceId: source.id, url: noticeUrl });
    const notice = (
      await db.pool.query("SELECT id FROM ingestion_notices WHERE url=$1", [
        noticeUrl,
      ])
    ).rows[0];
    const attachment = (await listAttachments(db.pool, notice.id))[0];
    expect(await listAttachments(db.pool, notice.id)).toHaveLength(1);
    const candidate = (
      await db.pool.query(
        "SELECT id FROM ingestion_candidates WHERE notice_id=$1",
        [notice.id],
      )
    ).rows[0];
    const oldReview = await exportReview(db.pool, candidate.id);
    round++;
    await runner.scan({ sourceId: source.id, url: noticeUrl });
    const review = await exportReview(db.pool, candidate.id);
    expect(review.sourceVersion).toBe(oldReview.sourceVersion);
    expect(review.candidateRevision).toBeGreaterThan(
      oldReview.candidateRevision,
    );
    expect(await listAttachmentVersions(db.pool, attachment.id)).toHaveLength(
      2,
    );
    expect(
      requests.filter((path) => path.endsWith("download.jsp")),
    ).toHaveLength(2);
  });

  it("静态模式三路下载前冻结旧批准、拒绝DOCX/302跳JSP、sandbox-unavailable不每日重抓、多PDF小片收敛与recheck独立日窗", async () => {
    const prevFull = process.env.INGESTION_ATTACHMENTS_ENABLED;
    const prevStatic = process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
    delete process.env.INGESTION_ATTACHMENTS_ENABLED;
    delete process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
    const economics = sourceById("economics");
    const econUrl = (id: number) =>
      `https://${economics.host}/info/1074/${id}.htm`;
    const econHtml = (title: string, pdfPaths: string[], extra = "") =>
      `<form name="_newscontent_fromname"><div><h1>${title}</h1><p>2026-10-28</p></div><div id="vsb_content"><div class="v_news_content">${pdfPaths.map((p) => `<script>showVsbpdfIframe("${p}","800","1000");</script>`).join("")}</div></div>${extra}</form>`;
    let time = 0;

    try {
      await db.pool.query(
        "TRUNCATE ingestion_sources, ingestion_network_windows CASCADE",
      );
      await initializeSources(db.pool);
      await db.pool.query(
        "UPDATE ingestion_sources SET enabled=true WHERE id=$1",
        [economics.id],
      );
      await db.pool.query(
        "UPDATE ingestion_channels SET enabled=true,verification_status='verified',activated_on='2026-10-28' WHERE source_id=$1",
        [economics.id],
      );

      // 1. 同hash与304路径在预算耗尽前注册缺失静态PDF并立即冻结旧批准
      for (const mode of ["same-hash", "304"] as const) {
        const noticeUrl = econUrl(mode === "same-hash" ? 301 : 302);
        const html = econHtml("小班辩论赛通知", [
          "/__local/A/BB/CC/freeze.pdf",
        ]);
        const art = extractArticle(html, noticeUrl, economics);
        process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED = "false";
        const saved = await persistArticle(
          db.pool,
          economics,
          noticeUrl,
          {
            status: 200,
            headers: { etag: '"v1"' },
            body: Buffer.from(html),
            html,
            url: noticeUrl,
          },
          art,
          parseCandidate(art, noticeUrl, []),
          "default",
        );
        await db.pool.query(
          "UPDATE ingestion_candidates SET status='approved',approved_file='{\"frozen\":true}'::jsonb WHERE id=$1",
          [saved.candidateId],
        );
        delete process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;

        if (mode === "same-hash") {
          await persistArticle(
            db.pool,
            economics,
            noticeUrl,
            {
              status: 200,
              headers: { etag: '"v1"' },
              body: Buffer.from(html),
              html,
              url: noticeUrl,
            },
            art,
            parseCandidate(art, noticeUrl, []),
            "default",
          );
        } else {
          // 预览模式只读，不注册也不撤销批准
          const previewRunner = new IngestionRunner(
            db.pool,
            (s, l) =>
              new BoundedFetcher(
                s,
                l,
                async (u): Promise<HttpResponse> => {
                  if (u.pathname === "/robots.txt")
                    return { status: 404, headers: {}, body: new Uint8Array() };
                  return {
                    status: 304,
                    headers: { etag: '"v1"' },
                    body: new Uint8Array(),
                  };
                },
                () => time,
                async (ms) => {
                  time += ms;
                },
              ),
            () => new Date("2026-10-28T10:00:00Z"),
          );
          await previewRunner.scan({
            sourceId: economics.id,
            url: noticeUrl,
            preview: true,
          });
          expect(
            (
              await db.pool.query<{ status: string }>(
                "SELECT status FROM ingestion_candidates WHERE id=$1",
                [saved.candidateId],
              )
            ).rows[0]!.status,
          ).toBe("approved");

          // 仅2次请求（robots + 304），下载PDF前耗尽预算，仍必须先注册pending并撤批
          await configureSource(db.pool, economics, true, { requests: 2 });
          const budgetRunner = new IngestionRunner(
            db.pool,
            (s, l) =>
              new BoundedFetcher(
                s,
                l,
                async (u): Promise<HttpResponse> => {
                  if (u.pathname === "/robots.txt")
                    return { status: 404, headers: {}, body: new Uint8Array() };
                  return {
                    status: 304,
                    headers: { etag: '"v1"' },
                    body: new Uint8Array(),
                  };
                },
                () => time,
                async (ms) => {
                  time += ms;
                },
              ),
            () => new Date("2026-10-28T10:00:00Z"),
          );
          const scanRes = await budgetRunner.scan({
            sourceId: economics.id,
            url: noticeUrl,
          });
          expect(scanRes.status).toBe("partial");
          await configureSource(db.pool, economics, true, { requests: 80 });
        }
        expect(
          (
            await db.pool.query<{ evidence_state: string }>(
              "SELECT evidence_state FROM ingestion_notices WHERE id=$1",
              [saved.noticeId],
            )
          ).rows[0]!.evidence_state,
        ).toBe("review-required");
        expect(
          (
            await db.pool.query<{ status: string; approved_file: unknown }>(
              "SELECT status, approved_file FROM ingestion_candidates WHERE id=$1",
              [saved.candidateId],
            )
          ).rows[0],
        ).toEqual({ status: "pending", approved_file: null });
        expect(await listAttachments(db.pool, saved.noticeId)).toHaveLength(1);
      }

      // 2. 伪PDF（DOCX签名字节）不入沙箱，302跳download.jsp零命中
      const fakePdfUrl = econUrl(303);
      const fakeNoticeHtml = econHtml("商业银行模拟经营对抗赛通知", [
        "/__local/A/BB/CC/docx_fake.pdf",
        "/__local/A/BB/CC/redirect_jsp.pdf",
      ]);
      let parserCalls = 0;
      const transportUrls: string[] = [];
      const docxBytes = Buffer.from([
        0x50,
        0x4b,
        0x03,
        0x04,
        ...Buffer.from("dummy"),
      ]);
      const fakeRunner = new IngestionRunner(
        db.pool,
        (s, l) =>
          new BoundedFetcher(
            s,
            l,
            async (u): Promise<HttpResponse> => {
              transportUrls.push(u.toString());
              if (u.pathname === "/robots.txt")
                return { status: 404, headers: {}, body: new Uint8Array() };
              if (u.pathname.endsWith("docx_fake.pdf"))
                return {
                  status: 200,
                  headers: { "content-type": "application/pdf" },
                  body: docxBytes,
                };
              if (u.pathname.endsWith("redirect_jsp.pdf"))
                return {
                  status: 302,
                  headers: {
                    location: `https://${economics.host}/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=1`,
                  },
                  body: new Uint8Array(),
                };
              return {
                status: 200,
                headers: { "content-type": "text/html" },
                body: Buffer.from(fakeNoticeHtml),
              };
            },
            () => time,
            async (ms) => {
              time += ms;
            },
          ),
        () => new Date("2026-10-28T10:00:00Z"),
        async (bytes, mediaType) => {
          parserCalls++;
          return {
            mediaType,
            extractorVersion: "test/1",
            status: "extracted",
            segments: [],
          };
        },
      );
      await fakeRunner.scan({ sourceId: economics.id, url: fakePdfUrl });
      expect(parserCalls).toBe(0);
      expect(transportUrls.some((u) => u.includes("download.jsp"))).toBe(false);

      // 3. sandbox-unavailable 写当版终端状态，同日fresh跳过且不递增修订；V2触发重新核验
      const sbUrl = econUrl(304);
      let sbHtml = econHtml("第二十届挑战杯预选赛通知", [
        "/__local/A/BB/CC/sb_fail.pdf",
      ]);
      const sbList = `<ul><li id="line_u9_304"><span>2026-10-28</span><a href="../../info/1074/304.htm">第二十届挑战杯预选赛通知</a></li></ul><span class="p_pages"></span>`;
      const sbReqs: string[] = [];
      let failSandbox = true;
      const sbRunner = new IngestionRunner(
        db.pool,
        (s, l) =>
          new BoundedFetcher(
            s,
            l,
            async (u): Promise<HttpResponse> => {
              sbReqs.push(u.toString());
              if (u.pathname === "/robots.txt")
                return { status: 404, headers: {}, body: new Uint8Array() };
              if (u.pathname.endsWith("sb_fail.pdf"))
                return {
                  status: 200,
                  headers: { "content-type": "application/pdf" },
                  body: Buffer.from("%PDF-1.7\nsb"),
                };
              return {
                status: 200,
                headers: { "content-type": "text/html" },
                body: Buffer.from(
                  u.toString() === economics.listUrl ? sbList : sbHtml,
                ),
              };
            },
            () => time,
            async (ms) => {
              time += ms;
            },
          ),
        () => new Date("2026-10-28T10:00:00Z"),
        async (_bytes, mediaType) => {
          if (failSandbox)
            throw new AttachmentParseError("sandbox-unavailable", "沙箱不可用");
          return {
            mediaType,
            extractorVersion: "test/1",
            status: "extracted",
            segments: [{ kind: "page", index: 1, text: "已恢复" }],
          };
        },
      );
      await sbRunner.scan({ sourceId: economics.id, phase: "fresh" });
      const sbNotice = (
        await db.pool.query<{ id: string; evidence_revision: number }>(
          "SELECT id, evidence_revision FROM ingestion_notices WHERE url=$1",
          [sbUrl],
        )
      ).rows[0]!;
      const sbAtt = (
        await db.pool.query<{
          id: string;
          state: string;
          error_code: string;
          latest_version: string | null;
        }>(
          "SELECT id, state, error_code, latest_version FROM ingestion_attachments WHERE notice_id=$1",
          [sbNotice.id],
        )
      ).rows[0]!;
      expect(sbAtt).toMatchObject({
        state: "needs-review",
        error_code: "sandbox-unavailable",
        latest_version: null,
      });

      sbReqs.length = 0;
      await sbRunner.scan({ sourceId: economics.id, phase: "fresh" });
      expect(sbReqs.some((u) => u.endsWith("sb_fail.pdf") || u === sbUrl)).toBe(
        false,
      );
      expect(
        (
          await db.pool.query<{ evidence_revision: number }>(
            "SELECT evidence_revision FROM ingestion_notices WHERE id=$1",
            [sbNotice.id],
          )
        ).rows[0]!.evidence_revision,
      ).toBe(sbNotice.evidence_revision);

      // V2 变更后恢复抓取并转为 extracted
      failSandbox = false;
      sbHtml = econHtml("第二十届挑战杯预选赛补充通知", [
        "/__local/A/BB/CC/sb_fail.pdf",
      ]);
      await sbRunner.scan({ sourceId: economics.id, url: sbUrl });
      expect(
        (
          await db.pool.query<{ state: string }>(
            "SELECT state FROM ingestion_attachments WHERE id=$1",
            [sbAtt.id],
          )
        ).rows[0]!.state,
      ).toBe("extracted");

      // 4. 同篇2个PDF在3请求小片下收敛完成，不无限重抓第一个
      const multiUrl = econUrl(305);
      const multiHtml = econHtml("小班辩论赛通知", [
        "/__local/A/BB/CC/multi_1.pdf",
        "/__local/A/BB/CC/multi_2.pdf",
      ]);
      const multiReqs: string[] = [];
      const multiRunner = new IngestionRunner(
        db.pool,
        (s, l) =>
          new BoundedFetcher(
            s,
            l,
            async (u): Promise<HttpResponse> => {
              multiReqs.push(u.toString());
              if (u.pathname === "/robots.txt")
                return { status: 404, headers: {}, body: new Uint8Array() };
              if (u.pathname.endsWith(".pdf"))
                return {
                  status: 200,
                  headers: { "content-type": "application/pdf" },
                  body: Buffer.from("%PDF-1.7\nok"),
                };
              return {
                status: 200,
                headers: { "content-type": "text/html" },
                body: Buffer.from(multiHtml),
              };
            },
            () => time,
            async (ms) => {
              time += ms;
            },
          ),
        () => new Date("2026-10-28T10:00:00Z"),
        async (_bytes, mediaType) => ({
          mediaType,
          extractorVersion: "test/1",
          status: "extracted",
          segments: [{ kind: "page", index: 1, text: "规则" }],
        }),
      );
      await configureSource(db.pool, economics, true, { requests: 3 });
      const slice1 = await multiRunner.scan({
        sourceId: economics.id,
        url: multiUrl,
      });
      expect(slice1.status).toBe("partial");
      const slice2 = await multiRunner.scan({
        sourceId: economics.id,
        url: multiUrl,
      });
      expect(slice2.status).toBe("succeeded");
      expect(multiReqs.filter((u) => u.endsWith("multi_1.pdf"))).toHaveLength(
        1,
      );
      expect(multiReqs.filter((u) => u.endsWith("multi_2.pdf"))).toHaveLength(
        1,
      );

      // 5. AttachmentRunner.recheck 在静态模式不读扣200日窗，且在robots前拒绝download.jsp
      await configureSource(db.pool, economics, true, { requests: 80 });
      const { dueAt } = scheduledWindow(new Date("2026-10-28T10:00:00Z"));
      await db.pool.query(
        "INSERT INTO ingestion_network_windows(due_at,requests) VALUES($1,200) ON CONFLICT(due_at) DO UPDATE SET requests=200",
        [dueAt],
      );
      const multi1Row = (
        await db.pool.query<{ id: string }>(
          "SELECT id FROM ingestion_attachments WHERE canonical_url=$1",
          [`https://${economics.host}/__local/A/BB/CC/multi_1.pdf`],
        )
      ).rows[0]!;
      const recheckReqs: string[] = [];
      const attachmentRunner = new AttachmentRunner(
        db.pool,
        async (_bytes, mediaType) => ({
          mediaType,
          extractorVersion: "test/1",
          status: "extracted",
          segments: [{ kind: "page", index: 1, text: "重查新规则" }],
        }),
        (s, l) =>
          new BoundedFetcher(
            s,
            l,
            async (u): Promise<HttpResponse> => {
              recheckReqs.push(u.toString());
              if (u.pathname === "/robots.txt")
                return { status: 404, headers: {}, body: new Uint8Array() };
              return {
                status: 200,
                headers: { "content-type": "application/pdf" },
                body: Buffer.from("%PDF-1.7\nrechecked"),
              };
            },
            () => time,
            async (ms) => {
              time += ms;
            },
          ),
      );
      const rechecked = await attachmentRunner.recheck(multi1Row.id);
      expect(rechecked.attachmentId).toBe(multi1Row.id);
      expect(recheckReqs).toContain(
        `https://${economics.host}/__local/A/BB/CC/multi_1.pdf`,
      );

      // 插入一条历史 download.jsp 附件行，验证 recheck 在 checkRobots 前即拒绝且 0 robots 请求
      const jspAttId = (
        await db.pool.query<{ id: string }>(
          `INSERT INTO ingestion_attachments(id,notice_id,canonical_url,discovered_version,state)
           VALUES(gen_random_uuid(),$1,$2,(SELECT latest_version FROM ingestion_notices WHERE id=$1),'stale') RETURNING id`,
          [
            sbNotice.id,
            `https://${economics.host}/system/_content/download.jsp?id=99`,
          ],
        )
      ).rows[0]!.id;
      recheckReqs.length = 0;
      await expect(attachmentRunner.recheck(jspAttId)).rejects.toThrow(
        "静态内嵌赛事 PDF",
      );
      expect(recheckReqs).toEqual([]);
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
