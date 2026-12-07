import { randomUUID } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron } from "@nestjs/schedule";
import { and, eq, inArray, lt } from "drizzle-orm";
import {
  SchoolAuthClient,
  SchoolAuthError,
  type AuthChallenge,
  type AuthIdentity,
} from "@hehuoda/sicau-connectors/auth";
import { AuthClock } from "../auth/auth-clock.js";
import {
  DEFAULT_NICKNAME,
  SCHOOL_LOGIN_LIMITS,
  type UserStatus,
} from "../auth/auth.constants.js";
import {
  accessExpiry,
  AuthRepository,
  type UserRecord,
} from "../auth/auth.repository.js";
import {
  generateH5TokenPair,
  generateToken,
  generateTokenPair,
  hashToken,
} from "../auth/auth-token.js";
import {
  assertConfiguredH5Security,
  assertNativeClientBoundary,
  buildConfiguredH5Cookie,
} from "../auth/h5-security.js";
import { createApiError } from "../common/api-error.js";
import {
  lockAccessTransaction,
  type AccessTransaction,
} from "../database/access-transaction.js";
import { DatabaseService } from "../database/database.service.js";
import {
  campusAuditLogs,
  campusProfiles,
  campusQualifications,
  schoolLoginTransactions,
} from "../database/schema.js";
import { consumeBudget, peekCooldownSeconds } from "./budget.js";
import {
  CAMPUS_SETTING_KEYS,
  campusSettings,
  currentTerm,
  sealProfile,
  subjectIndex,
} from "./campus.config.js";
import { safeSchoolReason, schoolApiError } from "./school-errors.js";
import {
  countActiveSchoolTransactions,
  MAX_ACTIVE_SCHOOL_TRANSACTIONS,
  MAX_SCHOOL_UPSTREAM_IN_FLIGHT,
  schoolCapacity,
} from "./school-capacity.js";

const SOURCE = "sicau-eauth";
const ACTIVE = ["waiting", "processing"];
const TRANSACTION_TTL_MS = 300_000;
const SMS_COOLDOWN_MS = 60_000;
const SMS_MAX_ATTEMPTS = 3;

type Transaction = typeof schoolLoginTransactions.$inferSelect;
interface LiveTransaction {
  holderHash: string;
  handle?: string;
  controller: AbortController;
  smsPhone?: string;
  smsCooldownUntil?: number;
  smsAttempts: number;
}

export interface SchoolLoginTransactionView {
  id: string;
  status: string;
  expiresAt: string;
  reason: string | null;
}
export interface SchoolLoginChallengeView extends SchoolLoginTransactionView {
  holderToken: string;
  challenge: { version: string; imageDataUrl: string; expiresAt: string };
}
export interface SchoolLoginCredentialView {
  id: string;
  status: string;
  expiresAt: string;
  reason: string | null;
  credential?: {
    kind: "active";
    user: { id: string; nickname: string; status: UserStatus };
    accessToken: string;
    refreshToken: string;
    accessExpiresAt: string;
    sessionExpiresAt: string;
  };
}
export interface SchoolLoginSubmitInput {
  account: string;
  password: string;
  captcha: string;
  challengeVersion: string;
  consentVersion: number;
}
export interface SchoolLoginSmsSendInput {
  phone: string;
  captcha: string;
  challengeVersion: string;
  consentVersion: number;
}
export interface SchoolLoginSmsSendView extends SchoolLoginTransactionView {
  challengeVersion: string;
  cooldownSeconds: number;
  resendAvailableAt: string;
}
export interface SchoolLoginSmsSubmitInput {
  phone: string;
  smsCode: string;
  consentVersion: number;
}

/**
 * 川农统一身份认证匿名登录：持凭证事务 → 验证码 → 提交 → 原子建号并签发会话。
 *
 * 安全边界：
 * - 平台账号在学校确认身份前不存在，事务不引用 users，持有凭证只存 SHA-256 摘要；
 * - 学校 HTTP 永远在数据库事务外，事务内只做短写入，绝不占用连接等校方响应；
 * - 密码、验证码、明文学号与校方原报文不落库、不写审计、不写日志；
 * - 同一 (source,subject_hmac) 由唯一约束与咨询锁保证并发首登只有一个账号。
 */
@Injectable()
export class SchoolLoginService implements OnApplicationShutdown {
  private readonly logger = new Logger(SchoolLoginService.name);
  private readonly instanceId = randomUUID();
  private readonly live = new Map<string, LiveTransaction>();
  private readonly pendingSmsPhones = new Set<string>();
  private shuttingDown = false;

