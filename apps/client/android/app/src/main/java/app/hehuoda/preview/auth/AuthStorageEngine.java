package app.hehuoda.preview.auth;

import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 串行安全存储引擎：管理密文读写删核验、代次隔离、退出意图保护与刷新在途记录。
 * 不承载账号或业务登录逻辑，也不在任何日志或异常中输出明文、密文或密钥。
 */
public final class AuthStorageEngine {

    public static final String ERROR_PENDING_ROTATION_INTERRUPTED = "PENDING_ROTATION_INTERRUPTED";
    public static final String ERROR_STALE_GENERATION = "STALE_GENERATION";

    public static final class StorageResult {
        public final boolean ok;
        public final String operation;
        public final String phase;
        public final String status;
        public final String requestId;
        public final long generation;
        public final String value;
        public final String errorCode;
        public final String diagnostic;
        public final boolean markerCleared;
        public final boolean keyRevoked;
        public final boolean hadPendingLogout;

        private StorageResult(
            boolean ok,
            String operation,
            String phase,
            String status,
            String requestId,
            long generation,
            String value,
            String errorCode,
            String diagnostic,
            boolean markerCleared,
            boolean keyRevoked,
            boolean hadPendingLogout
        ) {
            this.ok = ok;
            this.operation = operation;
            this.phase = phase;
            this.status = status;
            this.requestId = requestId;
            this.generation = generation;
            this.value = value;
            this.errorCode = errorCode;
            this.diagnostic = diagnostic;
            this.markerCleared = markerCleared;
            this.keyRevoked = keyRevoked;
            this.hadPendingLogout = hadPendingLogout;
        }

        static StorageResult success(String op, String status, String requestId, long generation) {
            return new StorageResult(true, op, "completed", status, requestId, generation, null, null, null, false, false, false);
        }

        static StorageResult withValue(String op, String requestId, long generation, String value) {
            return new StorageResult(true, op, "completed", "available", requestId, generation, value, null, null, false, false, false);
        }

        static StorageResult empty(String requestId, long generation, boolean hadPendingLogout) {
            return new StorageResult(true, "read", "completed", "empty", requestId, generation, null, null, null, false, false, hadPendingLogout);
        }

        static StorageResult failure(String op, String status, String requestId, long generation, String errorCode, String diagnostic) {
            return new StorageResult(false, op, "failed", status, requestId, generation, null, errorCode, diagnostic, false, false, false);
        }

        static StorageResult stale(String op, String requestId, long generation) {
            return new StorageResult(false, op, "stale", "stale", requestId, generation, null, ERROR_STALE_GENERATION, "generation-superseded", false, false, false);
        }

        static StorageResult logoutDone(
            boolean ok,
            String status,
            String requestId,
            long generation,
            String errorCode,
            String diagnostic,
            boolean markerCleared,
            boolean keyRevoked
        ) {
            return new StorageResult(ok, "completeLogout", ok ? "completed" : "failed", status, requestId, generation, null, errorCode, diagnostic, markerCleared, keyRevoked, false);
        }
    }

    public interface ResultListener {
        void onResult(StorageResult result);
    }

    private final AuthStorageBackend backend;
    private final ExecutorService executor;
    private final AtomicLong latestGeneration = new AtomicLong(0L);

    public AuthStorageEngine(AuthStorageBackend backend) {
        this(
            backend,
            Executors.newSingleThreadExecutor(runnable -> {
                Thread thread = new Thread(runnable, "hehuoda-auth-storage");
                thread.setDaemon(true);
                return thread;
            })
        );
    }

    AuthStorageEngine(AuthStorageBackend backend, ExecutorService executor) {
        this.backend = backend;
        this.executor = executor;
    }

    public long getLatestGeneration() {
        return latestGeneration.get();
    }

    public void shutdown() {
        executor.shutdown();
    }

    private void advanceGenerationFloor(long generation) {
        latestGeneration.updateAndGet(current -> Math.max(current, generation));
    }

    private boolean isStale(long generation) {
        return generation < latestGeneration.get();
    }

    public Future<StorageResult> read(String requestId, long generation, ResultListener listener) {
        advanceGenerationFloor(generation);
        return submitTask(() -> doRead(requestId, generation), listener);
    }

    public Future<StorageResult> write(String token, String requestId, long generation, ResultListener listener) {
        advanceGenerationFloor(generation);
        return submitTask(() -> doWrite(token, requestId, generation), listener);
    }

    public Future<StorageResult> beginRefresh(String roundId, String requestId, long generation, ResultListener listener) {
        advanceGenerationFloor(generation);
        return submitTask(() -> doBeginRefresh(roundId, requestId, generation), listener);
    }

