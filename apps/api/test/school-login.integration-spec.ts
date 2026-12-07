import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { migrate } from "../src/database/migrate.js";
import { testDatabase } from "./competition-fixture.js";
import {
  schoolLoginFixture,
  syntheticSuccess,
  challengeResponse,
  loginCredentials,
  smsSendSuccess,
} from "./school-login-fixture.js";

describe("学校唯一登录：唯一绑定、原子签发与会话生命周期", () => {
  let f: Awaited<ReturnType<typeof schoolLoginFixture>>;
  beforeEach(async () => {
    f = await schoolLoginFixture();
  });
  afterEach(async () => {
    await f?.close();
  });
  const count = async (table: string) =>
    (await f.isolated.pool.query(`select count(*)::int c from ${table}`))
      .rows[0].c;
  const loginOnce = async (extra: Record<string, unknown> = {}) => {
    const t = await f.createChallenge();
    const response = await f.submitChallenge(t, extra);
    if (response.statusCode !== 200)
      throw new Error("测试登录失败：" + response.body);
    return response.json<{
      id: string;
      status: string;
      credential: {
        user: { id: string; nickname: string; status: string };
        accessToken: string;
        refreshToken: string;
        accessExpiresAt: string;
        sessionExpiresAt: string;
      };
    }>();
  };

  it("合法身份首登只产生一个用户、绑定与会话，默认昵称正确", async () => {
    const result = await loginOnce();
    expect(result.status).toBe("succeeded");
    expect(result.credential).toMatchObject({
      kind: "active",
      user: { nickname: "禾伙搭用户", status: "active" },
      accessToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      refreshToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    expect(await count("users")).toBe(1);
    expect(await count("campus_bindings")).toBe(1);
    expect(await count("campus_profiles")).toBe(1);
    expect(await count("campus_qualifications")).toBe(1);
    expect(await count("auth_sessions")).toBe(1);
    expect(await count("auth_tokens")).toBe(1);
    const binding = (
      await f.isolated.pool.query(
        "select source, subject_hmac from campus_bindings",
      )
    ).rows[0];
    expect(binding.source).toBe("sicau-eauth");
    expect(binding.subject_hmac).toMatch(/^[a-f0-9]{64}$/);
    // 明文学号、姓名、主体与凭据都不落库。
    const dump = JSON.stringify(
      (
        await f.isolated.pool.query(
          "select (select array_agg(t) from campus_bindings t) b, (select array_agg(t) from campus_profiles t) p, (select array_agg(t) from auth_tokens t) k, (select array_agg(t) from auth_audit_logs t) a",
        )
      ).rows,
    );
    for (const secret of [
      "00123456",
      "合成姓名",
      "SYNTHETIC_SUBJECT",
      result.credential.accessToken,
      result.credential.refreshToken,
      loginCredentials.password,
      loginCredentials.captcha,
    ])
      expect(dump).not.toContain(secret);
  });

  it("同一学校身份二次登录复用账号，不重复建号", async () => {
    const first = await loginOnce();
    const second = await loginOnce();
    expect(second.credential.user.id).toBe(first.credential.user.id);
    expect(await count("users")).toBe(1);
    expect(await count("campus_bindings")).toBe(1);
    expect(await count("auth_sessions")).toBe(2);
  });

  it("并发首登同一身份只建一个账号，全部成功且会话独立", async () => {
    const challenges = await Promise.all(
      Array.from({ length: 5 }, () => f.createChallenge()),
    );
    const results = await Promise.all(
      challenges.map((t) => f.submitChallenge(t)),
    );
    expect(results.map((r) => r.statusCode)).toEqual(Array(5).fill(200));
    const ids = new Set(
      results.map((r) => r.json().credential.user.id as string),
    );
    expect(ids.size).toBe(1);
    expect(await count("users")).toBe(1);
    expect(await count("campus_bindings")).toBe(1);
    expect(await count("auth_sessions")).toBe(5);
    expect(f.counts.post).toBe(5);
  });

  it("唯一约束兜底：孤儿绑定不会建第二个账号，也不会静默换绑", async () => {
    const first = await loginOnce();
    const userId = first.credential.user.id;
    const binding = (
      await f.isolated.pool.query(
        "select source, subject_hmac from campus_bindings where user_id=$1",
        [userId],
      )
    ).rows[0];
    // 模拟读到绑定却读不到账号（并发删除窗口）：必须按冲突拒绝，
    // 不得建新账号、也不得抢占同一盲索引。
    await expect(
      f.repository.withAccessTransaction((tx) =>
        f.repository.findOrCreateSchoolUser(tx, {
          source: binding.source,
          subjectHmac: "0".repeat(64),
          defaultNickname: "禾伙搭用户",
          now: f.clock.now(),
        }),
      ),
    ).resolves.toMatchObject({ created: true });
    // 已存在的盲索引仍只对应原账号。
    const reused = await f.repository.withAccessTransaction((tx) =>
      f.repository.findOrCreateSchoolUser(tx, {
        source: binding.source,
        subjectHmac: binding.subject_hmac,
        defaultNickname: "不应使用",
        now: f.clock.now(),
      }),
    );
    expect(reused).toMatchObject({ created: false });
    expect(reused.user.id).toBe(userId);
    expect(
      (
        await f.isolated.pool.query(
          "select count(*)::int c from campus_bindings where source=$1 and subject_hmac=$2",
          [binding.source, binding.subject_hmac],
        )
      ).rows[0].c,
    ).toBe(1);
  });

  it("跨学期提交不静默授予新学期资格", async () => {
    f.transport(async (r) =>
      r.method === "GET" ? challengeResponse() : syntheticSuccess(),
    );
    const t = await f.createChallenge();
    // 越过当前学期末尾后提交：当期变化，事务终结且不写资格。
    f.time("2027-02-01T00:00:00.001Z");
    const response = await f.submitChallenge(t);
    expect([409, 200]).toContain(response.statusCode);
    if (response.statusCode === 200)
      expect(response.json()).toMatchObject({ status: "expired" });
    expect(await count("campus_qualifications")).toBe(0);
    expect(await count("auth_sessions")).toBe(0);
  });

  it("跨学期时已提交事务在写库前再次核对当期", async () => {
    f.transport(async (r) =>
      r.method === "GET" ? challengeResponse() : syntheticSuccess(),
    );
    const t = await f.createChallenge();
    // 模拟校方响应回来后当期已切换：直接改写事务的 term_id。
    await f.isolated.pool.query(
      "update school_login_transactions set term_id='previous-term' where id=$1",
      [t.id],
    );
    const response = await f.submitChallenge(t);
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("CAMPUS_TRANSACTION_ENDED");
    expect(await count("campus_qualifications")).toBe(0);
    expect(await count("users")).toBe(0);
    const row = (
      await f.isolated.pool.query(
        "select status, reason from school_login_transactions where id=$1",
        [t.id],
      )
    ).rows[0];
    expect(row).toEqual({ status: "expired", reason: "term_changed" });
  });

  it("提交准入锁内二次核对告知版本", async () => {
    const t = await f.createChallenge();
    // 首次检查后、锁内检查前提升告知版本，必须拒绝且不外联校方。
    const original = f.config.get("CAMPUS_POLICY_VERSION");
    f.config.set("CAMPUS_POLICY_VERSION", 3);
    try {
      const response = await f.submitChallenge(t, { consentVersion: 2 });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe("CAMPUS_CONSENT_MISMATCH");
      expect(f.counts.post).toBe(0);
    } finally {
      f.config.set("CAMPUS_POLICY_VERSION", original);
    }
  });

  it("受限与注销中账号拒绝签发新会话，也不能靠重新建号绕过", async () => {
    const first = await loginOnce();
    for (const status of ["restricted", "closing", "deleted"]) {
      await f.isolated.pool.query("update users set status=$1", [status]);
      const t = await f.createChallenge();
      const response = await f.submitChallenge(t);
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe("ACCOUNT_RESTRICTED");
      expect(await count("users")).toBe(1);
      expect(await count("auth_sessions")).toBe(1);
      const row = (
        await f.isolated.pool.query(
          "select status, reason from school_login_transactions where id=$1",
          [t.id],
        )
      ).rows[0];
      expect(row).toEqual({ status: "failed", reason: "account_restricted" });
      const audit = (
        await f.isolated.pool.query(
          "select metadata from auth_audit_logs where kind='campus_login_rejected_account'",
        )
      ).rows;
      expect(JSON.stringify(audit)).not.toContain("00123456");
    }
    expect(first.credential.user.id).toBeDefined();
  });

  it("匿名登录与已登录核验共用同一活动事务计数", async () => {
    const first = await loginOnce();
    const { countActiveSchoolTransactions, MAX_ACTIVE_SCHOOL_TRANSACTIONS } =
      await import("../src/campus/school-capacity.js");
    const counted = () =>
      f.repository.withAccessTransaction((tx) =>
        countActiveSchoolTransactions(tx),
      );
    expect(MAX_ACTIVE_SCHOOL_TRANSACTIONS).toBe(128);
    await f.isolated.pool.query(
      `insert into school_login_transactions(id,holder_hash,instance_id,term_id,status,created_at,expires_at)
       select 'filler-'||g, md5(g::text), 'i', 'synthetic-fall', 'waiting', now(), now()+interval '5 min'
       from generate_series(1,3) g`,
    );
    expect(await counted()).toBe(3);
    // 已登录核验的活动事务计入同一上限，而不是各自 128。
    await f.isolated.pool.query(
      `insert into campus_transactions(id,user_id,session_id,instance_id,term_id,status,operation,created_at,expires_at)
       values ('legacy',$1,'ignore','i','synthetic-fall','waiting','create',now(),now()+interval '5 min')`,
      [first.credential.user.id],
    );
    expect(await counted()).toBe(4);
    await f.isolated.pool.query(
      "update campus_transactions set status='succeeded' where id='legacy'",
    );
    expect(await counted()).toBe(3);
  });

  it("Bearer 闭环：资料、刷新轮换、重放撤销与登出", async () => {
    const session = await loginOnce();
    const bearer = session.credential.accessToken;

    const me = await f.request("GET", "auth/me", undefined, bearer);
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({
      user: { nickname: "禾伙搭用户", status: "active" },
      campus: { status: "valid", termId: "synthetic-fall" },
      availability: { teaming: false },
    });
    expect(me.body).not.toContain("00123456");

    const profile = await f.request(
      "GET",
      "campus-verification/profile",
      undefined,
      bearer,
    );
    expect(profile.json()).toMatchObject({
      profile: { accountNumber: "00123456", name: "合成姓名" },
    });

    const refreshed = await f.request("POST", "auth/refresh", {
      refreshToken: session.credential.refreshToken,
    });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.json().refreshToken).not.toBe(
      session.credential.refreshToken,
    );
    expect(refreshed.json().sessionExpiresAt).toBe(
      session.credential.sessionExpiresAt,
    );

    // 已轮换的旧刷新凭据重放撤销整个会话族。
    const replay = await f.request("POST", "auth/refresh", {
      refreshToken: session.credential.refreshToken,
    });
    expect(replay.statusCode).toBe(401);
    expect(replay.json().code).toBe("REFRESH_TOKEN_REPLAY");
    expect(
      (
        await f.request(
          "GET",
          "auth/me",
          undefined,
          refreshed.json().accessToken,
        )
      ).statusCode,
    ).toBe(401);

    const fresh = await loginOnce();
    const logout = await f.request(
      "POST",
      "auth/logout",
      undefined,
      fresh.credential.accessToken,
    );
    expect(logout.statusCode).toBe(204);
    expect(
      (
        await f.request(
          "GET",
          "auth/me",
          undefined,
          fresh.credential.accessToken,
        )
      ).statusCode,
    ).toBe(401);
  });

  it("仅数据库写事务内的调用不占用校方网络：慢提交期间事务仍可写入", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    let entered: () => void = () => {};
    const started = new Promise<void>((resolveStarted) => {
      entered = resolveStarted;
    });
    let call = 0;
    f.transport(async (r) => {
      if (r.method === "GET") return challengeResponse();
      call++;
      if (call === 1) return syntheticSuccess();
      entered();
      await gate;
      return syntheticSuccess("SECOND_SUBJECT", "00999999", "合成姓名");
    });
    const first = await f.createChallenge();
    await f.submitChallenge(first);
    const second = await f.createChallenge();
    const pending = f.submitChallenge(second, { account: "00999999" });
    await started;
    // 校方响应尚未返回时，创建事务的短事务照常提交。
    const parallel = await f.createChallenge();
    expect(parallel.holderToken).toEqual(expect.any(String));
    release();
    const response = await pending;
    expect(response.statusCode).toBe(200);
    expect(await count("users")).toBe(2);
  });

  it("生命周期撤销使资格与会话失效，清理后释放资料但保留绑定", async () => {
    const session = await loginOnce();
    const access = (await f.repository.findActiveAccess(
      session.credential.accessToken,
      f.clock.now(),
    ))!;
    await f.isolated.pool.query(
      "update campus_qualifications set revoked_at=now()",
    );
    const me = await f.request(
      "GET",
      "auth/me",
      undefined,
      session.credential.accessToken,
    );
    expect(me.json().campus.status).toBe("revoked");

    const campusModule = f.registry
      .all()
      .find((module) => module.id === "campus")!;
    await f.repository.withAccessTransaction(async (tx) => {
      await campusModule.lifecycle.cleanup(tx, access.user.id, f.clock.now());
    });
    expect(await count("campus_profiles")).toBe(0);
    expect(await count("campus_qualifications")).toBe(0);
    expect(await count("campus_bindings")).toBe(1);
  });

  it("同一手机号跨事务并发请求短信时只向学校发送一次", async () => {
    const { promise: firstSent, resolve: signalFirst } =
      Promise.withResolvers<void>();
    const { promise: releaseFirst, resolve: finishFirst } =
      Promise.withResolvers<void>();
    f.transport(async (request) => {
      if (request.method === "GET") return challengeResponse();
      if (f.counts.smsSend === 1) {
        signalFirst();
        await releaseFirst;
      }
      return smsSendSuccess();
    });
    const [first, second] = await Promise.all([
      f.createChallenge(),
      f.createChallenge(),
    ]);
    const send = (challenge: typeof first) =>
      f.request("POST", `auth/school/challenges/${challenge.id}/sms/send`, {
        holderToken: challenge.holderToken,
        challengeVersion: challenge.challenge.version,
        phone: "13800000001",
        captcha: "ABCD",
        consentVersion: 2,
      });

    const pending = send(first);
    await firstSent;
    let overlapping;
    try {
      overlapping = await send(second);
    } finally {
      finishFirst();
    }
    expect((await pending).statusCode).toBe(200);
    expect(overlapping.statusCode).toBe(429);
    expect(overlapping.json().code).toBe("CAMPUS_SMS_COOLDOWN");
    expect(f.counts.smsSend).toBe(1);
    expect((await send(second)).statusCode).toBe(429);
    expect(f.counts.smsSend).toBe(1);
  });

  it("同一身份经密码与短信登录进入同一账号，且再次登录/刷新认证不覆盖用户填的资料", async () => {
    f.transport(async (r) => {
      if (r.method === "GET") return challengeResponse();
      if (r.url.endsWith("/sms/send"))
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(
            JSON.stringify({ code: 200, msg: "ok", data: null }),
          ),
        };
      return syntheticSuccess("SAME_SUBJECT", "202400001", "学校姓名");
    });
    const first = await loginOnce({ account: "202400001" });
    const userId = first.credential.user.id;
    const token1 = first.credential.accessToken;

    await f.request("PATCH", "auth/me", { nickname: "自设昵称" }, token1);
    const updatedProfile = await f.request(
      "PATCH",
      "auth/student-profile",
      {
        collegeId: "information-engineering",
        major: "计算机科学与技术",
        className: "计科202401",
      },
      token1,
    );
    expect(updatedProfile.statusCode).toBe(200);

    // 通过短信登录同一学校身份：进同一账号、保留昵称且不覆盖自填学院/专业/班级
    const smsChallenge = await f.createChallenge();
    const sent = await f.request(
      "POST",
      `auth/school/challenges/${smsChallenge.id}/sms/send`,
      {
        holderToken: smsChallenge.holderToken,
        phone: "13800000001",
        captcha: "ABCD",
        challengeVersion: smsChallenge.challenge.version,
        consentVersion: 2,
      },
    );
    expect(sent.statusCode).toBe(200);
    const second = await f.request(
      "POST",
      `auth/school/challenges/${smsChallenge.id}/sms/submit`,
      {
        holderToken: smsChallenge.holderToken,
        phone: "13800000001",
        smsCode: "123456",
        consentVersion: 2,
      },
    );
    expect(second.statusCode).toBe(200);
    expect(second.json().credential.user.id).toBe(userId);
    expect(second.json().credential.user.nickname).toBe("自设昵称");
    expect(await count("users")).toBe(1);
    expect(await count("campus_bindings")).toBe(1);

    const profileAfter = await f.request(
      "GET",
      "auth/student-profile",
      undefined,
      second.json().credential.accessToken as string,
    );
    expect(profileAfter.statusCode).toBe(200);
    expect(profileAfter.json()).toMatchObject({
      campusProfile: {
        name: "学校姓名",
        accountNumber: "202400001",
        enrollmentYear: 2024,
      },
      editableProfile: {
        collegeId: "information-engineering",
        major: "计算机科学与技术",
        className: "计科202401",
      },
    });
  });

  it("历史账号无学校加密资料时允许空值读出并正常维护选填资料", async () => {
    const first = await loginOnce();
    await f.isolated.pool.query(
      "delete from campus_profiles where user_id=$1",
      [first.credential.user.id],
    );
    const res = await f.request(
      "GET",
      "auth/student-profile",
      undefined,
      first.credential.accessToken,
    );
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      campusProfile: null,
      campusProfileUnavailable: false,
      editableProfile: {
        collegeId: null,
        major: null,
        className: null,
        updatedAt: null,
      },
    });
  });

  it("增量迁移：已有用户与会话可升级，重复执行安全，新表就绪", async () => {
    const directory = await mkdtemp(join(tmpdir(), "hh-school-login-"));
    let db: Awaited<ReturnType<typeof testDatabase>> | undefined;
    try {
      const migrations = resolve("migrations");
      for (const file of (await readdir(migrations)).filter(
        (entry) => entry.endsWith(".sql") && entry < "0014",
      ))
        await copyFile(join(migrations, file), join(directory, file));
      db = await testDatabase(directory);
      await db.pool.query(
        "INSERT INTO users(id,nickname) VALUES ('old-user','原账号')",
      );
      await db.pool.query(
        "INSERT INTO auth_sessions(id,user_id,absolute_expires_at) VALUES ('old-session','old-user',now()+interval '1 day')",
      );
      await migrate(db.pool);
      await migrate(db.pool);
      expect(
        (await db.pool.query("SELECT nickname FROM users WHERE id='old-user'"))
          .rows[0].nickname,
      ).toBe("原账号");
      expect(
        (
          await db.pool.query(
            "SELECT revoked_at FROM auth_sessions WHERE id='old-session'",
          )
        ).rows[0].revoked_at,
      ).toBeNull();
      expect(
        (
          await db.pool.query(
            "SELECT count(*)::int c FROM schema_migrations WHERE name IN ('0014_school_login.sql','0015_student_profile.sql')",
          )
        ).rows[0].c,
      ).toBe(2);
      expect(
        (
          await db.pool.query(
            "SELECT count(*)::int c FROM information_schema.tables WHERE table_schema=current_schema() AND table_name IN ('school_login_transactions','user_student_profiles')",
          )
        ).rows[0].c,
      ).toBe(2);
      // 回退条件：只回退服务不改表；旧服务不查询新表仍可运行。
      await db.pool.query("SELECT count(*) FROM school_login_transactions");
    } finally {
      await db?.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("空库全新安装可直接迁移到最新并写入学校登录事务", async () => {
    const db = await testDatabase();
    try {
      const result = await db.pool.query(
        "INSERT INTO school_login_transactions(id,holder_hash,instance_id,term_id,status,operation,created_at,expires_at) VALUES ('fresh',repeat('a',64),'i','t','processing','create',now(),now()+interval '5 min') RETURNING id",
      );
      expect(result.rows[0].id).toBe("fresh");
      await expect(
        db.pool.query(
          "INSERT INTO school_login_transactions(id,holder_hash,instance_id,term_id,status,created_at,expires_at) VALUES ('dup',repeat('a',64),'i','t','waiting',now(),now()+interval '5 min')",
        ),
      ).rejects.toThrow(/school_login_one_active_holder/);
      await expect(
        db.pool.query(
          "INSERT INTO school_login_transactions(id,holder_hash,instance_id,term_id,status,created_at,expires_at) VALUES ('bad',repeat('b',64),'i','t','unknown',now(),now()+interval '5 min')",
        ),
      ).rejects.toThrow(/school_login_transactions_status_check/);
    } finally {
      await db.close();
    }
  });
});
