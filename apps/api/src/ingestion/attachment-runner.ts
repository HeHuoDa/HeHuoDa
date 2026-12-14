import type { Pool } from "pg";
import {
  BoundedFetcher,
  defaultLimits,
  sourceById,
  normalizeAttachmentUrl,
  normalizeStaticEmbeddedPdfUrl,
  classifyAttachment,
  attachmentExtractorVersion,
  AttachmentParseError,
  decodeHtml,
  type Article,
  type AttachmentMediaType,
  type HttpLimits,
} from "@hehuoda/sicau-connectors/notices";
import { parseAttachmentIsolated } from "./attachment-parser.js";
import { reserveAttachmentNetworkRequest } from "./attachment-budget.js";
import {
  persistAttachment,
  readAttachmentPlan,
  markAttachmentNeedsReview,
  readAttachmentVersionForReparse,
  persistAttachmentReparseRevision,
  resolveArticleAttachmentPlan,
  attachmentFetchMode,
  usesSharedAttachmentWindow,
  isAttachmentAutoFetchItem,
  assertAttachmentRecheckAllowed,
  type AttachmentPlanRow,
} from "./attachment-store.js";
import type { IsolatedAttachmentResult } from "./attachment-parser.js";

type AttachmentParser = (
  bytes: Uint8Array,
  mediaType: AttachmentMediaType,
  options?: { signal?: AbortSignal },
) => Promise<IsolatedAttachmentResult>;

function isAttachmentItemUnfinished(
  existing: AttachmentPlanRow | undefined,
  latestVersion: string,
): boolean {
  if (!existing) return true;
  if (existing.status === "pending" || existing.status === "stale") return true;
  if (existing.status === "blocked")
    return existing.latestAttachmentVersionId
      ? existing.latestNoticeVersion !== latestVersion
      : existing.discoveredVersion !== latestVersion;
  if (existing.status === "needs-review")
    return (
      existing.errorCode === "attachment-verification-required" ||
      existing.lastCheckedAt === null ||
      (existing.discoveredVersion !== latestVersion &&
        existing.latestNoticeVersion !== latestVersion)
    );
  return !existing.latestAttachmentVersionId;
}

