package app.hehuoda.preview.auth;

/**
 * 原生安全存储的底层能力边界，将 Keystore / AtomicFile 与可测试状态机隔离。
 */
public interface AuthStorageBackend {

    enum ErrorCode {
        KEYSTORE_UNAVAILABLE,
        DECRYPT_FAILED,
        STORAGE_IO_FAILED
    }

    final class BackendException extends Exception {
        private final ErrorCode code;
        private final String diagnostic;

        public BackendException(ErrorCode code, String diagnostic) {
            super(code.name() + ":" + diagnostic);
            this.code = code;
            this.diagnostic = diagnostic;
        }

        public BackendException(ErrorCode code, String diagnostic, Throwable cause) {
            super(code.name() + ":" + diagnostic, cause);
            this.code = code;
            this.diagnostic = diagnostic;
        }

        public ErrorCode getCode() {
            return code;
        }

        public String getDiagnostic() {
            return diagnostic;
        }
    }

    boolean hasCipherFile() throws BackendException;

    String readCipherFile() throws BackendException;

    void writeCipherFileAndVerify(String envelope) throws BackendException;

    void deleteCipherFileAndVerify() throws BackendException;

    String encrypt(String plainText) throws BackendException;

    String decrypt(String envelope) throws BackendException;

    void deleteKeyEntryAndVerify() throws BackendException;

    boolean hasPendingLogoutFlag() throws BackendException;

    void writePendingLogoutFlagAndVerify() throws BackendException;

    void deletePendingLogoutFlagAndVerify() throws BackendException;

    String readInflightRefreshRecord() throws BackendException;

    void writeInflightRefreshRecordAndVerify(String record) throws BackendException;

    void deleteInflightRefreshRecordAndVerify() throws BackendException;
}
