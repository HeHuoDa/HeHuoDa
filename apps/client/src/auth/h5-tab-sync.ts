import type { H5CredentialResponse } from "@hehuoda/api-types";
import { RequestError } from "./http";

export const H5_COORD_KEY = "hehuoda.auth.h5.coord.v1";
export const H5_LOCK_NAME = "hehuoda:auth:h5";
export const H5_CHANNEL_NAME = "hehuoda.auth.h5.v1";
const SERVICE_RETRY_GUARD_MS = 5_000;
const MAX_CONSUMED_ROUNDS = 32;

export type H5CoordStatus =
  | "idle"
  | "running"
  | "succeeded"
  | "failed"
  | "restricted"
  | "logged_out"
  | "rate_limited"
  | "service_unavailable"
  | "unknown";

/** 仅保存无身份、无凭据的跨标签协调元数据，绝不写入令牌、用户 ID 或学号。 */
export interface H5CoordRecord {
  seq: number;
  roundId: string;
  status: H5CoordStatus;
  ownerTabId: string;
  logoutSeq: number;
  updatedAt: number;
  retryUntil?: number;
}

export interface H5CoordStorage {
  read(): H5CoordRecord | null;
  write(record: H5CoordRecord): void;
}

export interface H5BroadcastChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}

export interface H5LocksLike {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

export interface H5TabSyncEnv {
  isSecureContext?: boolean;
  locks?: H5LocksLike | null;
  createChannel?: ((name: string) => H5BroadcastChannelLike) | null;
  coordStorage?: H5CoordStorage;
  now?: () => number;
  graceMs?: number;
  logoutLockTimeoutMs?: number;
  resultTtlMs?: number;
  tabId?: string;
}

export type H5SyncMessage =
  | {
      kind: "refresh-result";
      seq: number;
      roundId: string;
      senderTabId: string;
      outcome: "succeeded";
      credential: H5CredentialResponse;
    }
  | {
      kind: "refresh-result";
      seq: number;
      roundId: string;
      senderTabId: string;
      outcome:
        | "failed"
        | "restricted"
        | "rate_limited"
        | "service_unavailable"
        | "unknown";
      retryUntil?: number;
      errorCode?: string;
    }
  | {
      kind: "login-succeeded";
      seq: number;
      roundId: string;
      senderTabId: string;
      credential: H5CredentialResponse;
    }
  | {
      kind: "logout";
      seq: number;
      senderTabId: string;
    };

export interface H5TabSyncHandlers {
  currentAccessToken(): string | null;
  onRemoteRefresh(credential: H5CredentialResponse): void;
  onRemoteLogin(credential: H5CredentialResponse): void;
  onRemoteLogout(): void;
  onRemoteInvalidated(
    outcome: "failed" | "restricted",
    errorCode?: string,
  ): void;
}

export type CoordinateRefreshResult =
  | { kind: "refreshed"; credential: H5CredentialResponse }
  | { kind: "adopted"; credential: H5CredentialResponse | null }
  | { kind: "logged-out" }
  | { kind: "restricted"; error?: unknown }
  | { kind: "failed"; error?: unknown }
  | { kind: "rate-limited"; retryUntil?: number; error?: unknown }
  | { kind: "service-unavailable"; error?: unknown }
  | { kind: "unknown"; error?: unknown }
  | { kind: "unsupported" };

function defaultId(prefix: string): string {
  const randomUuid = globalThis.crypto?.randomUUID?.bind(globalThis.crypto);
  if (typeof randomUuid === "function") return randomUuid();
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const VALID_STATUSES = new Set<H5CoordStatus>([
  "idle",
  "running",
  "succeeded",
  "failed",
  "restricted",
  "logged_out",
  "rate_limited",
  "service_unavailable",
  "unknown",
]);

function isCoordRecord(v: unknown): v is H5CoordRecord {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.seq === "number" &&
    Number.isInteger(r.seq) &&
    r.seq >= 0 &&
    typeof r.roundId === "string" &&
    typeof r.ownerTabId === "string" &&
    typeof r.logoutSeq === "number" &&
    Number.isInteger(r.logoutSeq) &&
    r.logoutSeq >= 0 &&
    typeof r.updatedAt === "number" &&
    Number.isFinite(r.updatedAt) &&
    VALID_STATUSES.has(r.status as H5CoordStatus) &&
    (r.retryUntil === undefined ||
      (typeof r.retryUntil === "number" && Number.isFinite(r.retryUntil)))
  );
}

function browserCoordStorage(): H5CoordStorage {
  const getStorage = () => {
    try {
      return (
        globalThis as {
          localStorage?: {
            getItem(k: string): string | null;
            setItem(k: string, v: string): void;
          };
        }
      ).localStorage;
    } catch {
      return undefined;
    }
  };
  return {
    read() {
      try {
        const raw = getStorage()?.getItem(H5_COORD_KEY);
        if (!raw) return null;
        const parsed: unknown = JSON.parse(raw);
        return isCoordRecord(parsed) ? parsed : null;
      } catch {
        return null;
      }
    },
    write(record) {
      try {
        getStorage()?.setItem(H5_COORD_KEY, JSON.stringify(record));
      } catch {
        /* 存储受限时静默失败 */
      }
    },
  };
}

function resolveDefaultEnv() {
  const host = globalThis as unknown as {
    isSecureContext?: boolean;
    navigator?: { locks?: H5LocksLike };
    BroadcastChannel?: new (name: string) => H5BroadcastChannelLike;
  };
  const ChannelCtor = host.BroadcastChannel;
  return {
    isSecureContext: host.isSecureContext === true,
    locks:
      typeof host.navigator?.locks?.request === "function"
        ? host.navigator.locks
        : null,
    createChannel:
      typeof ChannelCtor === "function"
        ? (name: string) => new ChannelCtor(name)
        : null,
    coordStorage: browserCoordStorage(),
    now: () => Date.now(),
    graceMs: 400,
    logoutLockTimeoutMs: 1500,
  };
}

function isMessage(v: unknown): v is H5SyncMessage {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  if (
    typeof r.seq !== "number" ||
    !Number.isInteger(r.seq) ||
    typeof r.senderTabId !== "string"
  ) {
    return false;
  }
  return (
    r.kind === "logout" ||
    (r.kind === "login-succeeded" && typeof r.roundId === "string") ||
    (r.kind === "refresh-result" && typeof r.roundId === "string")
  );
}

function classifyRefreshError(
  error: unknown,
  now: number,
): {
  outcome:
    | "failed"
    | "restricted"
    | "rate_limited"
    | "service_unavailable"
    | "unknown";
  retryUntil?: number;
  errorCode?: string;
} {
  if (!(error instanceof RequestError) || error.kind !== "http") {
    return { outcome: "unknown" };
  }
  if (error.statusCode === 403 && error.code === "ACCOUNT_RESTRICTED") {
    return { outcome: "restricted", errorCode: error.code };
  }
  if (error.statusCode === 401) {
    return { outcome: "failed", errorCode: error.code ?? undefined };
  }
  if (error.statusCode === 503 && error.code === "WECHAT_LOGIN_UNAVAILABLE") {
    return {
      outcome: "service_unavailable",
      retryUntil: now + SERVICE_RETRY_GUARD_MS,
      errorCode: error.code,
    };
  }
  if (error.statusCode === 429 && error.code === "TOO_MANY_REQUESTS") {
    const rawSec = error.details?.retryAfterSeconds;
    const waitMs =
      typeof rawSec === "number" && Number.isFinite(rawSec) && rawSec > 0
        ? rawSec * 1000
        : 30_000;
    return {
      outcome: "rate_limited",
      retryUntil: now + waitMs,
      errorCode: error.code ?? undefined,
    };
  }
  return { outcome: "unknown", errorCode: error.code ?? undefined };
}

export function createH5TabSync(
  handlers: H5TabSyncHandlers,
  overrides: H5TabSyncEnv = {},
) {
  const defaults = resolveDefaultEnv();
  const isSecureContext = overrides.isSecureContext ?? defaults.isSecureContext;
  const locks = "locks" in overrides ? overrides.locks : defaults.locks;
  const createChannel =
    "createChannel" in overrides
      ? overrides.createChannel
      : defaults.createChannel;
  const coordStorage = overrides.coordStorage ?? defaults.coordStorage;
  const now = overrides.now ?? defaults.now;
  const graceMs = overrides.graceMs ?? defaults.graceMs;
  const logoutLockTimeoutMs =
    overrides.logoutLockTimeoutMs ?? defaults.logoutLockTimeoutMs;
  const resultTtlMs = Math.max(graceMs * 2, overrides.resultTtlMs ?? 10_000);
  const tabId = overrides.tabId ?? defaultId("tab");

  let channel: H5BroadcastChannelLike | null = null;
  let channelBroken = false;
  if (isSecureContext && locks && createChannel) {
    try {
      channel = createChannel(H5_CHANNEL_NAME);
    } catch {
      channel = null;
      channelBroken = true;
    }
  }

  const supported = Boolean(
    isSecureContext && locks && channel && !channelBroken,
  );

  const initialCoord = coordStorage.read();
  let lastSeenSeq = initialCoord?.seq ?? 0;
  let lastLogoutSeq = initialCoord?.logoutSeq ?? 0;
  let disposed = false;

  // 广播可能先于 Web Lock 到达。仅最新一轮能与协调记录匹配。
  let cached: {
    msg: Exclude<H5SyncMessage, { kind: "logout" }>;
    expiresAt: number;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  const consumedRounds = new Set<string>();
  const roundWaiters = new Map<string, Array<(msg: H5SyncMessage) => void>>();
  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

  function trackTimer(
    timer: ReturnType<typeof setTimeout>,
  ): ReturnType<typeof setTimeout> {
    pendingTimers.add(timer);
    return timer;
  }

  function clearTrackedTimer(timer: ReturnType<typeof setTimeout>) {
    clearTimeout(timer);
    pendingTimers.delete(timer);
  }

  function markConsumed(roundId: string) {
    consumedRounds.add(roundId);
    while (consumedRounds.size > MAX_CONSUMED_ROUNDS) {
      const oldest = consumedRounds.values().next().value;
      if (oldest === undefined) break;
      consumedRounds.delete(oldest);
    }
  }

  function clearResultCache() {
    if (!cached) return;
    clearTrackedTimer(cached.timer);
    markConsumed(cached.msg.roundId);
    cached = null;
  }

  function takeCachedResult(roundId: string): H5SyncMessage | null {
    if (cached?.msg.roundId !== roundId) return null;
    const result = cached.expiresAt > now() ? cached.msg : null;
    clearResultCache();
    return result;
  }

  function resolveRoundWaiters(roundId: string, msg: H5SyncMessage): boolean {
    const list = roundWaiters.get(roundId);
    if (!list || list.length === 0) return false;
    roundWaiters.delete(roundId);
    markConsumed(roundId);
    for (const notify of list) notify(msg);
    return true;
  }

  function cancelRoundWaiters() {
    const msg: H5SyncMessage = {
      kind: "logout",
      seq: lastLogoutSeq,
      senderTabId: tabId,
    };
    for (const [roundId, list] of roundWaiters.entries()) {
      roundWaiters.delete(roundId);
      for (const notify of list) notify(msg);
    }
  }

  function nextSeq(base?: number): number {
    const stored = coordStorage.read()?.seq ?? 0;
    const seq = Math.max(lastSeenSeq, lastLogoutSeq, stored, base ?? 0) + 1;
    lastSeenSeq = seq;
    return seq;
  }

  function post(msg: H5SyncMessage) {
    if (disposed) return;
    try {
      channel?.postMessage(msg);
    } catch {
      /* 广播失败不影响本页安全状态 */
    }
  }

  if (channel) {
    channel.onmessage = (event) => {
      if (disposed) return;
      const msg = event?.data;
      if (!isMessage(msg) || msg.senderTabId === tabId) return;
      if (msg.seq <= lastSeenSeq) return;
      if (msg.kind === "logout") {
        if (msg.seq <= lastLogoutSeq) return;
        lastLogoutSeq = msg.seq;
        lastSeenSeq = Math.max(lastSeenSeq, msg.seq);
        clearResultCache();
        cancelRoundWaiters();
        handlers.onRemoteLogout();
        return;
      }
      if (
        msg.seq < (coordStorage.read()?.seq ?? 0) ||
        consumedRounds.has(msg.roundId)
      )
        return;
      lastSeenSeq = msg.seq;
      clearResultCache();
      const delivered = resolveRoundWaiters(msg.roundId, msg);
      cancelRoundWaiters();
      if (
        !delivered &&
        (msg.kind === "login-succeeded" || msg.outcome === "succeeded")
      ) {
        cached = {
          msg,
          expiresAt: now() + resultTtlMs,
          timer: trackTimer(setTimeout(clearResultCache, resultTtlMs)),
        };
      }
      if (msg.kind === "login-succeeded") {
        handlers.onRemoteLogin(msg.credential);
        return;
      }
      if (msg.outcome === "succeeded") {
        handlers.onRemoteRefresh(msg.credential);
      } else if (msg.outcome === "failed" || msg.outcome === "restricted") {
        clearResultCache();
        handlers.onRemoteInvalidated(msg.outcome, msg.errorCode);
      }
    };
  }

  function waitForRoundResult(roundId: string): Promise<H5SyncMessage | null> {
    if (disposed) return Promise.resolve(null);
    const existing = takeCachedResult(roundId);
    if (existing) return Promise.resolve(existing);
    if (consumedRounds.has(roundId)) return Promise.resolve(null);
    return new Promise((resolve) => {
      let settled = false;
      const timer = trackTimer(
        setTimeout(() => {
          if (settled) return;
          settled = true;
          pendingTimers.delete(timer);
          const list = roundWaiters.get(roundId);
          if (list) {
            const next = list.filter((fn) => fn !== onDone);
            if (next.length > 0) roundWaiters.set(roundId, next);
            else roundWaiters.delete(roundId);
          }
          resolve(takeCachedResult(roundId));
        }, graceMs),
      );
      const onDone = (msg: H5SyncMessage) => {
        if (settled) return;
        settled = true;
        clearTrackedTimer(timer);
        resolve(msg);
      };
      const list = roundWaiters.get(roundId) ?? [];
      list.push(onDone);
      roundWaiters.set(roundId, list);
    });
  }

  async function coordinateRefresh(
    runRefresh: () => Promise<H5CredentialResponse>,
    options: {
      reason: "restore" | "retry";
      failedAccessToken?: string | null;
      forceRetry?: boolean;
    },
  ): Promise<CoordinateRefreshResult> {
    if (disposed || !supported || !locks) {
      return { kind: "unsupported" };
    }
    const preToken = handlers.currentAccessToken();
    if (
      options.reason === "retry" &&
      options.failedAccessToken &&
      preToken !== null &&
      preToken !== options.failedAccessToken
    ) {
      return { kind: "adopted", credential: null };
    }

    const waitStart = coordStorage.read();
    const waitStartSeq = waitStart?.seq ?? lastSeenSeq;
    const waitStartLogoutSeq = Math.max(
      lastLogoutSeq,
      waitStart?.logoutSeq ?? 0,
    );

    if (options.reason === "restore" && waitStart) {
      if (waitStart.status === "logged_out") return { kind: "logged-out" };
      if (waitStart.status === "restricted") return { kind: "restricted" };
      if (waitStart.status === "failed") return { kind: "failed" };
      if (
        waitStart.status === "service_unavailable" &&
        !options.forceRetry &&
        waitStart.retryUntil !== undefined &&
        now() < waitStart.retryUntil
      ) {
        return { kind: "service-unavailable" };
      }
      if (waitStart.status === "unknown") return { kind: "unknown" };
      if (
        waitStart.status === "rate_limited" &&
        waitStart.retryUntil !== undefined &&
        now() < waitStart.retryUntil
      ) {
        return { kind: "rate-limited", retryUntil: waitStart.retryUntil };
      }
    }

    return locks.request(H5_LOCK_NAME, async () => {
      if (disposed) return { kind: "logged-out" };
      const current = coordStorage.read();
      const effectiveLogoutSeq = Math.max(
        lastLogoutSeq,
        current?.logoutSeq ?? 0,
      );
      if (
        effectiveLogoutSeq > waitStartLogoutSeq ||
        current?.status === "logged_out"
      ) {
        return { kind: "logged-out" };
      }

      const tokenNow = handlers.currentAccessToken();
      if (
        options.reason === "retry" &&
        options.failedAccessToken &&
        tokenNow !== null &&
        tokenNow !== options.failedAccessToken
      ) {
        return { kind: "adopted", credential: null };
      }

      if (current && current.seq > waitStartSeq) {
        if (current.status === "succeeded") {
          const msg = await waitForRoundResult(current.roundId);
          if (disposed || lastLogoutSeq > effectiveLogoutSeq) {
            return { kind: "logged-out" };
          }
          if (
            coordStorage.read()?.seq !== current.seq ||
            lastSeenSeq > current.seq
          )
            return { kind: "unknown" };
          if (
            msg &&
            msg.seq === current.seq &&
            msg.seq > effectiveLogoutSeq &&
            ((msg.kind === "refresh-result" && msg.outcome === "succeeded") ||
              msg.kind === "login-succeeded")
          ) {
            return { kind: "adopted", credential: msg.credential };
          }
          coordStorage.write({
            seq: nextSeq(current.seq),
            roundId: current.roundId,
            status: "unknown",
            ownerTabId: tabId,
            logoutSeq: effectiveLogoutSeq,
            updatedAt: now(),
          });
          return { kind: "unknown" };
        }
        if (current.status === "failed") return { kind: "failed" };
        if (current.status === "restricted") return { kind: "restricted" };
        if (current.status === "service_unavailable") {
          return { kind: "service-unavailable" };
        }
        if (current.status === "unknown") return { kind: "unknown" };
        if (current.status === "rate_limited") {
          return { kind: "rate-limited", retryUntil: current.retryUntil };
        }
      }

      if (
        current &&
        current.status === "running" &&
        current.ownerTabId !== tabId
      ) {
        const seq = nextSeq(current.seq);
        coordStorage.write({
          seq,
          roundId: current.roundId,
          status: "unknown",
          ownerTabId: tabId,
          logoutSeq: effectiveLogoutSeq,
          updatedAt: now(),
        });
        post({
          kind: "refresh-result",
          seq,
          roundId: current.roundId,
          senderTabId: tabId,
          outcome: "unknown",
        });
        return { kind: "unknown" };
      }

      if (current?.status === "unknown") {
        return { kind: "unknown" };
      }

      clearResultCache();
      const roundId = defaultId("round");
      const startSeq = nextSeq(current?.seq ?? waitStartSeq);
      coordStorage.write({
        seq: startSeq,
        roundId,
        status: "running",
        ownerTabId: tabId,
        logoutSeq: effectiveLogoutSeq,
        updatedAt: now(),
      });
      if (coordStorage.read()?.roundId !== roundId) {
        return { kind: "unsupported" };
      }

      try {
        const credential = await runRefresh();
        if (lastLogoutSeq > effectiveLogoutSeq) {
          return { kind: "logged-out" };
        }
        if (coordStorage.read()?.roundId !== roundId)
          return { kind: "unknown" };
        const doneSeq = nextSeq(startSeq);
        coordStorage.write({
          seq: doneSeq,
          roundId,
          status: "succeeded",
          ownerTabId: tabId,
          logoutSeq: effectiveLogoutSeq,
          updatedAt: now(),
        });
        post({
          kind: "refresh-result",
          seq: doneSeq,
          roundId,
          senderTabId: tabId,
          outcome: "succeeded",
          credential,
        });
        return { kind: "refreshed", credential };
      } catch (error) {
        if (lastLogoutSeq > effectiveLogoutSeq) {
          return { kind: "logged-out" };
        }
        const classified = classifyRefreshError(error, now());
        if (coordStorage.read()?.roundId !== roundId)
          return { kind: "unknown" };
        const doneSeq = nextSeq(startSeq);
        coordStorage.write({
          seq: doneSeq,
          roundId,
          status: classified.outcome,
          ownerTabId: tabId,
          logoutSeq: effectiveLogoutSeq,
          updatedAt: now(),
          ...(classified.retryUntil !== undefined
            ? { retryUntil: classified.retryUntil }
            : {}),
        });
        post({
          kind: "refresh-result",
          seq: doneSeq,
          roundId,
          senderTabId: tabId,
          outcome: classified.outcome,
          ...(classified.retryUntil !== undefined
            ? { retryUntil: classified.retryUntil }
            : {}),
          ...(classified.errorCode !== undefined
            ? { errorCode: classified.errorCode }
            : {}),
        });
        if (classified.outcome === "restricted")
          return { kind: "restricted", error };
        if (classified.outcome === "rate_limited")
          return {
            kind: "rate-limited",
            retryUntil: classified.retryUntil,
            error,
          };
        if (classified.outcome === "service_unavailable")
          return { kind: "service-unavailable", error };
        if (classified.outcome === "failed") return { kind: "failed", error };
        return { kind: "unknown", error };
      }
    });
  }

  function notifyLogin(credential: H5CredentialResponse) {
    if (disposed) return;
    const seq = nextSeq();
    const roundId = defaultId("round");
    clearResultCache();
    cancelRoundWaiters();
    const effectiveLogoutSeq = Math.max(
      lastLogoutSeq,
      coordStorage.read()?.logoutSeq ?? 0,
    );
    lastLogoutSeq = effectiveLogoutSeq;
    coordStorage.write({
      seq,
      roundId,
      status: "succeeded",
      ownerTabId: tabId,
      logoutSeq: effectiveLogoutSeq,
      updatedAt: now(),
    });
    if (supported) {
      post({
        kind: "login-succeeded",
        seq,
        roundId,
        senderTabId: tabId,
        credential,
      });
    }
  }

  async function coordinateLogout<T>(runLogout: () => Promise<T>): Promise<T> {
    const seq = nextSeq();
    lastLogoutSeq = seq;
    clearResultCache();
    cancelRoundWaiters();
    coordStorage.write({
      seq,
      roundId: defaultId("round"),
      status: "logged_out",
      ownerTabId: tabId,
      logoutSeq: seq,
      updatedAt: now(),
    });
    if (supported) {
      post({ kind: "logout", seq, senderTabId: tabId });
    }
    if (!supported || !locks) {
      return runLogout();
    }
    let ran = false;
    let ranInsideLock = false;
    let lockFinished = false;
    return new Promise<T>((resolve, reject) => {
      const execute = () => {
        if (ran) return;
        ran = true;
        runLogout().then(resolve, reject);
      };
      const timer = trackTimer(
        setTimeout(() => {
          pendingTimers.delete(timer);
          if (!lockFinished) execute();
        }, logoutLockTimeoutMs),
      );
      locks
        .request(H5_LOCK_NAME, async () => {
          lockFinished = true;
          clearTrackedTimer(timer);
          if (!ran) {
            ran = true;
            ranInsideLock = true;
            return runLogout();
          }
          return undefined as unknown as T;
        })
        .then(
          (value) => {
            clearTrackedTimer(timer);
            if (ranInsideLock) resolve(value);
          },
          (err) => {
            clearTrackedTimer(timer);
            if (!ran) execute();
            else if (ranInsideLock) reject(err);
          },
        );
    });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearResultCache();
    for (const timer of Array.from(pendingTimers)) {
      clearTrackedTimer(timer);
    }
    consumedRounds.clear();
    cancelRoundWaiters();
    try {
      if (channel) {
        channel.onmessage = null;
        channel.close();
      }
    } catch {
      /* ignore */
    }
  }

  function stats() {
    let pendingWaiters = 0;
    for (const list of roundWaiters.values()) {
      pendingWaiters += list.length;
    }
    return {
      cachedResults: cached ? 1 : 0,
      pendingWaiters,
      activeTimers: pendingTimers.size,
    };
  }

  return {
    isSupported: () => supported,
    tabId,
    coordinateRefresh,
    notifyLogin,
    coordinateLogout,
    dispose,
    stats,
  };
}