/** Called only while the scanner owns the global network lock and shared fetcher. */
export async function checkNoticeAttachments(
  pool: Pool,
  fetcher: BoundedFetcher,
  noticeId: string,
  parse = parseAttachmentIsolated,
  onlyUrl?: string,
) {
  const mode = attachmentFetchMode(fetcher.source);
  if (mode === "off") return;
  const row = (
    await pool.query(
      "SELECT n.latest_version,v.article FROM ingestion_notices n JOIN ingestion_versions v ON v.id=n.latest_version WHERE n.id=$1",
      [noticeId],
    )
  ).rows[0];
  if (!row) throw new Error("附件来源通知不存在");
  const article = row.article as Article;
  const known = await readAttachmentPlan(pool, { noticeId, limit: 1000 });
  const knownByUrl = new Map(known.map((a) => [a.url, a]));
  const plan = resolveArticleAttachmentPlan(
    article,
    mode === "full" ? known.map((a) => a.url) : [],
  );
  const candidates = plan.filter((item) => {
    if (onlyUrl && item.url !== onlyUrl) return false;
    if (mode === "full") return true;
    if (item.eligibility === "blocked") return knownByUrl.has(item.url);
    return isAttachmentAutoFetchItem(fetcher.source, item);
  });
  const hasUnfinished =
    !onlyUrl &&
    candidates.some((item) =>
      isAttachmentItemUnfinished(knownByUrl.get(item.url), row.latest_version),
    );
  const ordered = hasUnfinished
    ? candidates.filter((item) =>
        isAttachmentItemUnfinished(
          knownByUrl.get(item.url),
          row.latest_version,
        ),
      )
    : candidates;
  for (const { url, eligibility } of ordered) {
    // No remote bytes or personal list summaries are retained on a denied title/context.
    if (eligibility !== "eligible") {
      const existing = knownByUrl.get(url);
      if (existing)
        await markAttachmentNeedsReview(
          pool,
          existing.attachmentId,
          eligibility === "blocked"
            ? "applicant-list"
            : "manual-classification",
          eligibility === "blocked" ? "blocked" : "needs-review",
        );
      else
        await persistAttachment(pool, {
          noticeId,
          noticeVersion: row.latest_version,
          url,
          mediaType: "application/octet-stream",
          extractorVersion: attachmentExtractorVersion,
          status: eligibility === "blocked" ? "blocked" : "needs-review",
          segments: [],
          body: new Uint8Array(),
          persistContent: false,
          errorCode:
            eligibility === "blocked"
              ? "applicant-list"
              : "manual-classification",
        });
      continue;
    }
    let canonical: string;
    try {
      canonical =
        mode === "static-embedded-pdf"
          ? normalizeStaticEmbeddedPdfUrl(url, fetcher.source)
          : normalizeAttachmentUrl(url, fetcher.source);
    } catch {
      const existing = knownByUrl.get(url);
      if (existing)
        await markAttachmentNeedsReview(
          pool,
          existing.attachmentId,
          "unapproved-attachment-url",
        );
      else
        await persistAttachment(pool, {
          noticeId,
          noticeVersion: row.latest_version,
          url,
          mediaType: "application/octet-stream",
          extractorVersion: attachmentExtractorVersion,
          status: "needs-review",
          segments: [],
          body: new Uint8Array(),
          persistContent: false,
          errorCode: "unapproved-attachment-url",
        });
      continue;
    }
    try {
      const response = await fetcher.getAttachment(canonical, {
        staticEmbeddedPdf: mode === "static-embedded-pdf",
      });
      if (response.status !== 200)
        throw new AttachmentParseError(
          "attachment-http-status",
          "附件下载返回非200状态，需人工核对",
        );
      const mediaType = classifyAttachment(
        response.body,
        response.headers["content-type"],
      );
      if (!mediaType) {
        // 下载端可能漏标或错标类型；先按字节识别HTML，二进制附件不作文本解码。
        const html =
          /<!doctype\s+html\b|<(?:html|head|body|title|form)\b/i.test(
            new TextDecoder().decode(response.body.subarray(0, 2048)),
          );
        const visible = html
          ? decodeHtml(response.body, response.headers["content-type"])
              .replace(/<script[\s\S]*?<\/script>/gi, "")
              .replace(/<style[\s\S]*?<\/style>/gi, "")
          : "";
        if (
          /验证码|captcha|登录后访问|登录验证|访问验证|访问被拒绝/i.test(
            visible,
          )
        )
          throw new AttachmentParseError(
            "attachment-verification-required",
            "附件下载需要人工验证，停止来源采集",
          );
        throw new AttachmentParseError(
          "unsupported-attachment-type",
          "附件不是受支持的PDF或DOCX，需人工核对",
        );
      }
      if (mode === "static-embedded-pdf" && mediaType !== "application/pdf")
        throw new AttachmentParseError(
          "unsupported-attachment-type",
          "静态内嵌附件仅支持PDF，需人工核对",
        );
      const result = await parse(response.body, mediaType);
      await persistAttachment(pool, {
        noticeId,
        noticeVersion: row.latest_version,
        url: canonical,
        ...result,
        body: response.body,
        persistContent: result.status === "extracted",
      });
    } catch (error) {
      if (error instanceof Error && /预算|时长|采集已停止/.test(error.message))
        throw error;
      const code =
        error &&
        typeof error === "object" &&
        "code" in error &&
        typeof error.code === "string"
          ? error.code
          : error instanceof Error && error.message.includes("重定向")
            ? "unapproved-attachment-url"
            : "attachment-fetch-or-parse-failed";
      const existing = knownByUrl.get(canonical) ?? knownByUrl.get(url);
      if (existing)
        await markAttachmentNeedsReview(pool, existing.attachmentId, code);
      else
        await persistAttachment(pool, {
          noticeId,
          noticeVersion: row.latest_version,
          url: canonical,
          mediaType: "application/octet-stream",
          extractorVersion: attachmentExtractorVersion,
          status: "needs-review",
          segments: [],
          body: new Uint8Array(),
          persistContent: false,
          errorCode: code,
        });
      // Budget exhaustion must leave the scanner's notice cursor pending for recovery.
      if (
        error instanceof Error &&
        /预算|时长|采集已停止|停止来源|拒绝|危险|白名单|robots|限流/.test(
          error.message,
        )
      )
        throw error;
    }
  }
}

