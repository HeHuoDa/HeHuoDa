import { Injectable } from "@nestjs/common";
import { and, eq, isNull } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { DatabaseService } from "../database/database.service.js";
import {
  lockAccessTransaction,
  type AccessTransaction,
} from "../database/access-transaction.js";
import { createApiError } from "../common/api-error.js";
import {
  authAuditLogs,
  authSessions,
  authTokens,
  campusBindings,
  colleges,
  users,
  userStudentProfiles,
  wechatIdentities,
} from "../database/schema.js";
import { CANONICAL_COLLEGE_IDS } from "../campus/student-profile.js";
import {
  ACCESS_TOKEN_MINUTES,
  REFRESH_SESSION_DAYS,
  asUserStatus,
  type SessionRevokeReason,
  type UserStatus,
} from "./auth.constants.js";
import { hashToken, newId, type TokenPair } from "./auth-token.js";

export interface UserRecord {
  id: string;
  nickname: string;
  status: UserStatus;
}

export interface AccessContext {
  sessionId: string;
  generation: number;
  user: UserRecord;
}

export type RotateOutcome =
  | {
      kind: "rotated";
      session: { id: string; absoluteExpiresAt: Date };
      user: UserRecord;
    }
  | { kind: "unknown" }
  | { kind: "replay"; sessionId: string }
  | { kind: "rejected" }
  | { kind: "account"; user: UserRecord | null };

export type AuditKind =
  | "login_succeeded"
  | "login_failed"
  | "login_rejected_account"
  | "refresh_rotated"
  | "refresh_replay"
  | "refresh_rejected"
  | "session_revoked"
  | "nickname_changed"
  | "student_profile_updated"
  // 学校唯一登录永远只有安全枚举，不带账号或学号引用。
  | "campus_login_succeeded"
  | "campus_login_failed"
  | "campus_login_cancelled"
  | "campus_login_rejected_account";

export function accessExpiry(now: Date): Date {
  return new Date(now.getTime() + ACCESS_TOKEN_MINUTES * 60_000);
}

export function sessionExpiry(now: Date): Date {
  return new Date(now.getTime() + REFRESH_SESSION_DAYS * 24 * 60 * 60_000);
}

@Injectable()
export class AuthRepository {
  constructor(private readonly database: DatabaseService) {}

  async withAccessTransaction<T>(
    run: (tx: AccessTransaction) => Promise<T>,
  ): Promise<T> {
    return this.database.db.transaction(async (tx) => {
      await lockAccessTransaction(tx);
      return run(tx);
    });
  }