    public Future<StorageResult> commitRefresh(String newToken, String roundId, String requestId, long generation, ResultListener listener) {
        advanceGenerationFloor(generation);
        return submitTask(() -> doCommitRefresh(newToken, roundId, requestId, generation), listener);
    }

    public Future<StorageResult> abortRefresh(String roundId, boolean resultUnknown, String requestId, long generation, ResultListener listener) {
        advanceGenerationFloor(generation);
        return submitTask(() -> doAbortRefresh(roundId, resultUnknown, requestId, generation), listener);
    }

    public Future<StorageResult> beginLogout(String requestId, long generation, ResultListener listener) {
        advanceGenerationFloor(generation);
        return submitTask(() -> doBeginLogout(requestId, generation), listener);
    }

    public Future<StorageResult> completeLogout(String requestId, long generation, ResultListener listener) {
        advanceGenerationFloor(generation);
        return submitTask(() -> doCompleteLogout(requestId, generation), listener);
    }

    public Future<StorageResult> invalidateGeneration(String requestId, long generation, ResultListener listener) {
        advanceGenerationFloor(generation);
        return submitTask(() -> {
            if (isStale(generation)) {
                return StorageResult.stale("invalidate", requestId, generation);
            }
            return StorageResult.success("invalidate", "invalidated", requestId, generation);
        }, listener);
    }

    public StorageResult readSync(String requestId, long generation) throws ExecutionException, InterruptedException {
        return read(requestId, generation, null).get();
    }

    public StorageResult writeSync(String token, String requestId, long generation) throws ExecutionException, InterruptedException {
        return write(token, requestId, generation, null).get();
    }

    public StorageResult beginRefreshSync(String roundId, String requestId, long generation) throws ExecutionException, InterruptedException {
        return beginRefresh(roundId, requestId, generation, null).get();
    }

    public StorageResult commitRefreshSync(String newToken, String roundId, String requestId, long generation)
        throws ExecutionException, InterruptedException {
        return commitRefresh(newToken, roundId, requestId, generation, null).get();
    }

    public StorageResult abortRefreshSync(String roundId, boolean resultUnknown, String requestId, long generation)
        throws ExecutionException, InterruptedException {
        return abortRefresh(roundId, resultUnknown, requestId, generation, null).get();
    }

    public StorageResult beginLogoutSync(String requestId, long generation) throws ExecutionException, InterruptedException {
        return beginLogout(requestId, generation, null).get();
    }

    public StorageResult completeLogoutSync(String requestId, long generation) throws ExecutionException, InterruptedException {
        return completeLogout(requestId, generation, null).get();
    }

    public StorageResult invalidateGenerationSync(String requestId, long generation) throws ExecutionException, InterruptedException {
        return invalidateGeneration(requestId, generation, null).get();
    }

    private Future<StorageResult> submitTask(Callable<StorageResult> task, ResultListener listener) {
        return executor.submit(() -> {
            StorageResult result = task.call();
            if (listener != null) {
                listener.onResult(result);
            }
            return result;
        });
    }