export class AttachmentRunner {
  constructor(
    private readonly pool: Pool,
    private readonly parse: AttachmentParser = parseAttachmentIsolated,
    private readonly fetcherFactory: (
      source: ReturnType<typeof sourceById>,
      limits: HttpLimits,
    ) => BoundedFetcher = (source, limits) =>
      new BoundedFetcher(source, limits),
  ) {}
  private async locked<T>(
    id: string,
    expected: number | undefined,
    work: (row: {
      notice_id: string;
      source_id: string;
      canonical_url: string;
      latest_version: string;
      notice_version: string;
      evidence_revision: number;
      article: Article | null;
    }) => Promise<T>,
  ) {
    const client = await this.pool.connect();
    try {
      if (
        !(await client.query("SELECT pg_try_advisory_lock(23000) AS locked"))
          .rows[0].locked
      )
        throw new Error("附件运行冲突");
      const row = (
        await client.query(
          `SELECT a.*,n.source_id,n.latest_version AS notice_version,n.evidence_revision,v.article
             FROM ingestion_attachments a
             JOIN ingestion_notices n ON n.id=a.notice_id
             LEFT JOIN ingestion_versions v ON v.id=n.latest_version
            WHERE a.id=$1`,
          [id],
        )
      ).rows[0];
      if (!row) throw new Error("附件不存在");
      if (expected !== undefined && Number(row.evidence_revision) !== expected)
        throw new Error("附件证据基线已过期");
      return await work(row);
    } finally {
      await client
        .query("SELECT pg_advisory_unlock(23000)")
        .catch(() => undefined);
      client.release(true);
    }
  }
  async recheck(id: string, expected?: number, signal?: AbortSignal) {
    return this.locked(id, expected, async (row) => {
      const source = sourceById(row.source_id);
      assertAttachmentRecheckAllowed(source, row.canonical_url, row.article);
      const enabled = (
        await this.pool.query(
          "SELECT enabled FROM ingestion_sources WHERE id=$1",
          [row.source_id],
        )
      ).rows[0]?.enabled;
      if (enabled === false) throw new Error("来源已停止");
      const fetcher = this.fetcherFactory(source, {
        ...defaultLimits,
        requests: 10,
        signal,
        beforeRequest: usesSharedAttachmentWindow()
          ? () => reserveAttachmentNetworkRequest(this.pool)
          : undefined,
      });
      await fetcher.checkRobots();
      // Explicit rechecks use the same safety gates as scheduled scans.
      assertAttachmentRecheckAllowed(source, row.canonical_url, row.article);
      await checkNoticeAttachments(
        this.pool,
        fetcher,
        row.notice_id,
        (bytes, mediaType) => this.parse(bytes, mediaType, { signal }),
        row.canonical_url,
      );
      return { attachmentId: id, usage: fetcher.usage };
    });
  }
  async reparse(
    id: string,
    versionId: string,
    expected?: number,
    signal?: AbortSignal,
  ) {
    return this.locked(id, expected, async (row) => {
      signal?.throwIfAborted();
      const source = await readAttachmentVersionForReparse(
        this.pool,
        id,
        versionId,
      );
      if (!source) throw new Error("附件版本不存在");
      const baseline = {
        noticeVersion: row.notice_version,
        evidenceRevision: Number(row.evidence_revision),
        latestAttachmentVersion: row.latest_version,
      };
      let result: IsolatedAttachmentResult;
      try {
        const mediaType = classifyAttachment(source.body, source.mediaType);
        if (!mediaType) {
          const error = new Error("附件类型不支持");
          Object.assign(error, { code: "unsupported-attachment-type" });
          throw error;
        }
        result = await this.parse(source.body, mediaType, { signal });
        if (result.mediaType !== mediaType) {
          const error = new Error("解析器返回的附件类型与字节不符");
          Object.assign(error, { code: "type-mismatch" });
          throw error;
        }
      } catch (error) {
        if (signal?.aborted) throw error;
        const code =
          error &&
          typeof error === "object" &&
          "code" in error &&
          typeof error.code === "string" &&
          /^[a-z0-9-]{1,80}$/.test(error.code)
            ? error.code
            : "parse-failed";
        await persistAttachmentReparseRevision(this.pool, {
          attachmentId: id,
          versionId,
          baseline,
          result: {
            mediaType: source.mediaType,
            extractorVersion: attachmentExtractorVersion,
            status: "needs-review",
            segments: [],
            errorCode: code,
            persistContent: false,
          },
          body: source.body,
        });
        throw error;
      }
      return persistAttachmentReparseRevision(this.pool, {
        attachmentId: id,
        versionId,
        baseline,
        result: {
          ...result,
          persistContent: result.status === "extracted",
        },
        body: source.body,
      });
    });
  }
}
