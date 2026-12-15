import { sourceById } from "@hehuoda/sicau-connectors/notices";
import { dateRange } from "./runner.js";
import {
  TRANSIENT_ATTACHMENT_ERROR_CODE,
  assertAttachmentRecheckAllowed,
  attachmentFetchMode,
  isAttachmentAutoFetchItem,
  isAttachmentItemUnfinished,
  isRecoverableStaleAttachment,
  resolveArticleAttachmentPlan,
  shouldProcessAttachmentPlanItem,
  usesSharedAttachmentWindow,
} from "./attachment-store.js";

describe("扫描日期配置", () => {
  it("默认近90天按北京时间计算", () =>
    expect(
      dateRange(
        { sourceId: "life-sciences" },
        new Date("2026-10-10T23:00:00Z"),
      ),
    ).toEqual({ from: "2026-07-14", to: "2026-10-11" }));
  it.each([
    ["2026-02-30", "2026-10-11"],
    ["2026-10-12", "2026-10-11"],
    ["2024-10-01", "2026-10-11"],
  ])("无效或超范围日期拒绝", (from, to) =>
    expect(() => dateRange({ sourceId: "life-sciences", from, to })).toThrow(),
  );
});

describe("附件自动抓取模式单一真源策略", () => {
  const economics = sourceById("economics");
  const foodScience = sourceById("food-science");
  const prevFull = process.env.INGESTION_ATTACHMENTS_ENABLED;
  const prevStatic = process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;

  afterEach(() => {
    if (prevFull === undefined)
      delete process.env.INGESTION_ATTACHMENTS_ENABLED;
    else process.env.INGESTION_ATTACHMENTS_ENABLED = prevFull;
    if (prevStatic === undefined)
      delete process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
    else process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED = prevStatic;
  });

  it("四种环境开关组合与首期仅economics语义一致", () => {
    delete process.env.INGESTION_ATTACHMENTS_ENABLED;
    delete process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
    expect(attachmentFetchMode(economics)).toBe("static-embedded-pdf");
    expect(attachmentFetchMode(foodScience)).toBe("off");
    expect(usesSharedAttachmentWindow()).toBe(false);

    process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED = "false";
    expect(attachmentFetchMode(economics)).toBe("off");
    expect(usesSharedAttachmentWindow()).toBe(false);

    process.env.INGESTION_ATTACHMENTS_ENABLED = "false";
    expect(attachmentFetchMode(economics)).toBe("off");
    expect(usesSharedAttachmentWindow()).toBe(false);

    process.env.INGESTION_ATTACHMENTS_ENABLED = "true";
    expect(attachmentFetchMode(economics)).toBe("full");
    expect(attachmentFetchMode(foodScience)).toBe("full");
    expect(usesSharedAttachmentWindow()).toBe(true);
  });

  it("resolveArticleAttachmentPlan 严格区分内嵌标记，拒绝历史快照或锚点伪造内嵌", () => {
    delete process.env.INGESTION_ATTACHMENTS_ENABLED;
    delete process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
    const staticPdf = `https://${economics.host}/__local/A/BB/CC/rules.pdf`;
    const anchorPdf = `https://${economics.host}/__local/A/BB/CC/anchor_only.pdf`;
    const jspUrl = `https://${economics.host}/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=1`;
    const removedUrl = `https://${economics.host}/__local/A/BB/CC/removed.pdf`;
    const plan = resolveArticleAttachmentPlan(
      {
        paragraphs: [],
        attachments: [
          { title: "小班辩论赛通知", url: staticPdf, embedded: true },
          { title: "小班辩论赛通知", url: anchorPdf },
          { title: "小班辩论赛通知", url: jspUrl },
          {
            title: "奖学金评选通知",
            url: `https://${economics.host}/__local/A/BB/CC/manual.pdf`,
            embedded: true,
          },
        ],
      },
      [removedUrl],
    );
    expect(plan).toEqual([
      {
        url: staticPdf,
        title: "小班辩论赛通知",
        embedded: true,
        eligibility: "eligible",
      },
      {
        url: anchorPdf,
        title: "小班辩论赛通知",
        embedded: false,
        eligibility: "manual",
      },
      {
        url: jspUrl,
        title: "小班辩论赛通知",
        embedded: false,
        eligibility: "manual",
      },
      {
        url: `https://${economics.host}/__local/A/BB/CC/manual.pdf`,
        title: "奖学金评选通知",
        embedded: true,
        eligibility: "manual",
      },
      {
        url: removedUrl,
        title: "赛事规则附件",
        embedded: false,
        eligibility: "manual",
      },
    ]);
    expect(
      plan.map((item) => isAttachmentAutoFetchItem(economics, item)),
    ).toEqual([true, false, false, false, false]);
  });

  it("静态模式共享判定覆盖 blocked 恢复、recheck 拦截与瞬态错误未完成义务", () => {
    delete process.env.INGESTION_ATTACHMENTS_ENABLED;
    delete process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
    const blockedUrl = `https://${economics.host}/__local/A/BB/CC/blocked.pdf`;
    const blockedArticle = {
      paragraphs: [],
      attachments: [
        { title: "小班辩论赛通知", url: blockedUrl, embedded: true },
        { title: "报名名单.pdf", url: blockedUrl },
      ],
    };
    const [blockedItem] = resolveArticleAttachmentPlan(blockedArticle);
    expect(blockedItem!.eligibility).toBe("blocked");
    expect(
      shouldProcessAttachmentPlanItem(economics, blockedItem!, false),
    ).toBe(false);
    expect(shouldProcessAttachmentPlanItem(economics, blockedItem!, true)).toBe(
      true,
    );
    expect(
      isRecoverableStaleAttachment(economics, blockedUrl, blockedArticle),
    ).toBe(true);
    expect(() =>
      assertAttachmentRecheckAllowed(economics, blockedUrl, blockedArticle),
    ).toThrow("静态内嵌赛事 PDF");

    expect(
      isAttachmentItemUnfinished(
        {
          status: "extracted",
          latestAttachmentVersionId: "att-v1",
          errorCode: null,
          lastCheckedAt: new Date("2026-10-28T00:00:00Z"),
          discoveredVersion: "v1",
          latestNoticeVersion: "v1",
        },
        "v2",
        "blocked",
      ),
    ).toBe(true);
    expect(
      isAttachmentItemUnfinished(
        {
          status: "blocked",
          latestAttachmentVersionId: "att-v1",
          errorCode: "applicant-list",
          lastCheckedAt: new Date("2026-10-28T00:00:00Z"),
          discoveredVersion: "v2",
          latestNoticeVersion: "v1",
        },
        "v2",
        "blocked",
      ),
    ).toBe(false);
    expect(
      isAttachmentItemUnfinished(
        {
          status: "needs-review",
          latestAttachmentVersionId: null,
          errorCode: TRANSIENT_ATTACHMENT_ERROR_CODE,
          lastCheckedAt: new Date("2026-10-28T00:00:00Z"),
          discoveredVersion: "v2",
          latestNoticeVersion: null,
        },
        "v2",
        "eligible",
      ),
    ).toBe(true);
    expect(
      isAttachmentItemUnfinished(
        {
          status: "needs-review",
          latestAttachmentVersionId: null,
          errorCode: "sandbox-unavailable",
          lastCheckedAt: new Date("2026-10-28T00:00:00Z"),
          discoveredVersion: "v2",
          latestNoticeVersion: null,
        },
        "v2",
        "eligible",
      ),
    ).toBe(false);
  });
});