  // 同一 (AppID,OpenID) 的并发登录用咨询锁串行，数据库唯一约束兜底，
  // 保证首次/重复/并发登录只落一个账号。
  async findOrCreateWechatUser(input: {
    appId: string;
    openId: string;
    unionId: string | null;
    defaultNickname: string;
    now: Date;
  }): Promise<{ user: UserRecord; created: boolean }> {
    return this.database.db.transaction(async (tx) => {
      await lockAccessTransaction(tx);
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${"wechat-identity:" + input.appId + ":" + input.openId}))`,
      );
      const [identity] = await tx
        .select({ userId: wechatIdentities.userId })
        .from(wechatIdentities)
        .where(
          and(
            eq(wechatIdentities.appId, input.appId),
            eq(wechatIdentities.openId, input.openId),
          ),
        );
      if (identity) {
        const [user] = await tx
          .select({
            id: users.id,
            nickname: users.nickname,
            status: users.status,
          })
          .from(users)
          .where(eq(users.id, identity.userId));
        return {
          user: { ...user!, status: asUserStatus(user!.status) },
          created: false,
        };
      }
      const userId = newId();
      await tx.insert(users).values({
        id: userId,
        nickname: input.defaultNickname,
        createdAt: input.now,
        updatedAt: input.now,
      });
      await tx.insert(wechatIdentities).values({
        id: newId(),
        appId: input.appId,
        openId: input.openId,
        unionId: input.unionId,
        userId,
        createdAt: input.now,
      });
      return {
        user: { id: userId, nickname: input.defaultNickname, status: "active" },
        created: true,
      };
    });
  }

  async createSession(input: {
    userId: string;
    tokens: TokenPair;
    now: Date;
  }): Promise<{ id: string; absoluteExpiresAt: Date; generation: number }> {
    return this.withAccessTransaction((tx) => this.issueSessionInTx(tx, input));
  }

  // 学校唯一登录需要在同一个短事务里完成建号、绑定与会话签发，
  // 因此将签发拆成可在调用方事务内复用的原子步骤。
  async issueSessionInTx(
    tx: AccessTransaction,
    input: { userId: string; tokens: TokenPair; now: Date },
  ): Promise<{ id: string; absoluteExpiresAt: Date; generation: number }> {
    await lockAccessTransaction(tx);
    await this.assertLoginable(tx, input.userId);
    const absoluteExpiresAt = sessionExpiry(input.now);
    const sessionId = newId();
    await tx.insert(authSessions).values({
      id: sessionId,
      userId: input.userId,
      createdAt: input.now,
      absoluteExpiresAt,
    });
    await tx.insert(authTokens).values({
      id: newId(),
      sessionId,
      generation: 1,
      accessHash: hashToken(input.tokens.accessToken),
      accessExpiresAt: accessExpiry(input.now),
      refreshHash: hashToken(input.tokens.refreshToken),
      refreshExpiresAt: absoluteExpiresAt,
      createdAt: input.now,
    });
    return { id: sessionId, absoluteExpiresAt, generation: 1 };
  }

  private async assertLoginable(
    tx: AccessTransaction,
    userId: string,
  ): Promise<void> {
    const [user] = await tx
      .select({ status: users.status })
      .from(users)
      .where(eq(users.id, userId));
    if (user?.status !== "active")
      throw createApiError(403, "ACCOUNT_RESTRICTED", "账号当前受限");
  }

  /**
   * 按 (source,subject_hmac) 盲索引查找或创建学校登录账号。
   *
   * 调用方必须已在权限事务内：同一学校身份的并发首登由咨询锁串行，
   * campus_bindings 的 (source,subject_hmac) 唯一约束是最终兜底，
   * 因此不会出现两个账号或空账号。
   */
  async findOrCreateSchoolUser(
    tx: AccessTransaction,
    input: {
      source: string;
      subjectHmac: string;
      defaultNickname: string;
      now: Date;
    },
  ): Promise<{ user: UserRecord; created: boolean }> {
    await lockAccessTransaction(tx);
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${"school-identity:" + input.source + ":" + input.subjectHmac}))`,
    );
    const existing = await this.schoolUserByBinding(tx, input);
    if (existing) return { user: existing, created: false };
    const userId = newId();
    await tx.insert(users).values({
      id: userId,
      nickname: input.defaultNickname,
      createdAt: input.now,
      updatedAt: input.now,
    });
    // 咨询锁已在单实例内串行；跨实例或锁失效时仍由唯一约束兜底：
    // 绑定占不到坑就删掉刚建的用户并重读既有绑定，绝不留下空账号。
    const inserted = await tx
      .insert(campusBindings)
      .values({
        userId,
        source: input.source,
        subjectHmac: input.subjectHmac,
        createdAt: input.now,
      })
      .onConflictDoNothing({
        target: [campusBindings.source, campusBindings.subjectHmac],
      })
      .returning({ userId: campusBindings.userId });
    if (!inserted.length) {
      await tx.delete(users).where(eq(users.id, userId));
      const concurrent = await this.schoolUserByBinding(tx, input);
      if (concurrent) return { user: concurrent, created: false };
      throw createApiError(409, "CAMPUS_BINDING_CONFLICT", "学校账号绑定冲突");
    }
    return {
      user: { id: userId, nickname: input.defaultNickname, status: "active" },
      created: true,
    };
  }

  private async schoolUserByBinding(
    tx: AccessTransaction,
    input: { source: string; subjectHmac: string },
  ): Promise<UserRecord | undefined> {
    const [row] = await tx
      .select({ id: users.id, nickname: users.nickname, status: users.status })
      .from(campusBindings)
      .innerJoin(users, eq(users.id, campusBindings.userId))
      .where(
        and(
          eq(campusBindings.source, input.source),
          eq(campusBindings.subjectHmac, input.subjectHmac),
        ),
      );
    return row ? { ...row, status: asUserStatus(row.status) } : undefined;
  }

  // 原子消费旧刷新凭据并发放新代次；已消费凭据再次出现时撤销整个会话族。
  // 刷新绝不延长会话绝对期限。
  async rotateWithRefresh(input: {
    refreshToken: string;
    tokens: TokenPair;
    now: Date;
  }): Promise<RotateOutcome> {
    const refreshHash = hashToken(input.refreshToken);
    return this.database.db.transaction(async (tx): Promise<RotateOutcome> => {
      await lockAccessTransaction(tx);
      const [token] = await tx
        .select()
        .from(authTokens)
        .where(eq(authTokens.refreshHash, refreshHash))
        .for("update");
      if (!token) return { kind: "unknown" };
      const [session] = await tx
        .select()
        .from(authSessions)
        .where(eq(authSessions.id, token.sessionId));
      if (!session) return { kind: "unknown" };
      const [user] = await tx
        .select({
          id: users.id,
          nickname: users.nickname,
          status: users.status,
        })
        .from(users)
        .where(eq(users.id, session.userId));
      if (token.consumedAt) {
        await tx
          .update(authSessions)
          .set({ revokedAt: input.now, revokedReason: "refresh_replay" })
          .where(
            and(
              eq(authSessions.id, session.id),
              isNull(authSessions.revokedAt),
            ),
          );
        return { kind: "replay", sessionId: session.id };
      }
      if (
        session.revokedAt ||
        input.now >= session.absoluteExpiresAt ||
        input.now >= token.refreshExpiresAt
      )
        return { kind: "rejected" };
      if (!user || user.status !== "active")
        return {
          kind: "account",
          user: user ? { ...user, status: asUserStatus(user.status) } : null,
        };
      await tx
        .update(authTokens)
        .set({ consumedAt: input.now })
        .where(eq(authTokens.id, token.id));
      await tx.insert(authTokens).values({
        id: newId(),
        sessionId: session.id,
        generation: token.generation + 1,
        accessHash: hashToken(input.tokens.accessToken),
        accessExpiresAt: accessExpiry(input.now),
        refreshHash: hashToken(input.tokens.refreshToken),
        refreshExpiresAt: session.absoluteExpiresAt,
        createdAt: input.now,
      });
      return {
        kind: "rotated",
        session: {
          id: session.id,
          absoluteExpiresAt: session.absoluteExpiresAt,
        },
        user: { ...user, status: asUserStatus(user.status) },
      };
    });
  }

  // 会话维度的访问校验：凭据、代次、撤销与到期任一不满足即视为未登录；
  // 账号状态由调用方另行判断（403），避免把受限账号混同于无效凭据。
  async findActiveAccess(
    accessToken: string,
    now: Date,
    tx?: AccessTransaction,
  ): Promise<AccessContext | undefined> {
    if (tx) await lockAccessTransaction(tx);
    const [row] = await (tx ?? this.database.db)
      .select({
        sessionId: authTokens.sessionId,
        generation: authTokens.generation,
        consumedAt: authTokens.consumedAt,
        accessExpiresAt: authTokens.accessExpiresAt,
        revokedAt: authSessions.revokedAt,
        absoluteExpiresAt: authSessions.absoluteExpiresAt,
        userId: users.id,
        nickname: users.nickname,
        status: users.status,
      })
      .from(authTokens)
      .innerJoin(authSessions, eq(authSessions.id, authTokens.sessionId))
      .innerJoin(users, eq(users.id, authSessions.userId))
      .where(eq(authTokens.accessHash, hashToken(accessToken)));
    if (!row) return undefined;
    if (row.consumedAt) return undefined;
    if (now >= row.accessExpiresAt) return undefined;
    if (row.revokedAt) return undefined;
    if (now >= row.absoluteExpiresAt) return undefined;
    return {
      sessionId: row.sessionId,
      generation: row.generation,
      user: {
        id: row.userId,
        nickname: row.nickname,
        status: asUserStatus(row.status),
      },
    };
  }

  async revokeSession(
    sessionId: string,
    reason: SessionRevokeReason,
    now: Date,
    tx?: AccessTransaction,
  ): Promise<void> {
    if (!tx)
      return this.withAccessTransaction((current) =>
        this.revokeSession(sessionId, reason, now, current),
      );
    await lockAccessTransaction(tx);
    await tx
      .update(authSessions)
      .set({ revokedAt: now, revokedReason: reason })
      .where(
        and(eq(authSessions.id, sessionId), isNull(authSessions.revokedAt)),
      );
  }

  // H5 退出仅凭刷新凭据定位并撤销整族；即使该凭据刚被并发刷新消费，
  // 仍能通过其 sessionId 锁定并撤销会话，确保刷新与退出竞争以撤销为准。
  async revokeSessionByRefreshToken(
    refreshToken: string,
    now: Date,
    requestId: string,
  ): Promise<{ revoked: boolean; userId?: string; sessionId?: string }> {
    const refreshHash = hashToken(refreshToken);
    return this.withAccessTransaction(async (tx) => {
      const [token] = await tx
        .select({ sessionId: authTokens.sessionId })
        .from(authTokens)
        .where(eq(authTokens.refreshHash, refreshHash))
        .for("update");
      if (!token) return { revoked: false };
      const [session] = await tx
        .select({
          id: authSessions.id,
          userId: authSessions.userId,
          revokedAt: authSessions.revokedAt,
        })
        .from(authSessions)
        .where(eq(authSessions.id, token.sessionId))
        .for("update");
      if (!session || session.revokedAt) return { revoked: false };
      await this.revokeSession(session.id, "logout", now, tx);
      await this.recordAudit(
        {
          kind: "session_revoked",
          userId: session.userId,
          sessionId: session.id,
          requestId,
          metadata: { reason: "logout", channel: "h5" },
          now,
        },
        tx,
      );
      return { revoked: true, userId: session.userId, sessionId: session.id };
    });
  }

  async assertCurrentContext(
    tx: AccessTransaction,
    access: AccessContext,
    now: Date,
  ): Promise<void> {
    await lockAccessTransaction(tx);
    const [session] = await tx
      .select({
        userId: authSessions.userId,
        revokedAt: authSessions.revokedAt,
        absoluteExpiresAt: authSessions.absoluteExpiresAt,
        consumedAt: authTokens.consumedAt,
        accessExpiresAt: authTokens.accessExpiresAt,
      })
      .from(authSessions)
      .innerJoin(authTokens, eq(authTokens.sessionId, authSessions.id))
      .where(
        and(
          eq(authSessions.id, access.sessionId),
          eq(authTokens.generation, access.generation),
        ),
      );
    if (
      !session ||
      session.userId !== access.user.id ||
      session.revokedAt ||
      session.consumedAt ||
      now >= session.absoluteExpiresAt ||
      now >= session.accessExpiresAt
    )
      throw createApiError(401, "INVALID_SESSION", "登录状态已失效");
  }

  async updateNickname(
    userId: string,
    nickname: string,
    now: Date,
  ): Promise<UserRecord> {
    const [user] = await this.database.db
      .update(users)
      .set({ nickname, updatedAt: now })
      .where(eq(users.id, userId))
      .returning({
        id: users.id,
        nickname: users.nickname,
        status: users.status,
      });
    return { ...user!, status: asUserStatus(user!.status) };
  }

  async readEditableStudentProfile(
    tx: AccessTransaction,
    userId: string,
  ): Promise<{
    collegeId: string | null;
    major: string | null;
    className: string | null;
    updatedAt: string | null;
  }> {
    const [row] = await tx
      .select()
      .from(userStudentProfiles)
      .where(eq(userStudentProfiles.userId, userId));
    return row
      ? {
          collegeId: row.collegeId,
          major: row.major,
          className: row.className,
          updatedAt: row.updatedAt.toISOString(),
        }
      : {
          collegeId: null,
          major: null,
          className: null,
          updatedAt: null,
        };
  }

  async validCollegeIds(tx: AccessTransaction): Promise<Set<string>> {
    const rows = await tx.select({ id: colleges.id }).from(colleges);
    return rows.length
      ? new Set(rows.map((r) => r.id))
      : new Set(CANONICAL_COLLEGE_IDS);
  }

  async upsertEditableStudentProfile(
    tx: AccessTransaction,
    input: {
      userId: string;
      collegeId: string | null;
      major: string | null;
      className: string | null;
      now: Date;
    },
  ): Promise<{
    collegeId: string | null;
    major: string | null;
    className: string | null;
    updatedAt: string;
  }> {
    const [row] = await tx
      .insert(userStudentProfiles)
      .values({
        userId: input.userId,
        collegeId: input.collegeId,
        major: input.major,
        className: input.className,
        updatedAt: input.now,
      })
      .onConflictDoUpdate({
        target: userStudentProfiles.userId,
        set: {
          collegeId: input.collegeId,
          major: input.major,
          className: input.className,
          updatedAt: input.now,
        },
      })
      .returning();
    return {
      collegeId: row!.collegeId,
      major: row!.major,
      className: row!.className,
      updatedAt: row!.updatedAt.toISOString(),
    };
  }

  // 审计只存内部引用与安全元数据，不保存原始凭据、code 或上游原报文。
  async recordAudit(
    input: {
      kind: AuditKind;
      userId?: string | null;
      sessionId?: string | null;
      requestId: string;
      metadata?: Record<string, unknown>;
      now: Date;
    },
    tx?: AccessTransaction,
  ): Promise<void> {
    await (tx ?? this.database.db).insert(authAuditLogs).values({
      id: newId(),
      kind: input.kind,
      userId: input.userId ?? null,
      sessionId: input.sessionId ?? null,
      requestId: input.requestId,
      metadata: input.metadata ?? {},
      createdAt: input.now,
    });
  }
}
