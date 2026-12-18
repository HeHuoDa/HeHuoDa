import {
  verifyBridgeResponse,
  type AsyncAuthStorage,
  type AuthStorageErrorCode,
  type RawBridgeResponse,
  type StorageActionResult,
  type StorageOperation,
  type StorageReadResult,
} from "./storage-types";

export interface SecureAuthStoragePluginApi {
  readToken(options: {
    requestId: string;
    generation: number;
  }): Promise<unknown>;
  writeToken(options: {
    token: string;
    requestId: string;
    generation: number;
  }): Promise<unknown>;
  beginRefresh(options: {
    roundId: string;
    requestId: string;
    generation: number;
  }): Promise<unknown>;
  commitRefresh(options: {
    token: string;
    roundId: string;
    requestId: string;
    generation: number;
  }): Promise<unknown>;
  abortRefresh(options: {
    roundId: string;
    resultUnknown: boolean;
    requestId: string;
    generation: number;
  }): Promise<unknown>;
  beginLogout(options: {
    requestId: string;
    generation: number;
  }): Promise<unknown>;
  completeLogout(options: {
    requestId: string;
    generation: number;
  }): Promise<unknown>;
  invalidateGeneration(options: {
    requestId: string;
    generation: number;
  }): Promise<unknown>;
}

// 用普通对象包裹 Capacitor Proxy，避免 async 函数把 proxy.then 当作 Thenable 调用导致永久挂起
let cachedNativePlugin: { api: SecureAuthStoragePluginApi } | null = null;

async function resolveNativePlugin(): Promise<{
  api: SecureAuthStoragePluginApi;
}> {
  if (cachedNativePlugin) return cachedNativePlugin;
  const { registerPlugin } = await import("@capacitor/core");
  cachedNativePlugin = {
    api: registerPlugin<SecureAuthStoragePluginApi>("SecureAuthStorage"),
  };
  return cachedNativePlugin;
}