    private StorageResult doRead(String requestId, long generation) {
        if (isStale(generation)) {
            return StorageResult.stale("read", requestId, generation);
        }
        try {
            if (backend.hasPendingLogoutFlag()) {
                CleanupOutcome cleanup = cleanupCipherAndKey();
                if (!cleanup.cleared) {
                    return StorageResult.failure(
                        "read",
                        "unavailable",
                        requestId,
                        generation,
                        AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED.name(),
                        cleanup.diagnostic
                    );
                }
                try {
                    backend.deleteInflightRefreshRecordAndVerify();
                } catch (AuthStorageBackend.BackendException ignored) {
                    // 退出清理优先保证密文与密钥已不可恢复
                }
                try {
                    backend.deletePendingLogoutFlagAndVerify();
                } catch (AuthStorageBackend.BackendException e) {
                    return StorageResult.failure(
                        "read",
                        "unavailable",
                        requestId,
                        generation,
                        e.getCode().name(),
                        e.getDiagnostic()
                    );
                }
                return StorageResult.empty(requestId, generation, true);
            }
        } catch (AuthStorageBackend.BackendException e) {
            return StorageResult.failure("read", "unavailable", requestId, generation, e.getCode().name(), e.getDiagnostic());
        }

        try {
            String inflight = backend.readInflightRefreshRecord();
            if (inflight != null && !inflight.isEmpty()) {
                CleanupOutcome cleanup = cleanupCipherAndKey();
                if (cleanup.cleared) {
                    try {
                        backend.deleteInflightRefreshRecordAndVerify();
                    } catch (AuthStorageBackend.BackendException ignored) {
                        // 下次冷启动仍会继续阻断旧凭据
                    }
                }
                return StorageResult.failure(
                    "read",
                    "invalidated",
                    requestId,
                    generation,
                    ERROR_PENDING_ROTATION_INTERRUPTED,
                    "inflight-refresh-interrupted"
                );
            }
        } catch (AuthStorageBackend.BackendException e) {
            return StorageResult.failure("read", "unavailable", requestId, generation, e.getCode().name(), e.getDiagnostic());
        }

        String envelope;
        try {
            envelope = backend.readCipherFile();
        } catch (AuthStorageBackend.BackendException e) {
            return StorageResult.failure("read", "unavailable", requestId, generation, e.getCode().name(), e.getDiagnostic());
        }

        if (envelope == null) {
            return StorageResult.empty(requestId, generation, false);
        }

        try {
            String plain = backend.decrypt(envelope);
            if (plain == null || plain.isEmpty()) {
                bestEffortDeleteCipher();
                return StorageResult.failure(
                    "read",
                    "invalidated",
                    requestId,
                    generation,
                    AuthStorageBackend.ErrorCode.DECRYPT_FAILED.name(),
                    "empty-plaintext"
                );
            }
            if (isStale(generation)) {
                return StorageResult.stale("read", requestId, generation);
            }
            return StorageResult.withValue("read", requestId, generation, plain);
        } catch (AuthStorageBackend.BackendException e) {
            if (e.getCode() == AuthStorageBackend.ErrorCode.DECRYPT_FAILED) {
                bestEffortDeleteCipher();
                return StorageResult.failure("read", "invalidated", requestId, generation, e.getCode().name(), e.getDiagnostic());
            }
            // KEYSTORE_UNAVAILABLE 或 STORAGE_IO_FAILED：保留密文，供恢复路径复查
            return StorageResult.failure("read", "unavailable", requestId, generation, e.getCode().name(), e.getDiagnostic());
        }
    }

    private StorageResult doWrite(String token, String requestId, long generation) {
        if (isStale(generation)) {
            return StorageResult.stale("write", requestId, generation);
        }
        if (token == null || token.trim().isEmpty()) {
            return StorageResult.failure(
                "write",
                "unavailable",
                requestId,
                generation,
                AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED.name(),
                "blank-token"
            );
        }

        StorageResult guardResult = ensureLogoutGuardResolved("write", requestId, generation);
        if (guardResult != null) {
            return guardResult;
        }
        if (isStale(generation)) {
            return StorageResult.stale("write", requestId, generation);
        }

        try {
            backend.deleteInflightRefreshRecordAndVerify();
        } catch (AuthStorageBackend.BackendException e) {
            return StorageResult.failure("write", "unavailable", requestId, generation, e.getCode().name(), e.getDiagnostic());
        }

        try {
            String envelope = backend.encrypt(token);
            if (isStale(generation)) {
                return StorageResult.stale("write", requestId, generation);
            }
            backend.writeCipherFileAndVerify(envelope);
            String readBack = backend.readCipherFile();
            if (!envelope.equals(readBack) || !token.equals(backend.decrypt(readBack))) {
                bestEffortDeleteCipher();
                return StorageResult.failure(
                    "write",
                    "unavailable",
                    requestId,
                    generation,
                    AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED.name(),
                    "write-verify-mismatch"
                );
            }
            if (isStale(generation)) {
                // 若写回期间代次已作废（例如用户已触发退出或换号），清理新写入以免旧账号残留
                bestEffortDeleteCipher();
                return StorageResult.stale("write", requestId, generation);
            }
            return StorageResult.success("write", "written", requestId, generation);
        } catch (AuthStorageBackend.BackendException e) {
            bestEffortDeleteCipher();
            return StorageResult.failure("write", "unavailable", requestId, generation, e.getCode().name(), e.getDiagnostic());
        }
    }