  constructor(
    private readonly database: DatabaseService,
    private readonly config: ConfigService,
    private readonly clock: AuthClock,
    private readonly school: SchoolAuthClient,
    private readonly repository: AuthRepository,
  ) {}

  private settings() {
    return campusSettings(
      Object.fromEntries(
        CAMPUS_SETTING_KEYS.map((key) => [key, this.config.get(key)]),
      ),
    );
  }

  // 与已登录核验共用 #133 的统一锁；学校网络永远在锁外。
  private transaction<T>(
    run: (tx: AccessTransaction) => Promise<T>,
  ): Promise<T> {
    return this.database.db.transaction(async (tx) => {
      await lockAccessTransaction(tx);
      return run(tx);
    });
  }

  private requireEnabled(now: Date) {
    const settings = this.settings(),
      term = currentTerm(settings, now);
    if (!settings.enabled || !term || this.shuttingDown)
      throw createApiError(
        503,
        "CAMPUS_VERIFICATION_UNAVAILABLE",
        "统一身份认证暂未开放",
      );
    return { settings, term };
  }

  private assertConsent(version: number) {
    const expected = this.settings().policyVersion;
    if (version !== expected)
      throw createApiError(
        400,
        "CAMPUS_CONSENT_MISMATCH",
        "请确认当前统一身份认证说明",
        { currentVersion: expected },
      );
  }

  // 拒绝的请求不转发校方；来源按可信客户端 IP 的 HMAC 索引，提交与短信按学号/手机号盲索引。
  private async budget(
    kind: "challenge" | "submit" | "sms-send",
    ip: string,
    account?: string,
  ) {
    const settings = this.settings();
    const windowMs = kind === "challenge" ? 60_000 : 900_000;
    const limit = (name: string, fallback: number) =>
      this.config.get<number>(name, fallback);
    const scopes: Array<[string, string, number]> = [
      [
        "GLOBAL",
        "all",
        kind === "challenge"
          ? limit("CAMPUS_RATE_LOGIN_GLOBAL", SCHOOL_LOGIN_LIMITS.global)
          : limit(
              "CAMPUS_RATE_SUBMIT_GLOBAL",
              SCHOOL_LOGIN_LIMITS.submitGlobal,
            ),
      ],
      [
        "SOURCE",
        subjectIndex(settings, "login-rate-source", ip),
        kind === "challenge"
          ? limit("CAMPUS_RATE_LOGIN_SOURCE", SCHOOL_LOGIN_LIMITS.source)
          : limit(
              "CAMPUS_RATE_SUBMIT_SOURCE",
              SCHOOL_LOGIN_LIMITS.submitSource,
            ),
      ],
    ];
    if (account !== undefined)
      scopes.push([
        "ACCOUNT",
        subjectIndex(settings, "login-rate-account", account),
        limit("CAMPUS_RATE_LOGIN_ACCOUNT", SCHOOL_LOGIN_LIMITS.account),
      ]);
    const allowed = await this.transaction(async (tx) => {
      const now = this.clock.now();
      let ok = true;
      for (const [scope, subject, scopeLimit] of scopes) {
        const hit = await consumeBudget(tx, {
          kind: `login-${kind}`,
          scope,
          subject,
          limit: scopeLimit,
          windowMs,
          now,
        });
        ok = hit && ok;
      }
      return ok;
    });
    if (!allowed)
      throw createApiError(
        429,
        "CAMPUS_RATE_LIMITED",
        "统一身份认证请求过于频繁，请稍后重试",
      );
  }

  private async upstream<T>(run: () => Promise<T>): Promise<T> {
    // 与已登录核验共享同一份在途预算（单实例部署）。
    return schoolCapacity.run(MAX_SCHOOL_UPSTREAM_IN_FLIGHT, run);
  }

  private drop(id: string) {
    const live = this.live.get(id);
    if (!live) return;
    live.controller.abort();
    if (live.handle) this.school.destroy(live.handle);
    this.live.delete(id);
  }

  private view(row: Transaction): SchoolLoginTransactionView {
    return {
      id: row.id,
      status: row.status,
      expiresAt: row.expiresAt.toISOString(),
      reason: row.reason,
    };
  }

