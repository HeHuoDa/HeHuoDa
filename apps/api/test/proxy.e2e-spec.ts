import { jest } from "@jest/globals";
import { AuthClock } from "../src/auth/auth-clock.js";
import { createHttpAdapter } from "../src/config/http-adapter.js";
import { authTestApp } from "./auth-fixture.js";
import { schoolLoginFixture } from "./school-login-fixture.js";

describe("HTTP 来源预算的可信单层代理", () => {
  it("默认直接模式忽略客户端伪造转发头", async () => {
    const server = createHttpAdapter().getInstance();
    server.get("/ip", async (request) => ({ ip: request.ip }));
    try {
      const response = await server.inject({
        method: "GET",
        url: "/ip",
        remoteAddress: "192.0.2.10",
        headers: { "x-forwarded-for": "198.51.100.1" },
      });
      expect(response.json().ip).toBe("192.0.2.10");
    } finally {
      await server.close();
    }
  });
  it("隔离部署信任唯一代理，区分真实来源并只取最近一跳，不信任伪造前缀", async () => {
    const server = createHttpAdapter("172.20.0.0/16").getInstance();
    server.get("/ip", async (request) => ({ ip: request.ip }));
    try {
      for (const source of ["198.51.100.1", "198.51.100.2"]) {
        const response = await server.inject({
          method: "GET",
          url: "/ip",
          remoteAddress: "172.20.0.2",
          headers: { "x-forwarded-for": "203.0.113.99, " + source },
        });
        expect(response.json().ip).toBe(source);
      }
      for (const peer of ["192.0.2.10", "::ffff:192.0.2.10"]) {
        const response = await server.inject({
          method: "GET",
          url: "/ip",
          remoteAddress: peer,
          headers: { "x-forwarded-for": "198.51.100.1" },
        });
        expect(response.json().ip).toBe(peer);
      }
    } finally {
      await server.close();
    }
  });

  it("真实管理端登录限流按可信代理转发来源隔离计数，且不信任非指定最近一跳", async () => {
    const test = await authTestApp({
      API_TRUSTED_PROXY_CIDRS: "172.29.227.10/32",
      ADMIN_RATE_LOGIN_SOURCE: "1",
      ADMIN_RATE_LOGIN_ACCOUNT: "100",
      ADMIN_RATE_LOGIN_GLOBAL: "100",
    });
    // 固定同一限流窗口，避免请求跨真实时间的整分钟边界。
    const clock = jest
      .spyOn(test.app.get(AuthClock), "now")
      .mockReturnValue(new Date("2026-11-30T13:11:59.900Z"));
    try {
      const attempt = (username: string, remoteAddress: string, xff: string) =>
        test.request(
          "POST",
          "admin/auth/login",
          { username, password: "wrong-password" },
          { origin: "http://localhost:5173", "x-forwarded-for": xff },
          remoteAddress,
        );

      // 同一可信 Nginx 代理转发的两个不同客户端来源各自拥有独立预算
      expect(
        (await attempt("user-a", "172.29.227.10", "198.51.100.1")).statusCode,
      ).toBe(401);
      expect(
        (await attempt("user-b", "172.29.227.10", "198.51.100.1")).statusCode,
      ).toBe(429);
      expect(
        (await attempt("user-c", "172.29.227.10", "198.51.100.2")).statusCode,
      ).toBe(401);

      // 客户端伪造前缀不能绕过最近一跳来源限流
      expect(
        (await attempt("user-d", "172.29.227.10", "203.0.113.50, 198.51.100.1"))
          .statusCode,
      ).toBe(429);

      // 非指定最近一跳携带 X-Forwarded-For 时忽略转发头，按直连地址限流
      expect(
        (await attempt("user-e", "172.29.227.99", "198.51.100.3")).statusCode,
      ).toBe(401);
      expect(
        (await attempt("user-f", "172.29.227.99", "198.51.100.4")).statusCode,
      ).toBe(429);

      clock.mockReturnValue(new Date("2026-11-30T13:12:00.000Z"));
      expect(
        (await attempt("user-g", "172.29.227.10", "198.51.100.1")).statusCode,
      ).toBe(401);
    } finally {
      clock.mockRestore();
      await test.close();
    }
  });

  it("真实校园认证限流按可信代理转发来源隔离计数，且不信任伪造转发头", async () => {
    const test = await schoolLoginFixture({
      API_TRUSTED_PROXY_CIDRS: "172.29.227.10/32",
      CAMPUS_RATE_CHALLENGE_SOURCE: 1,
      CAMPUS_RATE_LOGIN_SOURCE: 1,
    });
    try {
      const challenge = (remoteAddress: string, xff: string) =>
        test.request(
          "POST",
          "auth/school/challenges",
          {},
          { origin: "https://h5.example", "x-forwarded-for": xff },
          remoteAddress,
        );

      expect(
        (await challenge("172.29.227.10", "198.51.100.11")).statusCode,
      ).toBe(201);
      expect(
        (await challenge("172.29.227.10", "198.51.100.11")).statusCode,
      ).toBe(429);
      expect(
        (await challenge("172.29.227.10", "198.51.100.12")).statusCode,
      ).toBe(201);
      expect(
        (await challenge("172.29.227.10", "203.0.113.50, 198.51.100.11"))
          .statusCode,
      ).toBe(429);

      expect(
        (await challenge("172.29.227.99", "198.51.100.13")).statusCode,
      ).toBe(201);
      expect(
        (await challenge("172.29.227.99", "198.51.100.14")).statusCode,
      ).toBe(429);
    } finally {
      await test.close();
    }
  });
});
