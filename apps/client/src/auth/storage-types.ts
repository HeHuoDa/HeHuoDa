export type AuthStorageErrorCode =
  | "KEYSTORE_UNAVAILABLE"
  | "DECRYPT_FAILED"
  | "STORAGE_IO_FAILED"
  | "PENDING_ROTATION_INTERRUPTED"
  | "BRIDGE_MISMATCH"
  | "STALE_GENERATION";

export type StorageOperation =
  | "read"
  | "write"
  | "beginRefresh"
  | "commitRefresh"
  | "abortRefresh"
  | "beginLogout"
  | "completeLogout"
  | "invalidate";

export type StoragePhase = "completed" | "failed" | "stale";

export interface RawBridgeResponse {
  ok: boolean;
  operation: string;
  phase: string;
  status: string;
  requestId: string;
  generation: number;
  value?: string;
  errorCode?: string;
  diagnostic?: string;
  markerCleared?: boolean;
  keyRevoked?: boolean;
  hadPendingLogout?: boolean;
}

export type StorageReadResult =
  | { status: "available"; token: string }
  | { status: "empty"; hadPendingLogout: boolean }
  | {
      status: "unavailable";
      errorCode:
        "KEYSTORE_UNAVAILABLE" | "STORAGE_IO_FAILED" | "BRIDGE_MISMATCH";
      diagnostic: string | null;
    }
  | {
      status: "invalidated";
      errorCode: "DECRYPT_FAILED" | "PENDING_ROTATION_INTERRUPTED";
      diagnostic: string | null;
    }
  | { status: "stale" };

export interface StorageActionResult {
  ok: boolean;
  stale?: boolean;
  status: string;
  errorCode: AuthStorageErrorCode | null;
  diagnostic: string | null;
  markerCleared: boolean;
  keyRevoked: boolean;
}

export interface AsyncAuthStorage {
  readonly persistent: boolean;
  read(generation: number): Promise<StorageReadResult>;
  write(token: string, generation: number): Promise<StorageActionResult>;
  beginRefresh(
    roundId: string,
    generation: number,
  ): Promise<StorageActionResult>;
  commitRefresh(
    token: string,
    roundId: string,
    generation: number,
  ): Promise<StorageActionResult>;
  abortRefresh(
    roundId: string,
    resultUnknown: boolean,
    generation: number,
  ): Promise<StorageActionResult>;
  beginLogout(generation: number): Promise<StorageActionResult>;
  completeLogout(generation: number): Promise<StorageActionResult>;
  invalidateGeneration(generation: number): Promise<StorageActionResult>;
}

const SUCCESS_STATUSES: Record<StorageOperation, readonly string[]> = {
  read: ["available", "empty"],
  write: ["written"],
  beginRefresh: ["recorded"],
  commitRefresh: ["written"],
  abortRefresh: ["aborted"],
  beginLogout: ["marked"],
  completeLogout: ["cleared"],
  invalidate: ["invalidated"],
};

const FAILURE_STATUSES: Record<StorageOperation, readonly string[]> = {
  read: ["unavailable", "invalidated"],
  write: ["unavailable"],
  beginRefresh: ["unavailable"],
  commitRefresh: ["unavailable"],
  abortRefresh: ["unavailable"],
  beginLogout: ["unavailable"],
  completeLogout: ["unavailable"],
  invalidate: ["unavailable"],
};

export function verifyBridgeResponse(
  raw: unknown,
  expectedOperation: StorageOperation,
  expectedRequestId: string,
  expectedGeneration: number,
): RawBridgeResponse | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  if (
    typeof r.ok !== "boolean" ||
    r.operation !== expectedOperation ||
    r.requestId !== expectedRequestId ||
    typeof r.generation !== "number" ||
    !Number.isInteger(r.generation) ||
    r.generation !== expectedGeneration ||
    typeof r.phase !== "string" ||
    typeof r.status !== "string"
  ) {
    return null;
  }
  if (!["completed", "failed", "stale"].includes(r.phase)) {
    return null;
  }
  if (r.phase === "stale") {
    if (r.status !== "stale" || r.ok !== false) return null;
  } else if (r.phase === "completed") {
    if (
      r.ok !== true ||
      !SUCCESS_STATUSES[expectedOperation].includes(r.status)
    ) {
      return null;
    }
  } else if (
    r.ok !== false ||
    !FAILURE_STATUSES[expectedOperation].includes(r.status)
  ) {
    return null;
  }
  if (
    expectedOperation === "read" &&
    r.status === "available" &&
    (typeof r.value !== "string" || r.value.trim().length === 0)
  ) {
    return null;
  }
  return r as unknown as RawBridgeResponse;
}