  // 持有凭证不命中、事务不存在一律 404，不泄露事务是否存在。
  private async owned(
    tx: AccessTransaction,
    id: string,
    holderHash: string,
  ): Promise<Transaction> {
    const [row] = await tx
      .select()
      .from(schoolLoginTransactions)
      .where(
        and(
          eq(schoolLoginTransactions.id, id),
          eq(schoolLoginTransactions.holderHash, holderHash),
        ),
      );
    if (!row)
      throw createApiError(
        404,
        "CAMPUS_TRANSACTION_NOT_FOUND",
        "认证事务不存在",
      );
    return row;
  }

  private async terminate(
    tx: AccessTransaction,
    row: Transaction,
    status: string,
    reason: string,
    now: Date,
  ): Promise<Transaction> {
    const [updated] = await tx
      .update(schoolLoginTransactions)
      .set({
        status,
        reason,
        operation: null,
        challengeVersion: null,
        finishedAt: now,
      })
      .where(eq(schoolLoginTransactions.id, row.id))
      .returning();
    return updated!;
  }

  private async fail(id: string, reason: string, requestId: string) {
    await this.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(schoolLoginTransactions)
        .where(eq(schoolLoginTransactions.id, id));
      if (!row || !ACTIVE.includes(row.status)) return;
      const now = this.clock.now();
      await this.terminate(tx, row, "failed", reason, now);
      // 匿名事务没有平台账号，只能用不带用户引用的认证审计记录安全原因。
      await this.repository.recordAudit(
        {
          kind: "campus_login_failed",
          requestId,
          metadata: { reason },
          now,
        },
        tx,
      );
    });
  }

  private async acceptChallenge(
    id: string,
    holderHash: string,
    challenge: AuthChallenge,
    holderToken: string,
  ): Promise<SchoolLoginChallengeView> {
    return this.transaction(async (tx) => {
      const row = await this.owned(tx, id, holderHash),
        now = this.clock.now();
      this.requireEnabled(now);
      if (
        row.status !== "processing" ||
        !["create", "refresh"].includes(row.operation ?? "") ||
        now >= row.expiresAt ||
        !this.live.has(id)
      )
        throw createApiError(
          409,
          "CAMPUS_TRANSACTION_ENDED",
          "认证事务已结束，请重新发起",
        );
      const [updated] = await tx
        .update(schoolLoginTransactions)
        .set({
          status: "waiting",
          operation: null,
          challengeVersion: challenge.challengeVersion,
        })
        .where(eq(schoolLoginTransactions.id, id))
        .returning();
      return {
        ...this.view(updated!),
        holderToken,
        challenge: {
          version: challenge.challengeVersion,
          imageDataUrl: challenge.imageDataUrl,
          expiresAt: new Date(
            Math.min(challenge.expiresAt, row.expiresAt.getTime()),
          ).toISOString(),
        },
      };
    });
  }

  /** 匿名客户端申请短期认证事务并取得验证码与不可猜测的持有凭证。 */
  async create(
    ip: string,
    requestId: string,
  ): Promise<SchoolLoginChallengeView> {
    await this.maintain();
    this.requireEnabled(this.clock.now());
    await this.budget("challenge", ip);
    const holderToken = generateToken();
    const holderHash = hashToken(holderToken);
    const row = await this.transaction(async (tx) => {
      const now = this.clock.now();
      this.requireEnabled(now);
      if (
        (await countActiveSchoolTransactions(tx)) >=
        MAX_ACTIVE_SCHOOL_TRANSACTIONS
      )
        throw createApiError(
          503,
          "CAMPUS_SESSION_CAPACITY",
          "统一身份认证服务繁忙",
        );
      const id = randomUUID();
      const [created] = await tx
        .insert(schoolLoginTransactions)
        .values({
          id,
          holderHash,
          instanceId: this.instanceId,
          termId: this.requireEnabled(now).term.id,
          status: "processing",
          operation: "create",
          createdAt: now,
          expiresAt: new Date(now.getTime() + TRANSACTION_TTL_MS),
        })
        .returning();
      this.live.set(id, {
        holderHash,
        controller: new AbortController(),
        smsAttempts: 0,
      });
      return created!;
    });
    try {
      const live = this.live.get(row.id)!;
      const challenge = await this.upstream(() =>
        this.school.createChallenge({
          ttlMs: Math.max(
            1,
            row.expiresAt.getTime() - this.clock.now().getTime(),
          ),
          signal: live.controller.signal,
        }),
      );
      live.handle = challenge.handle;
      return await this.acceptChallenge(
        row.id,
        holderHash,
        challenge,
        holderToken,
      );
    } catch (error) {
      try {
        await this.fail(row.id, safeSchoolReason(error), requestId);
      } finally {
        this.drop(row.id);
      }
      throw schoolApiError(error);
    }
  }

  /** 刷新验证码；不延长总期限，也不重建持有凭证。 */
  async refreshChallenge(
    id: string,
    holderToken: string,
    ip: string,
    requestId: string,
  ): Promise<SchoolLoginChallengeView> {
    await this.maintain();
    this.requireEnabled(this.clock.now());
    const holderHash = hashToken(holderToken);
    await this.transaction(async (tx) => {
      const row = await this.owned(tx, id, holderHash);
      if (row.status !== "waiting")
        throw createApiError(
          409,
          "CAMPUS_TRANSACTION_BUSY",
          "认证事务当前不可刷新",
        );
    });
    await this.budget("challenge", ip);
    await this.transaction(async (tx) => {
      const row = await this.owned(tx, id, holderHash);
      if (row.status !== "waiting")
        throw createApiError(
          409,
          "CAMPUS_TRANSACTION_BUSY",
          "认证事务当前不可刷新",
        );
      await tx
        .update(schoolLoginTransactions)
        .set({
          status: "processing",
          operation: "refresh",
          challengeVersion: null,
        })
        .where(eq(schoolLoginTransactions.id, id));
    });
    try {
      const live = this.live.get(id);
      if (!live?.handle) throw new SchoolAuthError("invalid_session");
      const challenge = await this.upstream(() =>
        this.school.refreshChallenge(live.handle!, live.controller.signal),
      );
      return await this.acceptChallenge(id, holderHash, challenge, holderToken);
    } catch (error) {
      try {
        await this.fail(id, safeSchoolReason(error), requestId);
      } finally {
        this.drop(id);
      }
      throw schoolApiError(error);
    }
  }

  assertH5Security(headers: IncomingHttpHeaders): void {
    assertConfiguredH5Security(this.config, headers);
  }

  assertNativeBoundary(headers: IncomingHttpHeaders): void {
    assertNativeClientBoundary(headers);
  }

  buildH5Cookie(refreshToken: string, sessionExpiresAt: Date): string {
    return buildConfiguredH5Cookie(
      this.config,
      this.clock.now(),
      refreshToken,
      sessionExpiresAt,
    );
  }

  private async restoreWaiting(id: string, clearChallenge: boolean) {
    await this.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(schoolLoginTransactions)
        .where(eq(schoolLoginTransactions.id, id));
      if (!row || row.status !== "processing") return;
      await tx
        .update(schoolLoginTransactions)
        .set({
          status: "waiting",
          operation: null,
          ...(clearChallenge ? { challengeVersion: null } : {}),
        })
        .where(eq(schoolLoginTransactions.id, id));
    });
  }

  /**
   * 校验图形验证码并请求校方发送登录短信；不泄露手机号是否绑定，且成功发送后记录 60 秒冷却。
   */
  async sendSms(
    id: string,
    holderToken: string,
    input: SchoolLoginSmsSendInput,
    ip: string,
    requestId: string,
  ): Promise<SchoolLoginSmsSendView> {
    await this.maintain();
    const holderHash = hashToken(holderToken);
    const phone = input.phone.trim();
    await this.transaction(async (tx) => {
      const row = await this.owned(tx, id, holderHash);
      if (row.status !== "waiting")
        throw createApiError(
          409,
          "CAMPUS_TRANSACTION_BUSY",
          "认证事务当前不可发送短信",
        );
      if (row.challengeVersion !== input.challengeVersion)
        throw createApiError(409, "CAMPUS_STALE_CHALLENGE", "验证码版本已变化");
    });
    const settings = this.requireEnabled(this.clock.now()).settings;
    this.assertConsent(input.consentVersion);
    const phoneCooldownSubject = subjectIndex(
      settings,
      "login-sms-cooldown",
      phone,
    );
    // 同一号码的发送须等在途请求落库，学校网络仍在数据库锁外。
    if (this.pendingSmsPhones.has(phoneCooldownSubject))
      throw createApiError(
        429,
        "CAMPUS_SMS_COOLDOWN",
        "短信请求正在处理，请稍后再试",
        { retryAfterSeconds: 1 },
      );
    this.pendingSmsPhones.add(phoneCooldownSubject);
    try {
      return await this.sendSmsWithCooldown(
        id,
        holderHash,
        { ...input, phone },
        ip,
        requestId,
        phoneCooldownSubject,
      );
    } finally {
      this.pendingSmsPhones.delete(phoneCooldownSubject);
    }
  }

  private async sendSmsWithCooldown(
    id: string,
    holderHash: string,
    input: SchoolLoginSmsSendInput,
    ip: string,
    requestId: string,
    phoneCooldownSubject: string,
  ): Promise<SchoolLoginSmsSendView> {
    const { phone } = input;
    const cooldownSeconds = await this.transaction(async (tx) => {
      const now = this.clock.now();
      const live = this.live.get(id);
      const localRemaining =
        live?.smsCooldownUntil && now.getTime() < live.smsCooldownUntil
          ? Math.max(
              1,
              Math.ceil((live.smsCooldownUntil - now.getTime()) / 1000),
            )
          : 0;
      const dbRemaining = await peekCooldownSeconds(tx, {
        kind: "login-sms-cooldown",
        scope: "PHONE",
        subject: phoneCooldownSubject,
        windowMs: SMS_COOLDOWN_MS,
        now,
      });
      return Math.max(localRemaining, dbRemaining);
    });
    if (cooldownSeconds > 0) {
      throw createApiError(
        429,
        "CAMPUS_SMS_COOLDOWN",
        "短信发送过于频繁，请稍后再试",
        { retryAfterSeconds: cooldownSeconds },
      );
    }
    await this.budget("sms-send", ip, phone);
    const expiredView = await this.transaction(async (tx) => {
      const row = await this.owned(tx, id, holderHash),
        now = this.clock.now();
      if (row.status !== "waiting")
        throw createApiError(
          409,
          "CAMPUS_TRANSACTION_BUSY",
          "认证事务当前不可发送短信",
        );
      this.requireEnabled(now);
      this.assertConsent(input.consentVersion);
      if (now >= row.expiresAt)
        return this.view(
          await this.terminate(tx, row, "expired", "expired", now),
        );
      if (row.challengeVersion !== input.challengeVersion)
        throw createApiError(409, "CAMPUS_STALE_CHALLENGE", "验证码版本已变化");
      await tx
        .update(schoolLoginTransactions)
        .set({ status: "processing", operation: "sms_send" })
        .where(eq(schoolLoginTransactions.id, id));
      return null;
    });
    if (expiredView) {
      this.drop(id);
      throw createApiError(
        409,
        "CAMPUS_TRANSACTION_ENDED",
        "认证事务已结束，请重新发起",
      );
    }
    try {
      const live = this.live.get(id);
      if (!live?.handle) throw new SchoolAuthError("invalid_session");
      const sent = await this.upstream(() =>
        this.school.sendSms({
          handle: live.handle!,
          challengeVersion: input.challengeVersion,
          phone,
          captcha: input.captcha,
          signal: live.controller.signal,
        }),
      );
      return await this.transaction(async (tx) => {
        const row = await this.owned(tx, id, holderHash),
          now = this.clock.now();
        this.requireEnabled(now);
        if (
          row.status !== "processing" ||
          row.operation !== "sms_send" ||
          now >= row.expiresAt ||
          !this.live.has(id)
        )
          throw createApiError(
            409,
            "CAMPUS_TRANSACTION_ENDED",
            "认证事务已结束，请重新发起",
          );
        await consumeBudget(tx, {
          kind: "login-sms-cooldown",
          scope: "PHONE",
          subject: phoneCooldownSubject,
          limit: 1,
          windowMs: SMS_COOLDOWN_MS,
          now,
        });
        const [updated] = await tx
          .update(schoolLoginTransactions)
          .set({
            status: "waiting",
            operation: null,
            challengeVersion: sent.challengeVersion,
          })
          .where(eq(schoolLoginTransactions.id, id))
          .returning();
        live.smsPhone = phone;
        live.smsCooldownUntil = now.getTime() + SMS_COOLDOWN_MS;
        live.smsAttempts = 0;
        return {
          ...this.view(updated!),
          challengeVersion: sent.challengeVersion,
          cooldownSeconds: Math.round(SMS_COOLDOWN_MS / 1000),
          resendAvailableAt: new Date(live.smsCooldownUntil).toISOString(),
        };
      });
    } catch (error) {
      const live = this.live.get(id);
      if (
        live &&
        !live.controller.signal.aborted &&
        error instanceof SchoolAuthError &&
        (error.code === "captcha_failed" || error.code === "sms_send_failed")
      ) {
        await this.restoreWaiting(id, true);
      } else {
        await this.fail(id, safeSchoolReason(error), requestId);
        this.drop(id);
      }
      throw schoolApiError(error);
    }
  }

  /**
   * 提交学号、密码与验证码。校方返回后先核对学号，再进入短事务建号并签发会话；
   * 已终结的事务只回放安全状态，不重放密码，也不二次下发凭据。
   */
  async submit(
    id: string,
    holderToken: string,
    input: SchoolLoginSubmitInput,
    ip: string,
    requestId: string,
    channel: "native" | "h5" = "native",
  ): Promise<SchoolLoginCredentialView> {
    await this.maintain();
    const holderHash = hashToken(holderToken);
    const existing = await this.transaction(async (tx) => {
      const row = await this.owned(tx, id, holderHash);
      if (row.status !== "waiting") return this.view(row);
      if (row.challengeVersion !== input.challengeVersion)
        throw createApiError(409, "CAMPUS_STALE_CHALLENGE", "验证码版本已变化");
      return null;
    });
    if (existing) return existing;
    this.requireEnabled(this.clock.now());
    this.assertConsent(input.consentVersion);
    await this.budget("submit", ip, input.account.trim());
    const admitted = await this.transaction(async (tx) => {
      const row = await this.owned(tx, id, holderHash),
        now = this.clock.now();
      if (row.status !== "waiting") return this.view(row);
      this.requireEnabled(now);
      // 锁内二次核对告知版本，避免用户同意旧说明后直接提交密码。
      this.assertConsent(input.consentVersion);
      if (now >= row.expiresAt)
        return this.view(
          await this.terminate(tx, row, "expired", "expired", now),
        );
      if (row.challengeVersion !== input.challengeVersion)
        throw createApiError(409, "CAMPUS_STALE_CHALLENGE", "验证码版本已变化");
      await tx
        .update(schoolLoginTransactions)
        .set({ status: "processing", operation: "submit" })
        .where(eq(schoolLoginTransactions.id, id));
      return null;
    });
    if (admitted) {
      if (admitted.status !== "processing") this.drop(id);
      return admitted;
    }
    try {
      const live = this.live.get(id);
      if (!live?.handle) throw new SchoolAuthError("invalid_session");
      const identity = await this.upstream(() =>
        this.school.submit({
          account: input.account.trim(),
          password: input.password,
          captcha: input.captcha,
          challengeVersion: input.challengeVersion,
          handle: live.handle!,
          signal: live.controller.signal,
        }),
      );
      if (input.account.trim() !== identity.accountNumber.trim())
        throw createApiError(
          400,
          "CAMPUS_IDENTITY_MISMATCH",
          "验证失败，学号不匹配",
        );
      return await this.commitLogin(
        id,
        holderHash,
        input.challengeVersion,
        identity,
        requestId,
        channel,
        "submit",
      );
    } catch (error) {
      await this.fail(id, safeSchoolReason(error), requestId);
      throw schoolApiError(error);
    } finally {
      this.drop(id);
    }
  }

  /**
   * 提交已绑定手机号与短信验证码；必须先在同一事务完成图形验证码短信发送，禁止绕过图形验证码。
   */
  async submitSms(
    id: string,
    holderToken: string,
    input: SchoolLoginSmsSubmitInput,
    ip: string,
    requestId: string,
    channel: "native" | "h5" = "native",
  ): Promise<SchoolLoginCredentialView> {
    await this.maintain();
    const holderHash = hashToken(holderToken);
    const phone = input.phone.trim();
    const existing = await this.transaction(async (tx) => {
      const row = await this.owned(tx, id, holderHash);
      if (row.status !== "waiting") return this.view(row);
      return null;
    });
    if (existing) return existing;
    this.requireEnabled(this.clock.now());
    this.assertConsent(input.consentVersion);
    await this.budget("submit", ip, phone);
    const admitted = await this.transaction(async (tx) => {
      const row = await this.owned(tx, id, holderHash),
        now = this.clock.now();
      if (row.status !== "waiting") return this.view(row);
      this.requireEnabled(now);
      this.assertConsent(input.consentVersion);
      if (now >= row.expiresAt)
        return this.view(
          await this.terminate(tx, row, "expired", "expired", now),
        );
      const live = this.live.get(id);
      if (!live?.handle || live.smsPhone !== phone) {
        throw createApiError(
          409,
          "CAMPUS_SMS_REQUIRED",
          "请先完成图形验证码并获取短信验证码",
        );
      }
      await tx
        .update(schoolLoginTransactions)
        .set({ status: "processing", operation: "sms_submit" })
        .where(eq(schoolLoginTransactions.id, id));
      return null;
    });
    if (admitted) {
      if (admitted.status !== "processing") this.drop(id);
      return admitted;
    }
    let keepAlive = false;
    try {
      const live = this.live.get(id);
      if (!live?.handle || live.smsPhone !== phone)
        throw new SchoolAuthError("invalid_session");
      const identity = await this.upstream(() =>
        this.school.submitSms({
          phone,
          smsCode: input.smsCode.trim(),
          handle: live.handle!,
          signal: live.controller.signal,
        }),
      );
      return await this.commitLogin(
        id,
        holderHash,
        null,
        identity,
        requestId,
        channel,
        "sms_submit",
      );
    } catch (error) {
      const live = this.live.get(id);
      if (
        live &&
        !live.controller.signal.aborted &&
        error instanceof SchoolAuthError &&
        error.code === "captcha_failed" &&
        live.smsAttempts + 1 < SMS_MAX_ATTEMPTS
      ) {
        live.smsAttempts += 1;
        keepAlive = true;
        await this.restoreWaiting(id, false);
        throw createApiError(
          400,
          "CAMPUS_SMS_CODE_FAILED",
          "短信验证码未通过，请核对后重试",
        );
      }
      await this.fail(id, safeSchoolReason(error), requestId);
      throw schoolApiError(error);
    } finally {
      if (!keepAlive) this.drop(id);
    }
  }

  // 唯一一次「建号 + 绑定 + 资料 + 资格 + 会话 + 令牌」短事务；学校请求早已结束。
  private async commitLogin(
    id: string,
    holderHash: string,
    version: string | null,
    identity: AuthIdentity,
    requestId: string,
    channel: "native" | "h5",
    operation: "submit" | "sms_submit" = "submit",
  ): Promise<SchoolLoginCredentialView> {
    const tokens =
      channel === "h5" ? generateH5TokenPair() : generateTokenPair();
    const outcome = await this.transaction(async (tx) => {
      const row = await this.owned(tx, id, holderHash),
        now = this.clock.now();
      const { settings, term } = this.requireEnabled(now);
      if (
        row.status !== "processing" ||
        row.operation !== operation ||
        (operation === "submit" && row.challengeVersion !== version) ||
        now >= row.expiresAt ||
        !this.live.has(id)
      )
        throw createApiError(
          409,
          "CAMPUS_TRANSACTION_ENDED",
          "认证事务已结束，请重新发起",
        );
      // 跨学期不静默授予新学期资格：学期变化时终结事务，要求重新发起。
      if (row.termId !== term.id) {
        await this.terminate(tx, row, "expired", "term_changed", now);
        return { rejected: null, expiredTerm: true as const };
      }
      const digest = subjectIndex(settings, identity.source, identity.subject);
      const { user, created } = await this.repository.findOrCreateSchoolUser(
        tx,
        {
          source: SOURCE,
          subjectHmac: digest,
          defaultNickname: DEFAULT_NICKNAME,
          now,
        },
      );
      if (user.status !== "active") {
        // 受限/注销中账号不得签发新会话，也不得靠重新建号绕过限制。
        await this.terminate(tx, row, "failed", "account_restricted", now);
        await this.repository.recordAudit(
          {
            kind: "campus_login_rejected_account",
            userId: user.id,
            requestId,
            metadata: { status: user.status },
            now,
          },
          tx,
        );
        return { rejected: user as UserRecord };
      }
      const profile = {
        ...sealProfile(settings, user.id, SOURCE, {
          accountNumber: identity.accountNumber,
          name: identity.name,
        }),
        source: SOURCE,
        updatedAt: now,
      };
      await tx
        .insert(campusProfiles)
        .values({ userId: user.id, ...profile })
        .onConflictDoUpdate({ target: campusProfiles.userId, set: profile });
      const qualification = {
        source: SOURCE,
        termId: term.id,
        verifiedAt: now,
        validUntil: new Date(term.endAt),
        revokedAt: null,
      };
      await tx
        .insert(campusQualifications)
        .values({ userId: user.id, ...qualification })
        .onConflictDoUpdate({
          target: campusQualifications.userId,
          set: qualification,
        });
      await tx.insert(campusAuditLogs).values({
        id: randomUUID(),
        userId: user.id,
        requestId,
        kind: "succeeded",
        reason: null,
        createdAt: now,
      });
      const session = await this.repository.issueSessionInTx(tx, {
        userId: user.id,
        tokens,
        now,
      });
      const finished = await this.terminate(
        tx,
        row,
        "succeeded",
        "verified",
        now,
      );
      await this.repository.recordAudit(
        {
          kind: "campus_login_succeeded",
          userId: user.id,
          sessionId: session.id,
          requestId,
          metadata: { method: SOURCE, created },
          now,
        },
        tx,
      );
      return {
        rejected: null,
        expiredTerm: false as const,
        user,
        session,
        expiresAt: finished.expiresAt,
        accessExpiresAt: accessExpiry(now),
      };
    });
    if (outcome.rejected)
      throw createApiError(403, "ACCOUNT_RESTRICTED", "账号当前受限，无法登录");
    if (outcome.expiredTerm)
      throw createApiError(
        409,
        "CAMPUS_TRANSACTION_ENDED",
        "认证事务已结束，请重新发起",
      );
    const { user, session, expiresAt, accessExpiresAt } = outcome as {
      user: UserRecord;
      session: { id: string; absoluteExpiresAt: Date };
      expiresAt: Date;
      accessExpiresAt: Date;
    };
    return {
      id,
      status: "succeeded",
      expiresAt: expiresAt.toISOString(),
      reason: "verified",
      credential: {
        kind: "active",
        user: { id: user.id, nickname: user.nickname, status: user.status },
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        // 与令牌摘要写入使用同一个 now，避免响应与数据库到期时间不一致。
        accessExpiresAt: accessExpiresAt.toISOString(),
        sessionExpiresAt: session.absoluteExpiresAt.toISOString(),
      },
    };
  }

  async get(
    id: string,
    holderToken: string,
  ): Promise<SchoolLoginTransactionView> {
    await this.maintain();
    const holderHash = hashToken(holderToken);
    return this.transaction(async (tx) =>
      this.view(await this.owned(tx, id, holderHash)),
    );
  }

  async cancel(
    id: string,
    holderToken: string,
    requestId: string,
  ): Promise<SchoolLoginTransactionView> {
    const holderHash = hashToken(holderToken);
    const result = await this.transaction(async (tx) => {
      const row = await this.owned(tx, id, holderHash);
      if (!ACTIVE.includes(row.status)) return this.view(row);
      const now = this.clock.now();
      const updated = await this.terminate(
        tx,
        row,
        "cancelled",
        "cancelled",
        now,
      );
      await this.repository.recordAudit(
        {
          kind: "campus_login_cancelled",
          requestId,
          metadata: { reason: "cancelled" },
          now,
        },
        tx,
      );
      return this.view(updated);
    });
    this.drop(id);
    return result;
  }

  @Cron("*/10 * * * * *", {
    name: "school-login-cleanup",
    waitForCompletion: true,
  })
  async scheduledMaintenance() {
    if (
      this.config.get("NODE_ENV") === "test" ||
      !this.config.get("DATABASE_URL")
    )
      return;
    try {
      await this.maintain();
    } catch {
      this.logger.warn("学校登录事务清理未完成，将继续重试");
    }
  }

  // 过期、入口关闭、跨实例和失去持有凭证的事务一律终结，并销毁校方句柄。
  async maintain() {
    const ended = await this.transaction(async (tx) => {
      const now = this.clock.now(),
        settings = this.settings();
      const rows = await tx
        .select()
        .from(schoolLoginTransactions)
        .where(inArray(schoolLoginTransactions.status, ACTIVE));
      const ids: string[] = [];
      const activeIds = new Set(rows.map((row) => row.id));
      for (const id of this.live.keys()) if (!activeIds.has(id)) ids.push(id);
      for (const row of rows) {
        const expired = now >= row.expiresAt;
        if (
          expired ||
          row.instanceId !== this.instanceId ||
          !settings.enabled ||
          !this.live.has(row.id)
        ) {
          await this.terminate(
            tx,
            row,
            expired ? "expired" : "cancelled",
            expired ? "expired" : "session_unavailable",
            now,
          );
          ids.push(row.id);
        }
      }
      await tx
        .delete(schoolLoginTransactions)
        .where(
          lt(
            schoolLoginTransactions.finishedAt,
            new Date(now.getTime() - 86_400_000),
          ),
        );
      return ids;
    });
    for (const id of ended) this.drop(id);
  }

  onApplicationShutdown() {
    this.shuttingDown = true;
    for (const id of this.live.keys()) this.drop(id);
  }
}
