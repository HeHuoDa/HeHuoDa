import { randomUUID } from "node:crypto";
import { jest } from "@jest/globals";
import { passwordHash } from "../src/admin/admin-security.js";
import {
  BoundedFetcher,
  sources,
  sourceById,
  type HttpResponse,
  type Transport,
  extractAttachmentText,
  extractArticle,
  parseCandidate,
} from "@hehuoda/sicau-connectors/notices";
import { AdminIngestionService } from "../src/ingestion/admin-ingestion.service.js";
import { IngestionRunner } from "../src/ingestion/runner.js";
import { initializeSources, persistArticle } from "../src/ingestion/store.js";
import { queueDueAttachments } from "../src/ingestion/attachment-store.js";
import { importBatch } from "../src/competitions/import.js";
import { authTestApp, type AuthTestApp } from "./auth-fixture.js";
import { correctedReview } from "./ingestion-fixture.js";
import { informationArticle, informationList } from "./notice-fixtures.js";

jest.setTimeout(60_000);

const sourceId = sources[0]!.id;
const origin = "http://localhost:5173";
const informationLastPage = informationList
  .replace(
    "../info/1043/100.htm",
    "https://xxgc.sicau.edu.cn/info/1043/100.htm",
  )
  .replace(
    '<div class="p_pages"><a href="tz/3.htm">下页</a></div>',
    '<div class="p_pages"></div>',
  );