    private StorageResult doBeginRefresh(String roundId, String requestId, long generation) {
        if (isStale(generation)) {
            return StorageResult.stale("beginRefresh", requestId, generation);
        }
        if (roundId == null || roundId.trim().isEmpty() || roundId.contains("|")) {
            return StorageResult.failure(
                "beginRefresh",
                "unavailable",
                requestId,
                generation,
                AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED.name(),
                "invalid-round-id"
            );
        }
        try {
            if (backend.hasPendingLogoutFlag()) {
                return StorageResult.failure(
                    "beginRefresh",
                    "unavailable",
                    requestId,
                    generation,
                    AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED.name(),
                    "pending-logout-active"
                );
            }
            String payload = encodeInflightRecord(roundId, generation);
            backend.writeInflightRefreshRecordAndVerify(payload);
            String readBack = backend.readInflightRefreshRecord();
            if (!payload.equals(readBack)) {
                return StorageResult.failure(
                    "beginRefresh",
                    "unavailable",
                    requestId,
                    generation,
                    AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED.name(),
                    "inflight-verify-mismatch"
                );
            }
            if (isStale(generation)) {
                try {
                    backend.deleteInflightRefreshRecordAndVerify();
                } catch (AuthStorageBackend.BackendException ignored) {}
                return StorageResult.stale("beginRefresh", requestId, generation);
            }
            return StorageResult.success("beginRefresh", "recorded", requestId, generation);
        } catch (AuthStorageBackend.BackendException e) {
            return StorageResult.failure("beginRefresh", "unavailable", requestId, generation, e.getCode().name(), e.getDiagnostic());
        }
    }

    private StorageResult doCommitRefresh(String newToken, String roundId, String requestId, long generation) {
        if (isStale(generation)) {
            return StorageResult.stale("commitRefresh", requestId, generation);
        }
        if (newToken == null || newToken.trim().isEmpty()) {
            return StorageResult.failure(
                "commitRefresh",
                "unavailable",
                requestId,
                generation,
                AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED.name(),
                "blank-token"
            );
        }
        try {
            if (backend.hasPendingLogoutFlag()) {
                return StorageResult.failure(
                    "commitRefresh",
                    "unavailable",
                    requestId,
                    generation,
                    AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED.name(),
                    "pending-logout-active"
                );
            }
            String expectedRecord = encodeInflightRecord(roundId, generation);
            String existingRecord = backend.readInflightRefreshRecord();
            if (!expectedRecord.equals(existingRecord)) {
                return StorageResult.failure(
                    "commitRefresh",
                    "unavailable",
                    requestId,
                    generation,
                    AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED.name(),
                    "inflight-record-mismatch"
                );
            }
            String envelope = backend.encrypt(newToken);
            if (isStale(generation)) {
                return StorageResult.stale("commitRefresh", requestId, generation);
            }
            backend.writeCipherFileAndVerify(envelope);
            String readBack = backend.readCipherFile();
            if (!envelope.equals(readBack) || !newToken.equals(backend.decrypt(readBack))) {
                // 写回核验失败时清除旧密文，禁止重放旧 Refresh Token
                bestEffortDeleteCipher();
                return StorageResult.failure(
                    "commitRefresh",
                    "unavailable",
                    requestId,
                    generation,
                    AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED.name(),
                    "commit-verify-mismatch"
                );
            }
            if (isStale(generation)) {
                bestEffortDeleteCipher();
                return StorageResult.stale("commitRefresh", requestId, generation);
            }
            backend.deleteInflightRefreshRecordAndVerify();
            return StorageResult.success("commitRefresh", "written", requestId, generation);
        } catch (AuthStorageBackend.BackendException e) {
            bestEffortDeleteCipher();
            return StorageResult.failure("commitRefresh", "unavailable", requestId, generation, e.getCode().name(), e.getDiagnostic());
        }
    }

    private StorageResult doAbortRefresh(String roundId, boolean resultUnknown, String requestId, long generation) {
        if (isStale(generation) && !resultUnknown) {
            return StorageResult.stale("abortRefresh", requestId, generation);
        }
        try {
            if (resultUnknown) {
                CleanupOutcome cleanup = cleanupCipherAndKey();
                if (!cleanup.cleared) {
                    return StorageResult.failure(
                        "abortRefresh",
                        "unavailable",
                        requestId,
                        generation,
                        AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED.name(),
                        cleanup.diagnostic
                    );
                }
                backend.deleteInflightRefreshRecordAndVerify();
                return StorageResult.success("abortRefresh", "aborted", requestId, generation);
            }
            String expectedRecord = encodeInflightRecord(roundId, generation);
            String existingRecord = backend.readInflightRefreshRecord();
            if (existingRecord == null || expectedRecord.equals(existingRecord)) {
                backend.deleteInflightRefreshRecordAndVerify();
            }
            return StorageResult.success("abortRefresh", "aborted", requestId, generation);
        } catch (AuthStorageBackend.BackendException e) {
            return StorageResult.failure("abortRefresh", "unavailable", requestId, generation, e.getCode().name(), e.getDiagnostic());
        }
    }