function nextRequestId(): string {
  const randomUuid = globalThis.crypto?.randomUUID?.bind(globalThis.crypto);
  if (typeof randomUuid === "function") return randomUuid();
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeErrorCode(
  code: unknown,
  fallback: AuthStorageErrorCode,
): AuthStorageErrorCode {
  switch (code) {
    case "KEYSTORE_UNAVAILABLE":
    case "DECRYPT_FAILED":
    case "STORAGE_IO_FAILED":
    case "PENDING_ROTATION_INTERRUPTED":
    case "BRIDGE_MISMATCH":
    case "STALE_GENERATION":
      return code;
    default:
      return fallback;
  }
}

function actionFailure(
  errorCode: AuthStorageErrorCode,
  diagnostic: string | null,
  stale = false,
): StorageActionResult {
  return {
    ok: false,
    stale,
    status: stale ? "stale" : "unavailable",
    errorCode,
    diagnostic,
    markerCleared: false,
    keyRevoked: false,
  };
}

function toActionResult(
  verified: RawBridgeResponse | null,
): StorageActionResult {
  if (!verified) {
    return actionFailure("BRIDGE_MISMATCH", "bridge-envelope-mismatch");
  }
  if (verified.phase === "stale") {
    return actionFailure("STALE_GENERATION", verified.diagnostic ?? null, true);
  }
  return {
    ok: verified.ok,
    status: verified.status,
    errorCode: verified.ok
      ? null
      : normalizeErrorCode(verified.errorCode, "STORAGE_IO_FAILED"),
    diagnostic: verified.diagnostic ?? null,
    markerCleared: verified.markerCleared === true,
    keyRevoked: verified.keyRevoked === true,
  };
}

export function createAndroidAsyncAuthStorage(
  plugin?: SecureAuthStoragePluginApi,
  createId: () => string = nextRequestId,
): AsyncAuthStorage {
  const getPluginBox = async (): Promise<{
    api: SecureAuthStoragePluginApi;
  }> => (plugin ? { api: plugin } : await resolveNativePlugin());

  async function callAction(
    operation: Exclude<StorageOperation, "read">,
    generation: number,
    invoke: (
      nativePlugin: SecureAuthStoragePluginApi,
      requestId: string,
    ) => Promise<unknown>,
  ): Promise<StorageActionResult> {
    const requestId = createId();
    try {
      const { api: nativePlugin } = await getPluginBox();
      const raw = await invoke(nativePlugin, requestId);
      return toActionResult(
        verifyBridgeResponse(raw, operation, requestId, generation),
      );
    } catch {
      return actionFailure("STORAGE_IO_FAILED", "bridge-call-rejected");
    }
  }

  return {
    persistent: true,
    async read(generation): Promise<StorageReadResult> {
      const requestId = createId();
      let raw: unknown;
      try {
        const { api: nativePlugin } = await getPluginBox();
        raw = await nativePlugin.readToken({ requestId, generation });
      } catch {
        return {
          status: "unavailable",
          errorCode: "STORAGE_IO_FAILED",
          diagnostic: "bridge-call-rejected",
        };
      }
      const verified = verifyBridgeResponse(raw, "read", requestId, generation);
      if (!verified) {
        return {
          status: "unavailable",
          errorCode: "BRIDGE_MISMATCH",
          diagnostic: "bridge-envelope-mismatch",
        };
      }
      if (verified.phase === "stale") {
        return { status: "stale" };
      }
      if (verified.status === "available") {
        return { status: "available", token: verified.value! };
      }
      if (verified.status === "empty") {
        return {
          status: "empty",
          hadPendingLogout: verified.hadPendingLogout === true,
        };
      }
      if (verified.status === "invalidated") {
        return {
          status: "invalidated",
          errorCode:
            verified.errorCode === "PENDING_ROTATION_INTERRUPTED"
              ? "PENDING_ROTATION_INTERRUPTED"
              : "DECRYPT_FAILED",
          diagnostic: verified.diagnostic ?? null,
        };
      }
      return {
        status: "unavailable",
        errorCode:
          verified.errorCode === "KEYSTORE_UNAVAILABLE"
            ? "KEYSTORE_UNAVAILABLE"
            : "STORAGE_IO_FAILED",
        diagnostic: verified.diagnostic ?? null,
      };
    },
    write(token, generation) {
      return callAction("write", generation, (nativePlugin, requestId) =>
        nativePlugin.writeToken({ token, requestId, generation }),
      );
    },
    beginRefresh(roundId, generation) {
      return callAction("beginRefresh", generation, (nativePlugin, requestId) =>
        nativePlugin.beginRefresh({ roundId, requestId, generation }),
      );
    },
    commitRefresh(token, roundId, generation) {
      return callAction(
        "commitRefresh",
        generation,
        (nativePlugin, requestId) =>
          nativePlugin.commitRefresh({ token, roundId, requestId, generation }),
      );
    },
    abortRefresh(roundId, resultUnknown, generation) {
      return callAction("abortRefresh", generation, (nativePlugin, requestId) =>
        nativePlugin.abortRefresh({
          roundId,
          resultUnknown,
          requestId,
          generation,
        }),
      );
    },
    beginLogout(generation) {
      return callAction("beginLogout", generation, (nativePlugin, requestId) =>
        nativePlugin.beginLogout({ requestId, generation }),
      );
    },
    completeLogout(generation) {
      return callAction(
        "completeLogout",
        generation,
        (nativePlugin, requestId) =>
          nativePlugin.completeLogout({ requestId, generation }),
      );
    },
    invalidateGeneration(generation) {
      return callAction("invalidate", generation, (nativePlugin, requestId) =>
        nativePlugin.invalidateGeneration({ requestId, generation }),
      );
    },
  };
}

export function emptyAsyncAuthStorage(): AsyncAuthStorage {
  const noop = async (): Promise<StorageActionResult> => ({
    ok: true,
    status: "noop",
    errorCode: null,
    diagnostic: null,
    markerCleared: true,
    keyRevoked: false,
  });
  return {
    persistent: false,
    read: async () => ({ status: "empty", hadPendingLogout: false }),
    write: noop,
    beginRefresh: noop,
    commitRefresh: noop,
    abortRefresh: noop,
    beginLogout: noop,
    completeLogout: noop,
    invalidateGeneration: noop,
  };
}
