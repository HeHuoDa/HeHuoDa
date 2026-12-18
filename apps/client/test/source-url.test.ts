import { describe, expect, it } from "vitest";
import {
  parseSourceUrl,
  resolveNextSourceUrl,
  resolvePublicSourceUrl,
} from "../src/source-url";

describe("公开原文地址校验（ADR 0011 第 2 节）", () => {
  it("已知查询串跳转回归：保留当前文件路径 /news/article.htm", () => {
    const res = resolveNextSourceUrl(
      "https://example.org/news/article.htm",
      "?page=2",
    );
    expect(res).toMatchObject({
      ok: true,
      url: "https://example.org/news/article.htm?page=2",
    });
  });

  it("接受合法川农及非川农公开 HTTPS 手工链接", () => {
    const valid = [
      "https://news.sicau.edu.cn/info/1024/12345.htm",
      "https://example.org/news/article.htm",
      "https://competition.edu.cn/notice?id=42#stage-2",
      "https://sub.example.com:443/path",
      "https://example.org/a%20b?x=1%262",
    ];
    for (const url of valid) {
      const parsed = resolvePublicSourceUrl(url);
      expect(parsed, url).not.toBeNull();
      expect(parsed?.url).toBe(url);
    }
  });

  it("parseSourceUrl 仅作保守解析，不能单独作为放行依据", () => {
    expect(parseSourceUrl("http://news.sicau.edu.cn/a")).not.toBeNull();
    expect(parseSourceUrl("https://127.0.0.1/a")).toBeNull();
    expect(parseSourceUrl("https://localhost/a")).toBeNull();
    // parseSourceUrl 允许 http 与非默认端口，但 resolvePublicSourceUrl 必须拒绝
    expect(parseSourceUrl("https://example.org:8443/a")).not.toBeNull();
    expect(resolvePublicSourceUrl("http://news.sicau.edu.cn/a")).toBeNull();
    expect(resolvePublicSourceUrl("https://example.org:8443/a")).toBeNull();
  });

  it("首跳拒绝 HTTP、自定义协议、用户信息、内网/保留主机、IP、非默认端口、控制字符与破损转义", () => {
    const invalid = [
      "",
      "   ",
      "http://example.org/a",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "content://com.example/x",
      "intent://scan/#Intent;scheme=zxing;end",
      "data:text/html,<script>alert(1)</script>",
      "https://user:pass@example.org/a",
      "https://user@example.org/a",
      "https://localhost/a",
      "https://intranet/a",
      "https://service.internal/a",
      "https://printer.local/a",
      "https://app.test/a",
      "https://portal.example/a",
      "https://127.0.0.1/a",
      "https://10.0.0.1/a",
      "https://192.168.1.1/a",
      "https://172.16.0.1/a",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/a",
      "https://2130706433/a",
      "https://0x7f.0x0.0x0.0x1/a",
      "https://example.org:8443/a",
      "https://example.org/a\\b",
      "https://example.org/a<b>",
      "https://example.org/a\nb",
      "https://example.org/a\x00b",
      "https://example.org/%ZZ",
      "/relative/path",
      "?page=2",
    ];
    for (const url of invalid) {
      expect(resolvePublicSourceUrl(url), url).toBeNull();
    }
  });

  it("后续相对跳转基于已验页面解析并重新校验", () => {
    expect(
      resolveNextSourceUrl("https://example.org/news/article.htm", "sub.htm"),
    ).toMatchObject({
      ok: true,
      url: "https://example.org/news/sub.htm",
    });
    expect(
      resolveNextSourceUrl(
        "https://example.org/news/article.htm",
        "../other/page.htm",
      ),
    ).toMatchObject({
      ok: true,
      url: "https://example.org/other/page.htm",
    });
    expect(
      resolveNextSourceUrl(
        "https://example.org/news/article.htm",
        "https://other.edu.cn/notice",
      ),
    ).toMatchObject({
      ok: true,
      url: "https://other.edu.cn/notice",
    });
    expect(
      resolveNextSourceUrl(
        "https://example.org/news/article.htm",
        "http://example.org/downgrade",
      ),
    ).toMatchObject({ ok: false });
    expect(
      resolveNextSourceUrl(
        "https://example.org/news/article.htm",
        "//127.0.0.1/admin",
      ),
    ).toMatchObject({ ok: false });
    expect(
      resolveNextSourceUrl(
        "https://example.org/news/article.htm",
        "intent://open",
      ),
    ).toMatchObject({ ok: false });
  });

  it("拒绝重定向循环", () => {
    const chain = new Set(["https://example.org/a", "https://example.org/b"]);
    const res = resolveNextSourceUrl(
      "https://example.org/b",
      "https://example.org/a",
      chain,
    );
    expect(res).toMatchObject({ ok: false, reason: "redirect-loop" });
  });

  it("对齐 Java 边界规则：IDN、:000443 与非法斜杠/Scheme-relative", () => {
    const idn = resolvePublicSourceUrl("https://川农.中国/notice");
    expect(idn).not.toBeNull();
    expect(idn?.hostname.startsWith("xn--")).toBe(true);

    expect(
      resolvePublicSourceUrl("https://example.org:000443/a"),
    ).not.toBeNull();
    expect(resolvePublicSourceUrl("https:///example.org/path")).toBeNull();
    expect(
      resolveNextSourceUrl(
        "https://example.org/news/article.htm",
        "https:relative",
      ),
    ).toMatchObject({ ok: false });
    expect(
      resolveNextSourceUrl(
        "https://example.org/news/article.htm",
        "///example.org/path",
      ),
    ).toMatchObject({ ok: false });
  });
});