    private StorageResult doBeginLogout(String requestId, long generation) {
        if (isStale(generation)) {
            return StorageResult.stale("beginLogout", requestId, generation);
        }
        try {
            backend.writePendingLogoutFlagAndVerify();
            if (!backend.hasPendingLogoutFlag()) {
                return StorageResult.failure(
                    "beginLogout",
                    "unavailable",
                    requestId,
                    generation,
                    AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED.name(),
                    "logout-flag-verify-failed"
                );
            }
            return StorageResult.success("beginLogout", "marked", requestId, generation);
        } catch (AuthStorageBackend.BackendException e) {
            return StorageResult.failure("beginLogout", "unavailable", requestId, generation, e.getCode().name(), e.getDiagnostic());
        }
    }

    private StorageResult doCompleteLogout(String requestId, long generation) {
        if (isStale(generation)) {
            return StorageResult.stale("completeLogout", requestId, generation);
        }
        boolean flagWritten = false;
        try {
            backend.writePendingLogoutFlagAndVerify();
            flagWritten = backend.hasPendingLogoutFlag();
        } catch (AuthStorageBackend.BackendException ignored) {
            flagWritten = false;
        }

        try {
            backend.deleteInflightRefreshRecordAndVerify();
        } catch (AuthStorageBackend.BackendException ignored) {
            // 继续优先清理密文或撤销密钥
        }

        CleanupOutcome cleanup = cleanupCipherAndKey();
        if (!cleanup.cleared) {
            return StorageResult.logoutDone(
                false,
                "unavailable",
                requestId,
                generation,
                AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED.name(),
                flagWritten ? cleanup.diagnostic : "double-delete-and-flag-failed",
                false,
                false
            );
        }

        try {
            backend.deletePendingLogoutFlagAndVerify();
            if (backend.hasPendingLogoutFlag()) {
                return StorageResult.logoutDone(
                    false,
                    "unavailable",
                    requestId,
                    generation,
                    AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED.name(),
                    "logout-flag-still-present",
                    false,
                    cleanup.keyRevoked
                );
            }
            return StorageResult.logoutDone(true, "cleared", requestId, generation, null, cleanup.diagnostic, true, cleanup.keyRevoked);
        } catch (AuthStorageBackend.BackendException e) {
            return StorageResult.logoutDone(
                false,
                "unavailable",
                requestId,
                generation,
                e.getCode().name(),
                e.getDiagnostic(),
                false,
                cleanup.keyRevoked
            );
        }
    }

    private StorageResult ensureLogoutGuardResolved(String op, String requestId, long generation) {
        try {
            if (!backend.hasPendingLogoutFlag()) {
                return null;
            }
            CleanupOutcome cleanup = cleanupCipherAndKey();
            if (!cleanup.cleared) {
                return StorageResult.failure(
                    op,
                    "unavailable",
                    requestId,
                    generation,
                    AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED.name(),
                    cleanup.diagnostic
                );
            }
            backend.deletePendingLogoutFlagAndVerify();
            if (backend.hasPendingLogoutFlag()) {
                return StorageResult.failure(
                    op,
                    "unavailable",
                    requestId,
                    generation,
                    AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED.name(),
                    "logout-flag-still-present"
                );
            }
            return null;
        } catch (AuthStorageBackend.BackendException e) {
            return StorageResult.failure(op, "unavailable", requestId, generation, e.getCode().name(), e.getDiagnostic());
        }
    }

    private static final class CleanupOutcome {
        final boolean cleared;
        final boolean keyRevoked;
        final String diagnostic;

        CleanupOutcome(boolean cleared, boolean keyRevoked, String diagnostic) {
            this.cleared = cleared;
            this.keyRevoked = keyRevoked;
            this.diagnostic = diagnostic;
        }
    }

    private CleanupOutcome cleanupCipherAndKey() {
        try {
            backend.deleteCipherFileAndVerify();
            if (!backend.hasCipherFile()) {
                return new CleanupOutcome(true, false, null);
            }
        } catch (AuthStorageBackend.BackendException ignored) {
            // 文件删失败或仍存在时，回退撤销专属 Keystore 密钥并核验
        }
        try {
            backend.deleteKeyEntryAndVerify();
            return new CleanupOutcome(true, true, "key-revoked-fallback");
        } catch (AuthStorageBackend.BackendException e) {
            return new CleanupOutcome(false, false, "double-delete-failed:" + e.getDiagnostic());
        }
    }

    private void bestEffortDeleteCipher() {
        try {
            backend.deleteCipherFileAndVerify();
        } catch (AuthStorageBackend.BackendException ignored) {
            // 尽最大努力清除无效或过期密文
        }
    }

    private static String encodeInflightRecord(String roundId, long generation) {
        return roundId + "|" + generation;
    }
}