describe("管理员采集运行 API", () => {
  let test: AuthTestApp;
  let cookie: string;
  let csrf: string;
  let actorId: string;

  beforeAll(async () => {
    test = await authTestApp();
    const salt = Buffer.alloc(16, 39);
    await test.pool.query(
      "INSERT INTO admin_accounts (username, display_name, password_salt, password_hash) VALUES ($1,$2,$3,$4)",
      [
        "ingestion-admin",
        "采集管理员",
        salt,
        await passwordHash("test-password", salt),
      ],
    );
    await initializeSources(test.pool);
    const login = await test.request(
      "POST",
      "admin/auth/login",
      { username: "ingestion-admin", password: "test-password" },
      { origin },
    );
    actorId = login.json().id;
    cookie = String(login.headers["set-cookie"]).split(";")[0]!;
    csrf = (
      await test.request("GET", "admin/auth/csrf", undefined, { cookie })
    ).json().csrfToken;
  });

  afterAll(async () => {
    await test?.close();
  });

  afterEach(async () => {
    if (!test) return;
    const response = await test.request(
      "GET",
      `admin/ingestion/sources/${sourceId}`,
      undefined,
      { cookie },
    );
    if (response.statusCode === 200) {
      const source = response.json();
      const defaults = {
        maxPages: 10,
        frequencyMinutes: 60,
        requests: 80,
        intervalMs: 2000,
        timeoutMs: 15000,
        durationMs: 600000,
        bytes: 2097152,
      };
      if (
        source.enabled !== true ||
        Object.entries(defaults).some(
          ([key, value]) => source.settings[key] !== value,
        )
      )
        await test.request(
          "PATCH",
          `admin/ingestion/sources/${sourceId}`,
          {
            enabled: true,
            settings: defaults,
            baseline: source.baseline,
            operationId: randomUUID(),
            reason: "恢复测试来源配置",
          },
          authHeaders(),
        );
    }
  });

  const authHeaders = () => ({
    cookie,
    origin,
    "x-csrf-token": csrf,
  });

  const sourceDetail = async () =>
    (
      await test.request(
        "GET",
        `admin/ingestion/sources/${sourceId}`,
        undefined,
        { cookie },
      )
    ).json();

  const configure = async (
    changes: Record<string, unknown>,
    operationId = randomUUID(),
  ) => {
    const current = await sourceDetail();
    return test.request(
      "PATCH",
      `admin/ingestion/sources/${sourceId}`,
      {
        ...changes,
        baseline: current.baseline,
        operationId,
        reason: "验证采集管理接口",
      },
      authHeaders(),
    );
  };

  const installTransport = (
    transport: Transport,
    attachmentParser?: ConstructorParameters<typeof IngestionRunner>[3],
  ) => {
    let now = 0;
    test.app.get(AdminIngestionService).runner = new IngestionRunner(
      test.pool,
      (source, limits) =>
        new BoundedFetcher(
          source,
          limits,
          transport,
          () => now,
          async (ms) => {
            now += ms;
          },
        ),
      undefined,
      attachmentParser,
    );
  };

  const submitScan = async (body: Record<string, unknown> = {}) =>
    test.request(
      "POST",
      "admin/ingestion/scans",
      {
        sourceId,
        from: "2026-10-01",
        to: "2026-10-31",
        operationId: randomUUID(),
        reason: "验证异步扫描接口",
        ...body,
      },
      authHeaders(),
    );

  it("响应丢失后可按当前管理员的操作标识只读查询受理，不重发扫描", async () => {
    installTransport(async () => ({
      status: 404,
      headers: {},
      body: new Uint8Array(),
    }));
    const operationId = randomUUID();
    const accepted = await submitScan({ operationId, preview: true });
    expect(accepted.statusCode).toBe(202);
    const result = await test.request(
      "GET",
      `admin/ingestion/requests/by-operation/${operationId}`,
      undefined,
      { cookie },
    );
    expect(result.statusCode).toBe(200);
    expect(result.json().requestId).toBe(accepted.json().requestId);
    await test.pool.query(
      "INSERT INTO admin_accounts(username,display_name,password_salt,password_hash) SELECT 'other-admin','另一管理员',password_salt,password_hash FROM admin_accounts WHERE id=$1",
      [actorId],
    );
    const otherLogin = await test.request(
      "POST",
      "admin/auth/login",
      { username: "other-admin", password: "test-password" },
      { origin },
    );
    const otherCookie = String(otherLogin.headers["set-cookie"]).split(";")[0]!;
    expect(
      (
        await test.request(
          "GET",
          `admin/ingestion/requests/by-operation/${operationId}`,
          undefined,
          { cookie: otherCookie },
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await test.request(
          "GET",
          `admin/ingestion/requests/by-operation/${randomUUID()}`,
          undefined,
          { cookie },
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await test.request(
          "GET",
          `admin/ingestion/requests/by-operation/${operationId}`,
        )
      ).statusCode,
    ).toBe(401);
  });

  const waitForRequest = async (requestId: string) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const response = await test.request(
        "GET",
        `admin/ingestion/requests/${requestId}`,
        undefined,
        { cookie },
      );
      expect(response.statusCode).toBe(200);
      const request = response.json();
      if (!(["accepted", "running"] as string[]).includes(request.status))
        return request;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("采集请求未在期限内结束");
  };

  const offlineNoticeTransport: Transport = async (
    url,
  ): Promise<HttpResponse> => {
    const path = url.pathname;
    if (path === "/robots.txt")
      return {
        status: 404,
        headers: {},
        body: new TextEncoder().encode(""),
      };
    const html =
      path === new URL(sources[0]!.listUrl).pathname
        ? informationList
        : path === "/xygl/tz/3.htm"
          ? informationLastPage
          : path === "/info/1043/100.htm"
            ? informationArticle
            : "<html><body></body></html>";
    return {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: new TextEncoder().encode(html),
    };
  };

  it("管理HTTP扫描内嵌PDF，空HTML正文与PDF页证据分别保留", async () => {
    const previous = process.env.INGESTION_ATTACHMENTS_ENABLED;
    process.env.INGESTION_ATTACHMENTS_ENABLED = "true";
    try {
      const noticeUrl = "https://xxgc.sicau.edu.cn/info/1043/100.htm";
      const oldArticle = extractArticle(
        informationArticle,
        noticeUrl,
        sources[0],
      );
      await persistArticle(
        test.pool,
        { ...sources[0], version: "1" },
        noticeUrl,
        {
          status: 200,
          headers: { etag: '"old-html"' },
          body: Buffer.from(informationArticle),
          html: informationArticle,
          url: noticeUrl,
        },
        oldArticle,
        parseCandidate(oldArticle, noticeUrl, []),
      );
      let conditionalRequest: string | undefined;
      const stream =
        "BT /F1 12 Tf 10 100 Td (Official competition rules) Tj ET";
      const objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      ];
      let pdf = "%PDF-1.4\n";
      const offsets = [0];
      objects.forEach((object, i) => {
        offsets.push(Buffer.byteLength(pdf));
        pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
      });
      const xref = Buffer.byteLength(pdf);
      pdf += `xref\n0 6\n0000000000 65535 f \n${offsets
        .slice(1)
        .map((offset) => String(offset).padStart(10, "0") + " 00000 n \n")
        .join(
          "",
        )}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
      const html = `<h1 class="page-title">数学建模竞赛通知</h1><div class="news-body"><div id="vsb_content"><div class="v_news_content"><script>showVsbpdfIframe("/__local/A/BB/CC/rules.pdf","800","1000");</script></div></div></div>`;
      // 合成PDF使用纯解析边界；Linux禁止出网的沙箱另由镜像验收覆盖。
      installTransport(
        async (url, _limits, headers) => {
          if (url.toString() === noticeUrl)
            conditionalRequest = headers["If-None-Match"];
          return {
            status:
              url.pathname === "/robots.txt"
                ? 404
                : headers["If-None-Match"]
                  ? 304
                  : 200,
            headers: {
              "content-type": url.pathname.endsWith(".pdf")
                ? "application/pdf"
                : "text/html",
            },
            body: Buffer.from(url.pathname.endsWith(".pdf") ? pdf : html),
          };
        },
        (bytes, mediaType) => extractAttachmentText(bytes, mediaType),
      );
      const accepted = await submitScan({
        url: "https://xxgc.sicau.edu.cn/info/1043/100.htm",
      });
      expect(accepted.statusCode).toBe(202);
      const request = await waitForRequest(accepted.json().requestId);
      expect(conditionalRequest).toBeUndefined();
      const run = await test.request(
        "GET",
        `admin/ingestion/runs/${request.runId}`,
        undefined,
        { cookie },
      );
      expect(run.json()).toMatchObject({
        status: "succeeded",
        counts: { failed: 0 },
      });
      const candidates = await test.request(
        "GET",
        "admin/ingestion/candidates",
        undefined,
        { cookie },
      );
      const item = candidates
        .json()
        .items.find(
          (entry: { article: { title: string } }) =>
            entry.article.title === "数学建模竞赛通知",
        );
      expect(item).toBeDefined();
      expect(item.article).toMatchObject({ text: "", paragraphs: [] });
      const detail = (
        await test.request(
          "GET",
          `admin/ingestion/candidates/${item.candidateId}`,
          undefined,
          { cookie },
        )
      ).json();
      const attachments = (
        await test.request(
          "GET",
          `admin/ingestion/notices/${detail.noticeId}/attachments`,
          undefined,
          { cookie },
        )
      ).json();
      const embedded = attachments.items.filter((entry: { url: string }) =>
        entry.url.endsWith("/__local/A/BB/CC/rules.pdf"),
      );
      expect(embedded).toHaveLength(1);
      const attachment = embedded[0];
      if (attachment.extractionStatus !== "extracted")
        throw new Error(JSON.stringify(attachment));
      expect(attachment.state).toBe("extracted");
      const evidence = await test.request(
        "GET",
        `admin/ingestion/attachments/${attachment.attachmentId}/versions/${attachment.latestVersion}`,
        undefined,
        { cookie },
      );
      expect(evidence.json()).toMatchObject({
        status: "extracted",
        segments: [
          { kind: "page", index: 1, text: "Official competition rules" },
        ],
      });
      expect(evidence.json()).not.toHaveProperty("body");
    } finally {
      if (previous === undefined)
        delete process.env.INGESTION_ATTACHMENTS_ENABLED;
      else process.env.INGESTION_ATTACHMENTS_ENABLED = previous;
    }
  });

  it("采集来源详情受管理员会话保护，并提供配置基线", async () => {
    const denied = await test.request(
      "GET",
      `admin/ingestion/sources/${sourceId}`,
    );
    expect(denied.statusCode).toBe(401);

    const response = await test.request(
      "GET",
      `admin/ingestion/sources/${sourceId}`,
      undefined,
      { cookie },
    );
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      id: sourceId,
      enabled: expect.any(Boolean),
      settings: expect.any(Object),
      baseline: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(response.json().baseline.length).toBeGreaterThan(0);
  });

  it("来源配置用基线保护并按 operationId 幂等", async () => {
    const before = await test.request(
      "GET",
      `admin/ingestion/sources/${sourceId}`,
      undefined,
      { cookie },
    );
    const baseline = before.json().baseline as string;
    const operationId = randomUUID();
    const command = {
      enabled: false,
      settings: { maxPages: 4 },
      baseline,
      operationId,
      reason: "验证来源配置接口",
    };
    const first = await test.request(
      "PATCH",
      `admin/ingestion/sources/${sourceId}`,
      command,
      authHeaders(),
    );
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      id: sourceId,
      enabled: false,
      settings: { maxPages: 4 },
    });

    const retry = await test.request(
      "PATCH",
      `admin/ingestion/sources/${sourceId}`,
      command,
      authHeaders(),
    );
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toEqual(first.json());

    const reused = await test.request(
      "PATCH",
      `admin/ingestion/sources/${sourceId}`,
      { ...command, enabled: true },
      authHeaders(),
    );
    expect(reused.statusCode).toBe(409);

    const stale = await test.request(
      "PATCH",
      `admin/ingestion/sources/${sourceId}`,
      { ...command, operationId: randomUUID(), baseline: "0".repeat(64) },
      authHeaders(),
    );
    expect(stale.statusCode).toBe(409);

    const after = await test.request(
      "GET",
      `admin/ingestion/sources/${sourceId}`,
      undefined,
      { cookie },
    );
    expect(after.json()).toMatchObject({
      enabled: false,
      settings: { maxPages: 4 },
    });
  });

  it("危险参数、无CSRF及停用来源不能绕过HTTP受理，配置边界由服务端验证", async () => {
    const countBefore = (
      await test.pool.query(
        "SELECT count(*)::int AS total FROM ingestion_requests",
      )
    ).rows[0].total;
    const valid = {
      sourceId,
      from: "2026-10-01",
      to: "2026-10-31",
      operationId: randomUUID(),
      reason: "验证受理边界",
    };
    expect(
      (
        await test.request("POST", "admin/ingestion/scans", valid, {
          cookie,
          origin,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await test.request("POST", "admin/ingestion/scans", valid, {
          ...authHeaders(),
          origin: "https://untrusted.invalid",
        })
      ).statusCode,
    ).toBe(403);
    for (const url of [
      "http://" + sources[0]!.host + "/info/1043/100.htm",
      "https://untrusted.invalid/info/1043/100.htm",
      "https://127.0.0.1/info/1043/100.htm",
    ]) {
      expect((await submitScan({ url })).statusCode).toBe(400);
    }
    expect((await submitScan({ sourceId: "unregistered" })).statusCode).toBe(
      404,
    );
    expect((await submitScan({ from: "2026-02-30" })).statusCode).toBe(400);
    expect(
      (await submitScan({ from: "2024-01-01", to: "2026-10-31" })).statusCode,
    ).toBe(400);
    expect((await configure({ settings: { maxPages: 11 } })).statusCode).toBe(
      400,
    );
    expect((await configure({ cron: "* * * * *" })).statusCode).toBe(400);
    expect((await configure({ enabled: false })).statusCode).toBe(200);
    expect((await submitScan({ preview: true })).statusCode).toBe(409);
    expect(
      (
        await test.pool.query(
          "SELECT count(*)::int AS total FROM ingestion_requests",
        )
      ).rows[0].total,
    ).toBe(countBefore);
  });

  it("工作台返回真实待审核与固定来源摘要", async () => {
    const response = await test.request("GET", "admin/dashboard", undefined, {
      cookie,
    });
    expect(response.statusCode).toBe(200);
    const modules = response.json().modules as {
      module: string;
      available: boolean;
      count: number | null;
      scope: string;
    }[];
    expect(modules.find((module) => module.module === "sources")).toMatchObject(
      {
        available: true,
        count: sources.length,
        scope: expect.stringContaining("包含停用来源"),
      },
    );
    expect(modules.find((module) => module.module === "pending")).toMatchObject(
      {
        available: true,
        count: expect.any(Number),
        scope: expect.stringContaining("pending"),
      },
    );
  });

  it("预览返回提取结果但不写采集或正式业务数据", async () => {
    installTransport(offlineNoticeTransport);
    const counts = async () =>
      (
        await test.pool.query(
          `SELECT
            (SELECT count(*)::int FROM ingestion_sources) AS sources,
            (SELECT count(*)::int FROM ingestion_runs) AS runs,
            (SELECT count(*)::int FROM ingestion_notices) AS notices,
            (SELECT count(*)::int FROM ingestion_versions) AS versions,
            (SELECT count(*)::int FROM ingestion_candidates) AS candidates,
            (SELECT count(*)::int FROM ingestion_mappings) AS mappings,
            (SELECT count(*)::int FROM competitions) AS competitions`,
        )
      ).rows[0];
    const before = await counts();

    const accepted = await submitScan({ preview: true });
    expect(accepted.statusCode).toBe(202);
    const request = await waitForRequest(accepted.json().requestId);
    expect(request.status).toBe("completed");
    expect(request.runId).toBeNull();
    if (request.result.status !== "succeeded")
      throw new Error(JSON.stringify(request.result));
    expect(request.result).toMatchObject({ status: "succeeded" });
    expect(request.result.previews).toHaveLength(1);
    const preview = request.result.previews[0].candidate;
    expect(preview.fieldsContract).toBe("candidate-fields-v2");
    expect(preview.fieldsV2).toHaveProperty("eventKind");
    expect(preview.fieldsV2).toHaveProperty("modeKind");
    expect(preview.fields).not.toHaveProperty("eventKind");
    expect(preview.fields.kind).toBe(preview.classification.notificationKind);
    expect(["all", "colleges", "complex", "unknown"]).toContain(
      preview.fields.scope.kind,
    );
    expect(await counts()).toEqual(before);
  });

  it("异步失败可查询且请求完成状态与采集运行状态分开", async () => {
    let entered!: () => void;
    let release!: () => void;
    const atRobots = new Promise<void>((resolve) => (entered = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    installTransport(async (url) => {
      if (url.pathname === "/robots.txt") {
        entered();
        await gate;
        return {
          status: 404,
          headers: {},
          body: new TextEncoder().encode(""),
        };
      }
      return {
        status: 503,
        headers: {},
        body: new TextEncoder().encode("temporarily unavailable"),
      };
    });

    const accepted = await submitScan();
    expect(accepted.statusCode).toBe(202);
    expect(accepted.json()).toMatchObject({ status: "accepted" });
    const requestId = accepted.json().requestId as string;
    await atRobots;
    const running = await test.request(
      "GET",
      `admin/ingestion/requests/${requestId}`,
      undefined,
      { cookie },
    );
    expect(running.statusCode).toBe(200);
    expect(running.json().status).toBe("running");

    release();
    const request = await waitForRequest(requestId);
    expect(request.status).toBe("completed");
    expect(request.runId).toEqual(expect.any(String));
    expect(request.result).toMatchObject({ status: "failed" });
    const run = await test.request(
      "GET",
      `admin/ingestion/runs/${request.runId}`,
      undefined,
      { cookie },
    );
    expect(run.statusCode).toBe(200);
    expect(run.json()).toMatchObject({
      id: request.runId,
      status: "failed",
      errors: [expect.objectContaining({ message: "站点限流或临时服务错误" })],
    });
  });

  it("预算耗尽返回可续跑的部分结果，重试请求不重复续跑", async () => {
    const limited = await configure({ settings: { requests: 2 } });
    expect(limited.statusCode).toBe(200);
    installTransport(offlineNoticeTransport);

    const accepted = await submitScan();
    expect(accepted.statusCode).toBe(202);
    const partial = await waitForRequest(accepted.json().requestId);
    expect(partial.status).toBe("completed");
    expect(partial.result).toMatchObject({ status: "partial" });
    expect(partial.runId).toEqual(expect.any(String));
    const previousRun = await test.request(
      "GET",
      `admin/ingestion/runs/${partial.runId}`,
      undefined,
      { cookie },
    );
    expect(previousRun.json()).toMatchObject({
      status: "partial",
      cursor: { pages: expect.any(Array), pending: expect.any(Array) },
    });
    expect(
      previousRun.json().cursor.pages.length +
        previousRun.json().cursor.pending.length,
    ).toBeGreaterThan(0);

    const restored = await configure({ settings: { requests: 80 } });
    expect(restored.statusCode).toBe(200);
    const operationId = randomUUID();
    const resumeCommand = {
      operationId,
      reason: "恢复预算耗尽的采集运行",
    };
    const resumed = await test.request(
      "POST",
      `admin/ingestion/runs/${partial.runId}/resume`,
      resumeCommand,
      authHeaders(),
    );
    expect(resumed.statusCode).toBe(202);
    const resumedRequest = await waitForRequest(resumed.json().requestId);
    if (resumedRequest.result.status !== "succeeded")
      throw new Error(JSON.stringify(resumedRequest.result));
    expect(resumedRequest.result).toMatchObject({ status: "succeeded" });
    const retry = await test.request(
      "POST",
      `admin/ingestion/runs/${partial.runId}/resume`,
      resumeCommand,
      authHeaders(),
    );
    expect(retry.statusCode).toBe(202);
    expect(retry.json().requestId).toBe(resumed.json().requestId);
  });

  it("S3: 管理端支持单URL运行续跑、跳过独立URL旧阶段指纹拦截并同步拒绝url+rebuildTaskId", async () => {
    const targetUrl = "https://xxgc.sicau.edu.cn/info/1043/100.htm";
    const secondUrl = "https://xxgc.sicau.edu.cn/info/1043/102.htm";
    const robotsUrl = "https://xxgc.sicau.edu.cn/robots.txt";
    const requestedUrls: string[] = [];
    installTransport(async (u, limits, headers) => {
      requestedUrls.push(u.toString());
      if (u.pathname === "/info/1043/102.htm")
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          body: new TextEncoder().encode(informationArticle),
        };
      return offlineNoticeTransport(u, limits, headers);
    });
    await test.pool.query(
      "DELETE FROM ingestion_scan_tasks WHERE source_id=$1",
      [sourceId],
    );
    const taskCountBefore = Number(
      (
        await test.pool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM ingestion_scan_tasks WHERE source_id=$1",
          [sourceId],
        )
      ).rows[0]!.n,
    );

    // 1. 单 URL 在详情前耗尽预算返回 partial，经管理端 /resume 续跑只访问原目标并生成唯一后继
    const limited = await configure({ settings: { requests: 1 } });
    expect(limited.statusCode).toBe(200);
    const partialAccepted = await submitScan({
      sourceId,
      url: targetUrl,
      phase: "fresh",
    });
    expect(partialAccepted.statusCode).toBe(202);
    const partialReq = await waitForRequest(partialAccepted.json().requestId);
    expect(partialReq.status).toBe("completed");
    expect(partialReq.result).toMatchObject({ status: "partial" });
    expect(requestedUrls).toEqual([robotsUrl]);

    const restored = await configure({ settings: { requests: 80 } });
    expect(restored.statusCode).toBe(200);
    requestedUrls.length = 0;
    const resumed = await test.request(
      "POST",
      `admin/ingestion/runs/${partialReq.runId}/resume`,
      { operationId: randomUUID(), reason: "续跑预算耗尽的单URL运行" },
      authHeaders(),
    );
    expect(resumed.statusCode).toBe(202);
    const resumedReq = await waitForRequest(resumed.json().requestId);
    expect(resumedReq.status).toBe("completed");
    expect(resumedReq.result).toMatchObject({ status: "succeeded" });
    expect(requestedUrls).toEqual([robotsUrl, targetUrl]);
    const previousDetail = await test.request(
      "GET",
      `admin/ingestion/runs/${partialReq.runId}`,
      undefined,
      { cookie },
    );
    expect(previousDetail.statusCode).toBe(200);
    expect(previousDetail.json().resumedBy).toEqual([resumedReq.runId]);
    const taskCountAfterResume = Number(
      (
        await test.pool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM ingestion_scan_tasks WHERE source_id=$1",
          [sourceId],
        )
      ).rows[0]!.n,
    );
    expect(taskCountAfterResume).toBe(taskCountBefore);

    // 2. 存在旧指纹活跃阶段任务时，独立 single-URL 正常执行且旧指纹任务保持原样；同参数无 url 仍 409
    const staleTaskId = randomUUID();
    await test.pool.query(
      "INSERT INTO ingestion_scan_tasks(id,source_id,channel_id,phase,from_date,to_date,config_hash,cursor,status) VALUES($1,$2,'default','fresh','2026-10-01','2026-10-28','stale-hash-from-old-config',$3,'partial')",
      [
        staleTaskId,
        sourceId,
        JSON.stringify({ pages: [sources[0]!.listUrl], pending: [], seen: [] }),
      ],
    );
    const blockedPhaseScan = await submitScan({
      sourceId,
      phase: "fresh",
    });
    expect(blockedPhaseScan.statusCode).toBe(409);

    requestedUrls.length = 0;
    const singleUrlWithPhase = await submitScan({
      sourceId,
      phase: "fresh",
      url: secondUrl,
    });
    expect(singleUrlWithPhase.statusCode).toBe(202);
    const singleReq = await waitForRequest(singleUrlWithPhase.json().requestId);
    expect(singleReq.status).toBe("completed");
    expect(singleReq.result).toMatchObject({ status: "succeeded" });
    expect(requestedUrls).toEqual([robotsUrl, secondUrl]);
    const staleTaskRow = (
      await test.pool.query<{
        status: string;
        config_hash: string;
        leaf_run_id: string | null;
      }>(
        "SELECT status, config_hash, leaf_run_id FROM ingestion_scan_tasks WHERE id=$1",
        [staleTaskId],
      )
    ).rows[0]!;
    expect(staleTaskRow).toEqual({
      status: "partial",
      config_hash: "stale-hash-from-old-config",
      leaf_run_id: null,
    });

    // 3. url + rebuildTaskId 在受理前同步拒绝，不留下 accepted/failed 请求
    const reqCountBefore = Number(
      (
        await test.pool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM ingestion_requests",
        )
      ).rows[0]!.n,
    );
    const conflictRebuild = await submitScan({
      sourceId,
      phase: "fresh",
      url: secondUrl,
      rebuildTaskId: staleTaskId,
    });
    expect(conflictRebuild.statusCode).toBe(400);
    const reqCountAfter = Number(
      (
        await test.pool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM ingestion_requests",
        )
      ).rows[0]!.n,
    );
    expect(reqCountAfter).toBe(reqCountBefore);
  });

  it("全局采集锁占用时拒绝受理，不留下执行请求", async () => {
    const client = await test.pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock(23000)");
      const before = Number(
        (
          await test.pool.query(
            "SELECT count(*)::int AS total FROM ingestion_requests",
          )
        ).rows[0].total,
      );
      const response = await submitScan();
      expect(response.statusCode).toBe(409);
      const after = Number(
        (
          await test.pool.query(
            "SELECT count(*)::int AS total FROM ingestion_requests",
          )
        ).rows[0].total,
      );
      expect(after).toBe(before);
    } finally {
      await client.query("SELECT pg_advisory_unlock(23000)");
      client.release();
    }
  });

  it("成功审计失败时来源配置回滚且只记录失败审计", async () => {
    const before = await sourceDetail();
    const operationId = randomUUID();
    await test.pool.query(
      `CREATE FUNCTION reject_ingestion_success() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF NEW.action='ingestion.configure' AND NEW.result='success' THEN
           RAISE EXCEPTION 'test audit unavailable';
         END IF;
         RETURN NEW;
       END $$`,
    );
    await test.pool.query(
      "CREATE TRIGGER reject_ingestion_success BEFORE INSERT ON admin_operations FOR EACH ROW EXECUTE FUNCTION reject_ingestion_success()",
    );
    try {
      const response = await test.request(
        "PATCH",
        `admin/ingestion/sources/${sourceId}`,
        {
          settings: { maxPages: 4 },
          baseline: before.baseline,
          operationId,
          reason: "验证审计失败回滚",
        },
        authHeaders(),
      );
      expect(response.statusCode).toBe(500);
      expect(await sourceDetail()).toMatchObject({
        enabled: before.enabled,
        settings: before.settings,
        baseline: before.baseline,
      });
      const operations = await test.request(
        "GET",
        "admin/operations?objectType=source&page=1&pageSize=50",
        undefined,
        { cookie },
      );
      const rows = operations.json().items as {
        commandOperationId: string | null;
        result: string;
      }[];
      expect(
        rows.filter((row) => row.commandOperationId === operationId),
      ).toEqual([expect.objectContaining({ result: "failure" })]);
    } finally {
      await test.pool.query(
        "DROP TRIGGER reject_ingestion_success ON admin_operations",
      );
      await test.pool.query("DROP FUNCTION reject_ingestion_success()");
    }
  });

  it.each([
    {
      name: "验证码HTML",
      id: 178194,
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: "<html><title>附件下载</title><body><label>请输入验证码</label></body></html>",
      code: "attachment-verification-required",
      runStatus: "interrupted",
    },
    {
      name: "错误声明类型的验证码HTML",
      id: 178198,
      status: 200,
      contentType: "application/octet-stream",
      body: "<html><body>请输入验证码</body></html>",
      code: "attachment-verification-required",
      runStatus: "interrupted",
    },
    {
      name: "未声明类型的验证码HTML",
      id: 178199,
      status: 200,
      contentType: "",
      body: "<html><body>请输入验证码</body></html>",
      code: "attachment-verification-required",
      runStatus: "interrupted",
    },
    {
      name: "脚本中的验证码文字",
      id: 178195,
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: '<html><body>普通下载说明<script>const hint="请输入验证码";</script></body></html>',
      code: "unsupported-attachment-type",
      runStatus: "succeeded",
    },
    {
      name: "不支持的文件字节",
      id: 178196,
      status: 200,
      contentType: "application/octet-stream",
      body: "unsupported-file-fixture",
      code: "unsupported-attachment-type",
      runStatus: "succeeded",
    },
    {
      name: "非200响应",
      id: 178197,
      status: 404,
      contentType: "text/plain",
      body: "unavailable",
      code: "attachment-http-status",
      runStatus: "succeeded",
    },
  ])("附件返回$name时保留人工原因，不保存假附件版本", async (sample) => {
    const previous = process.env.INGESTION_ATTACHMENTS_ENABLED;
    process.env.INGESTION_ATTACHMENTS_ENABLED = "true";
    try {
      const title = `2026年第${sample.id}项附件受阻回归竞赛报名通知`;
      const noticeUrl = `https://xxgc.sicau.edu.cn/info/1043/${sample.id}.htm`;
      const nextUrl = `https://xxgc.sicau.edu.cn/info/1043/${sample.id + 100}.htm`;
      const challenge = sample.code === "attachment-verification-required";
      const requested: string[] = [];
      const list =
        [noticeUrl, nextUrl]
          .map(
            (url, index) =>
              `<div id="line_u9_${index}"><h1 class="content-page-title"><a rel="bookmark" href="${url}">${title}</a></h1><span class="spanTime">2026-10-08</span></div>`,
          )
          .join("") + '<div class="p_pages"></div>';
      installTransport(async (url) => {
        requested.push(url.toString());
        return {
          status:
            url.pathname === "/robots.txt"
              ? 404
              : url.pathname.endsWith("download.jsp")
                ? sample.status
                : 200,
          headers: {
            "content-type": url.pathname.endsWith("download.jsp")
              ? sample.contentType
              : "text/html; charset=utf-8",
          },
          body: Buffer.from(
            url.pathname === "/robots.txt"
              ? ""
              : url.pathname.endsWith("download.jsp")
                ? sample.body
                : url.pathname === new URL(sources[0].listUrl).pathname
                  ? list
                  : informationArticle.replace("2026年测试竞赛报名通知", title),
          ),
        };
      });
      const accepted = await submitScan(challenge ? {} : { url: noticeUrl });
      expect(accepted.statusCode).toBe(202);
      const request = await waitForRequest(accepted.json().requestId);
      const run = await test.request(
        "GET",
        `admin/ingestion/runs/${request.runId}`,
        undefined,
        { cookie },
      );
      expect(run.json().status).toBe(sample.runStatus);
      if (challenge) {
        expect(requested).not.toContain(nextUrl);
        expect(run.json().cursor.pending).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ url: noticeUrl }),
            expect.objectContaining({ url: nextUrl }),
          ]),
        );
      }
      const queue = (
        await test.request("GET", "admin/ingestion/candidates", undefined, {
          cookie,
        })
      ).json();
      const item = queue.items.find(
        (entry: { article: { title: string } }) =>
          entry.article.title === title,
      );
      const detail = (
        await test.request(
          "GET",
          `admin/ingestion/candidates/${item.candidateId}`,
          undefined,
          { cookie },
        )
      ).json();
      const attachments = (
        await test.request(
          "GET",
          `admin/ingestion/notices/${detail.noticeId}/attachments`,
          undefined,
          { cookie },
        )
      ).json();
      expect(attachments.items).toEqual([
        expect.objectContaining({
          state: "needs-review",
          errorCode: sample.code,
          latestVersion: null,
        }),
      ]);
      const versions = (
        await test.request(
          "GET",
          `admin/ingestion/attachments/${attachments.items[0].attachmentId}/versions`,
          undefined,
          { cookie },
        )
      ).json();
      expect(versions.items).toEqual([]);
    } finally {
      if (previous === undefined)
        delete process.env.INGESTION_ATTACHMENTS_ENABLED;
      else process.env.INGESTION_ATTACHMENTS_ENABLED = previous;
    }
  });

  it("应用重启会把未完成的受理与运行明确标记为中断", async () => {
    const requestId = randomUUID();
    const runId = randomUUID();
    await test.pool.query(
      `INSERT INTO ingestion_runs(id,source_id,trigger,status,options,cursor,counts)
       VALUES($1,$2,'manual','running',$3,$4,$5)`,
      [
        runId,
        sourceId,
        JSON.stringify({ sourceId, from: "2026-10-01", to: "2026-10-31" }),
        JSON.stringify({ pages: [], pending: [], seen: [] }),
        JSON.stringify({
          discovered: 0,
          new: 0,
          changed: 0,
          unchanged: 0,
          ignored: 0,
          failed: 0,
        }),
      ],
    );
    await test.pool.query(
      `INSERT INTO ingestion_requests(id,actor_id,source_id,status,options,run_id,started_at)
       VALUES($1,$2,$3,'running',$4,$5,now())`,
      [
        requestId,
        actorId,
        sourceId,
        JSON.stringify({ sourceId, requestId }),
        runId,
      ],
    );

    await test.restart();
    const request = await test.request(
      "GET",
      `admin/ingestion/requests/${requestId}`,
      undefined,
      { cookie },
    );
    expect(request.statusCode).toBe(200);
    expect(request.json()).toMatchObject({
      status: "interrupted",
      runId,
      error: expect.any(String),
    });
    const run = await test.request(
      "GET",
      `admin/ingestion/runs/${runId}`,
      undefined,
      { cookie },
    );
    expect(run.json().status).toBe("interrupted");
  });

  it("静态模式混合证据全链路：详情→批准→导入预览→导入→发布预览→发布，证据变化使旧材料失效而正式内容不变，并拒绝download.jsp重查", async () => {
    const prevFull = process.env.INGESTION_ATTACHMENTS_ENABLED;
    const prevStatic = process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
    delete process.env.INGESTION_ATTACHMENTS_ENABLED;
    delete process.env.INGESTION_EMBEDDED_STATIC_PDF_ENABLED;
    const economics = sourceById("economics");
    const noticeUrl = `https://${economics.host}/info/1074/25512.htm`;
    const staticPdfUrl = `https://${economics.host}/__local/A/BB/CC/econ_flow.pdf`;
    const jspUrl = `https://${economics.host}/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=1`;
    const noticeHtml = `<form name="_newscontent_fromname"><div><h1>2026年经济学院小班辩论赛通知</h1><p>2026-10-01</p></div><div id="vsb_content"><div class="v_news_content"><script>showVsbpdfIframe("/__local/A/BB/CC/econ_flow.pdf","800","1000");</script></div></div><ul><li><a href="/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=1">报名表.docx</a></li></ul></form>`;
    const stream = "BT /F1 12 Tf 10 100 Td (Economics debate rules) Tj ET";
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ];
    let pdf = "%PDF-1.4\n";
    const offsets = [0];
    objects.forEach((object, i) => {
      offsets.push(Buffer.byteLength(pdf));
      pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    });
    const xref = Buffer.byteLength(pdf);
    pdf += `xref\n0 6\n0000000000 65535 f \n${offsets
      .slice(1)
      .map((offset) => String(offset).padStart(10, "0") + " 00000 n \n")
      .join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;

    try {
      await importBatch(test.pool, {
        colleges: [{ id: "economics", name: "经济学院", order: 0 }],
      });
      await test.pool.query(
        "UPDATE ingestion_sources SET enabled=true WHERE id=$1",
        [economics.id],
      );
      await test.pool.query(
        "UPDATE ingestion_channels SET enabled=true,verification_status='verified',activated_on='2026-10-31' WHERE source_id=$1",
        [economics.id],
      );

      const requested: string[] = [];
      installTransport(
        async (url): Promise<HttpResponse> => {
          requested.push(url.toString());
          if (url.pathname === "/robots.txt")
            return { status: 404, headers: {}, body: new Uint8Array() };
          if (url.toString() === staticPdfUrl)
            return {
              status: 200,
              headers: { "content-type": "application/pdf" },
              body: Buffer.from(pdf),
            };
          return {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
            body: Buffer.from(noticeHtml),
          };
        },
        (bytes, mediaType) => extractAttachmentText(bytes, mediaType),
      );

      const accepted = await submitScan({
        sourceId: economics.id,
        url: noticeUrl,
      });
      expect(accepted.statusCode).toBe(202);
      const reqResult = await waitForRequest(accepted.json().requestId);
      expect(reqResult.status).toBe("completed");
      expect(requested.some((u) => u.includes("download.jsp"))).toBe(false);
      expect(requested).toContain(staticPdfUrl);

      const queue = (
        await test.request("GET", "admin/ingestion/candidates", undefined, {
          cookie,
        })
      ).json();
      const cand = queue.items.find(
        (entry: { article: { title: string } }) =>
          entry.article.title === "2026年经济学院小班辩论赛通知",
      );
      expect(cand).toBeDefined();

      const detailRes = await test.request(
        "GET",
        `admin/ingestion/candidates/${cand.candidateId}`,
        undefined,
        { cookie },
      );
      expect(detailRes.statusCode).toBe(200);
      const noticeId = detailRes.json().noticeId as string;

      const attList = (
        await test.request(
          "GET",
          `admin/ingestion/notices/${noticeId}/attachments`,
          undefined,
          { cookie },
        )
      ).json();
      expect(attList.items).toHaveLength(1);
      expect(attList.items[0]).toMatchObject({
        url: staticPdfUrl,
        state: "extracted",
      });

      // 在静态模式下，历史 download.jsp 附件入队 recheck 直接 409 拒绝且不发任何网络请求
      const jspAttId = (
        await test.pool.query<{ id: string }>(
          `INSERT INTO ingestion_attachments(id,notice_id,canonical_url,discovered_version,state)
           VALUES(gen_random_uuid(),$1,$2,(SELECT latest_version FROM ingestion_notices WHERE id=$1),'stale') RETURNING id`,
          [noticeId, jspUrl],
        )
      ).rows[0]!.id;
      const jspRecheck = await test.request(
        "POST",
        `admin/ingestion/attachments/${jspAttId}/recheck`,
        {
          operationId: randomUUID(),
          reason: "测试拒绝JSP重查",
          baseline: attList.evidenceRevision,
        },
        authHeaders(),
      );
      expect(jspRecheck.statusCode).toBe(409);
      await test.pool.query("DELETE FROM ingestion_attachments WHERE id=$1", [
        jspAttId,
      ]);
      // 重新校准 notice evidence_state='current' 供后续审批链路
      const reviewRes = await test.request(
        "GET",
        `admin/ingestion/candidates/${cand.candidateId}/review`,
        undefined,
        { cookie },
      );
      expect(reviewRes.statusCode).toBe(200);
      const reviewFile = reviewRes.json();
      const baseChecked = correctedReview(reviewFile, {
        name: "经济学院小班辩论赛",
        organizer: "经济学院",
      });
      const checked = {
        ...baseChecked,
        batch: {
          competitions: [
            {
              ...baseChecked.batch.competitions![0],
              stages: [
                {
                  ...baseChecked.batch.competitions![0].stages![0],
                  hosts: ["economics"],
                },
              ],
            },
          ],
        },
      };
      const saveRes = await test.request(
        "PUT",
        `admin/ingestion/candidates/${cand.candidateId}/review`,
        {
          operationId: randomUUID(),
          reason: "保存经济学院审核修订",
          review: checked,
        },
        authHeaders(),
      );
      expect(saveRes.statusCode).toBe(200);
      const revisedReview = saveRes.json().review;

      const approveRes = await test.request(
        "POST",
        `admin/ingestion/candidates/${cand.candidateId}/approve`,
        {
          operationId: randomUUID(),
          reason: "批准经济学院混合证据候选",
          review: revisedReview,
        },
        authHeaders(),
      );
      expect(approveRes.statusCode).toBe(200);

      const importPreviewRes = await test.request(
        "POST",
        `admin/ingestion/candidates/${cand.candidateId}/import-preview`,
        {
          operationId: randomUUID(),
          reason: "导入预览",
          review: revisedReview,
        },
        authHeaders(),
      );
      expect(importPreviewRes.statusCode).toBe(200);

      const importRes = await test.request(
        "POST",
        `admin/ingestion/candidates/${cand.candidateId}/import`,
        {
          operationId: randomUUID(),
          reason: "执行导入",
          previewId: importPreviewRes.json().previewId,
          review: revisedReview,
        },
        authHeaders(),
      );
      expect(importRes.statusCode).toBe(200);

      const pubReview = (
        await test.request(
          "GET",
          `admin/ingestion/candidates/${cand.candidateId}/review`,
          undefined,
          { cookie },
        )
      ).json();
      const pubPreview = await test.request(
        "POST",
        `admin/ingestion/candidates/${cand.candidateId}/publish-preview`,
        {
          operationId: randomUUID(),
          reason: "发布预览",
          sourceVersion: pubReview.sourceVersion,
          candidateRevision: pubReview.candidateRevision,
          baseline: pubReview.baseline,
        },
        authHeaders(),
      );
      expect(pubPreview.statusCode).toBe(200);

      const publishRes = await test.request(
        "POST",
        `admin/ingestion/candidates/${cand.candidateId}/publish`,
        {
          operationId: randomUUID(),
          reason: "正式发布",
          sourceVersion: pubReview.sourceVersion,
          candidateRevision: pubReview.candidateRevision,
          baseline: pubReview.baseline,
          previewId: pubPreview.json().previewId,
          confirm: true,
        },
        authHeaders(),
      );
      expect(publishRes.statusCode).toBe(200);

      const publishedBefore = (
        await test.request("GET", `competitions/${revisedReview.targetId}`)
      ).json();
      expect(publishedBefore.name).toBe("经济学院小班辩论赛");

      // 证据到期变化后：旧材料/预览失效（候选回到pending且旧材料与重新批准均被409拒绝），正式已发布内容保持不变
      await queueDueAttachments(test.pool, new Date(Date.now() + 60_000));
      const staleDetail = (
        await test.request(
          "GET",
          `admin/ingestion/candidates/${cand.candidateId}`,
          undefined,
          { cookie },
        )
      ).json();
      expect(staleDetail.status).toBe("pending");
      const freshStaleReview = (
        await test.request(
          "GET",
          `admin/ingestion/candidates/${cand.candidateId}/review`,
          undefined,
          { cookie },
        )
      ).json();
      const staleApprove = await test.request(
        "POST",
        `admin/ingestion/candidates/${cand.candidateId}/approve`,
        {
          operationId: randomUUID(),
          reason: "尝试绕过证据变化重新批准",
          review: correctedReview(freshStaleReview, {
            name: "经济学院小班辩论赛",
            organizer: "经济学院",
          }),
        },
        authHeaders(),
      );
      expect(staleApprove.statusCode).toBe(409);
      const staleImport = await test.request(
        "POST",
        `admin/ingestion/candidates/${cand.candidateId}/import`,
        {
          operationId: randomUUID(),
          reason: "尝试复用旧导入预览",
          previewId: importPreviewRes.json().previewId,
          review: revisedReview,
        },
        authHeaders(),
      );
      expect(staleImport.statusCode).toBe(409);
      const publishedAfter = (
        await test.request("GET", `competitions/${revisedReview.targetId}`)
      ).json();
      expect(publishedAfter.name).toBe("经济学院小班辩论赛");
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
