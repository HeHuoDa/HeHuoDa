package app.hehuoda.preview.auth;

import static org.junit.Assert.*;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.junit.Test;

public class AuthStorageEngineTest {

    private static final class InMemoryFaultyBackend implements AuthStorageBackend {
        String cipherFile;
        boolean pendingLogoutFlag;
        String inflightRecord;
        SecretKey activeKey;
        final SecureRandom random = new SecureRandom();

        ErrorCode readCipherError;
        ErrorCode writeCipherError;
        ErrorCode deleteCipherError;
        ErrorCode encryptError;
        ErrorCode decryptError;
        ErrorCode deleteKeyError;
        ErrorCode readLogoutFlagError;
        ErrorCode writeLogoutFlagError;
        ErrorCode deleteLogoutFlagError;
        ErrorCode writeInflightError;
        ErrorCode readInflightError;
        ErrorCode deleteInflightError;
        CountDownLatch beforeWriteEncryptLatch;

        InMemoryFaultyBackend() throws Exception {
            generateFreshKey();
        }

        void generateFreshKey() throws Exception {
            KeyGenerator gen = KeyGenerator.getInstance("AES");
            gen.init(256);
            activeKey = gen.generateKey();
        }

        @Override
        public boolean hasCipherFile() {
            return cipherFile != null;
        }

        @Override
        public String readCipherFile() throws BackendException {
            if (readCipherError != null) {
                throw new BackendException(readCipherError, "injected-read-cipher");
            }
            return cipherFile;
        }

        @Override
        public void writeCipherFileAndVerify(String envelope) throws BackendException {
            if (writeCipherError != null) {
                throw new BackendException(writeCipherError, "injected-write-cipher");
            }
            cipherFile = envelope;
        }

        @Override
        public void deleteCipherFileAndVerify() throws BackendException {
            if (deleteCipherError != null) {
                throw new BackendException(deleteCipherError, "injected-delete-cipher");
            }
            cipherFile = null;
        }

        @Override
        public String encrypt(String plainText) throws BackendException {
            if (beforeWriteEncryptLatch != null) {
                try {
                    beforeWriteEncryptLatch.await(3, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
            if (encryptError != null) {
                throw new BackendException(encryptError, "injected-encrypt");
            }
            if (activeKey == null) {
                try {
                    generateFreshKey();
                } catch (Exception e) {
                    throw new BackendException(ErrorCode.KEYSTORE_UNAVAILABLE, "key-gen", e);
                }
            }
            try {
                byte[] iv = new byte[12];
                random.nextBytes(iv);
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, activeKey, new GCMParameterSpec(128, iv));
                byte[] encrypted = cipher.doFinal(plainText.getBytes(StandardCharsets.UTF_8));
                return (
                    "v1:" +
                    Base64.getEncoder().encodeToString(iv) +
                    ":" +
                    Base64.getEncoder().encodeToString(encrypted)
                );
            } catch (Exception e) {
                throw new BackendException(ErrorCode.KEYSTORE_UNAVAILABLE, "encrypt", e);
            }
        }

        @Override
        public String decrypt(String envelope) throws BackendException {
            if (decryptError != null) {
                throw new BackendException(decryptError, "injected-decrypt");
            }
            if (activeKey == null) {
                throw new BackendException(ErrorCode.DECRYPT_FAILED, "key-missing");
            }
            if (envelope == null || !envelope.startsWith("v1:")) {
                throw new BackendException(ErrorCode.DECRYPT_FAILED, "bad-envelope");
            }
            String[] parts = envelope.split(":", 3);
            if (parts.length != 3) {
                throw new BackendException(ErrorCode.DECRYPT_FAILED, "bad-parts");
            }
            try {
                byte[] iv = Base64.getDecoder().decode(parts[1]);
                byte[] data = Base64.getDecoder().decode(parts[2]);
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, activeKey, new GCMParameterSpec(128, iv));
                return new String(cipher.doFinal(data), StandardCharsets.UTF_8);
            } catch (Exception e) {
                throw new BackendException(ErrorCode.DECRYPT_FAILED, "decrypt-error", e);
            }
        }

        @Override
        public void deleteKeyEntryAndVerify() throws BackendException {
            if (deleteKeyError != null) {
                throw new BackendException(deleteKeyError, "injected-delete-key");
            }
            activeKey = null;
        }

        @Override
        public boolean hasPendingLogoutFlag() throws BackendException {
            if (readLogoutFlagError != null) {
                throw new BackendException(readLogoutFlagError, "injected-read-logout-flag");
            }
            return pendingLogoutFlag;
        }

        @Override
        public void writePendingLogoutFlagAndVerify() throws BackendException {
            if (writeLogoutFlagError != null) {
                throw new BackendException(writeLogoutFlagError, "injected-write-logout-flag");
            }
            pendingLogoutFlag = true;
        }

        @Override
        public void deletePendingLogoutFlagAndVerify() throws BackendException {
            if (deleteLogoutFlagError != null) {
                throw new BackendException(deleteLogoutFlagError, "injected-delete-logout-flag");
            }
            pendingLogoutFlag = false;
        }

        @Override
        public String readInflightRefreshRecord() throws BackendException {
            if (readInflightError != null) {
                throw new BackendException(readInflightError, "injected-read-inflight");
            }
            return inflightRecord;
        }

        @Override
        public void writeInflightRefreshRecordAndVerify(String record) throws BackendException {
            if (writeInflightError != null) {
                throw new BackendException(writeInflightError, "injected-write-inflight");
            }
            inflightRecord = record;
        }

        @Override
        public void deleteInflightRefreshRecordAndVerify() throws BackendException {
            if (deleteInflightError != null) {
                throw new BackendException(deleteInflightError, "injected-delete-inflight");
            }
            inflightRecord = null;
        }
    }

    @Test
    public void writeReplaceReadAcrossRestartAndDeleteProducesEmpty() throws Exception {
        InMemoryFaultyBackend backend = new InMemoryFaultyBackend();
        AuthStorageEngine firstProcess = new AuthStorageEngine(backend);

        assertEquals("empty", firstProcess.readSync("r1", 0).status);

        AuthStorageEngine.StorageResult writeK1 = firstProcess.writeSync("rt_K1", "r2", 1);
        assertTrue(writeK1.ok);
        assertEquals("written", writeK1.status);
        String envK1 = backend.cipherFile;
        assertNotNull(envK1);
        assertTrue(envK1.startsWith("v1:"));

        // 重启新实例回读 K1，并写入同明文时 IV 必须改变
        firstProcess.shutdown();
        AuthStorageEngine secondProcess = new AuthStorageEngine(backend);
        AuthStorageEngine.StorageResult readK1 = secondProcess.readSync("r3", 1);
        assertTrue(readK1.ok);
        assertEquals("available", readK1.status);
        assertEquals("rt_K1", readK1.value);

        assertTrue(secondProcess.writeSync("rt_K1", "r4", 1).ok);
        assertNotEquals("每次写入必须使用新 IV", envK1, backend.cipherFile);

        // 替换为 K2 后强停回读
        assertTrue(secondProcess.writeSync("rt_K2", "r5", 1).ok);
        secondProcess.shutdown();

        AuthStorageEngine thirdProcess = new AuthStorageEngine(backend);
        AuthStorageEngine.StorageResult readK2 = thirdProcess.readSync("r6", 1);
        assertEquals("available", readK2.status);
        assertEquals("rt_K2", readK2.value);

        // 退出删除并核验不可恢复
        assertTrue(thirdProcess.beginLogoutSync("r7", 2).ok);
        AuthStorageEngine.StorageResult logout = thirdProcess.completeLogoutSync("r8", 2);
        assertTrue(logout.ok);
        assertEquals("cleared", logout.status);
        assertNull(backend.cipherFile);
        assertFalse(backend.pendingLogoutFlag);
        assertEquals("empty", thirdProcess.readSync("r9", 2).status);
        thirdProcess.shutdown();
    }

    @Test
    public void transientKeystoreAndIoErrorsPreserveCiphertext() throws Exception {
        InMemoryFaultyBackend backend = new InMemoryFaultyBackend();
        AuthStorageEngine engine = new AuthStorageEngine(backend);
        assertTrue(engine.writeSync("rt_K1", "w1", 1).ok);
        String savedEnvelope = backend.cipherFile;

        // 读时密钥库暂障：保留密文，返回 unavailable + KEYSTORE_UNAVAILABLE
        backend.decryptError = AuthStorageBackend.ErrorCode.KEYSTORE_UNAVAILABLE;
        AuthStorageEngine.StorageResult ksUnavailable = engine.readSync("r1", 1);
        assertFalse(ksUnavailable.ok);
        assertEquals("unavailable", ksUnavailable.status);
        assertEquals("KEYSTORE_UNAVAILABLE", ksUnavailable.errorCode);
        assertEquals("密文必须保留", savedEnvelope, backend.cipherFile);

        // 读时存储 IO 暂障：保留密文，返回 unavailable + STORAGE_IO_FAILED
        backend.decryptError = null;
        backend.readCipherError = AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED;
        AuthStorageEngine.StorageResult ioUnavailable = engine.readSync("r2", 1);
        assertFalse(ioUnavailable.ok);
        assertEquals("unavailable", ioUnavailable.status);
        assertEquals("STORAGE_IO_FAILED", ioUnavailable.errorCode);
        assertEquals(savedEnvelope, backend.cipherFile);

        // 故障恢复后仍能正常解密 K1
        backend.readCipherError = null;
        AuthStorageEngine.StorageResult recovered = engine.readSync("r3", 1);
        assertTrue(recovered.ok);
        assertEquals("rt_K1", recovered.value);
        engine.shutdown();
    }

    @Test
    public void corruptedCiphertextOrInvalidatedKeyCleansUpAndReportsInvalidated() throws Exception {
        InMemoryFaultyBackend backend = new InMemoryFaultyBackend();
        AuthStorageEngine engine = new AuthStorageEngine(backend);
        assertTrue(engine.writeSync("rt_K1", "w1", 1).ok);

        // 密文损坏
        backend.cipherFile = "corrupted-payload";
        AuthStorageEngine.StorageResult corrupted = engine.readSync("r1", 1);
        assertFalse(corrupted.ok);
        assertEquals("invalidated", corrupted.status);
        assertEquals("DECRYPT_FAILED", corrupted.errorCode);
        assertNull("损坏密文应被清理", backend.cipherFile);

        // 密钥失效（例如换机或系统清除密钥）
        assertTrue(engine.writeSync("rt_K2", "w2", 1).ok);
        backend.activeKey = null;
        AuthStorageEngine.StorageResult keyInvalidated = engine.readSync("r2", 1);
        assertFalse(keyInvalidated.ok);
        assertEquals("invalidated", keyInvalidated.status);
        assertEquals("DECRYPT_FAILED", keyInvalidated.errorCode);
        assertNull(backend.cipherFile);
        engine.shutdown();
    }

    @Test
    public void logoutGuardRevokesKeyOnFileDeleteFailureAndBlocksOnDoubleFailure() throws Exception {
        InMemoryFaultyBackend backend = new InMemoryFaultyBackend();
        AuthStorageEngine engine = new AuthStorageEngine(backend);
        assertTrue(engine.writeSync("rt_K1", "w1", 1).ok);

        // 文件删失败 -> 撤销密钥兜底成功
        backend.deleteCipherError = AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED;
        assertTrue(engine.beginLogoutSync("l1", 2).ok);
        AuthStorageEngine.StorageResult keyFallback = engine.completeLogoutSync("l2", 2);
        assertTrue(keyFallback.ok);
        assertTrue(keyFallback.keyRevoked);
        assertTrue(keyFallback.markerCleared);
        assertNull(backend.activeKey);

        // 重建密钥写入 K2 后，模拟删文件 + 删密钥双重失败
        backend.deleteCipherError = null;
        backend.cipherFile = null;
        backend.generateFreshKey();
        assertTrue(engine.writeSync("rt_K2", "w2", 3).ok);

        backend.deleteCipherError = AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED;
        backend.deleteKeyError = AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED;
        assertTrue(engine.beginLogoutSync("l3", 4).ok);
        AuthStorageEngine.StorageResult doubleFail = engine.completeLogoutSync("l4", 4);
        assertFalse(doubleFail.ok);
        assertEquals("STORAGE_IO_FAILED", doubleFail.errorCode);
        assertFalse(doubleFail.markerCleared);
        assertTrue("双重失败必须保留退出保护标记", backend.pendingLogoutFlag);

        // 下次启动在双重失败仍存在时禁止恢复旧账号或写入新账号
        engine.shutdown();
        AuthStorageEngine restarted = new AuthStorageEngine(backend);
        AuthStorageEngine.StorageResult blockedRead = restarted.readSync("r5", 4);
        assertFalse(blockedRead.ok);
        assertEquals("STORAGE_IO_FAILED", blockedRead.errorCode);
        AuthStorageEngine.StorageResult blockedWrite = restarted.writeSync("rt_K3", "w3", 5);
        assertFalse(blockedWrite.ok);
        assertEquals("STORAGE_IO_FAILED", blockedWrite.errorCode);

        // 存储恢复后下次读取优先补清理旧密文并返回 empty（不复活 K2）
        backend.deleteCipherError = null;
        backend.deleteKeyError = null;
        AuthStorageEngine.StorageResult resolved = restarted.readSync("r6", 5);
        assertTrue(resolved.ok);
        assertEquals("empty", resolved.status);
        assertTrue(resolved.hadPendingLogout);
        assertNull(backend.cipherFile);
        assertFalse(backend.pendingLogoutFlag);
        restarted.shutdown();
    }

    @Test
    public void inflightRefreshProtectsAgainstCrashAndUnconsumedAbortPreservesToken() throws Exception {
        InMemoryFaultyBackend backend = new InMemoryFaultyBackend();
        AuthStorageEngine engine = new AuthStorageEngine(backend);
        assertTrue(engine.writeSync("rt_K1", "w1", 1).ok);

        // 1. 确认未消费（如 429 / 轮换前 503）时结束在途并保留 K1
        assertTrue(engine.beginRefreshSync("round-1", "br1", 1).ok);
        assertNotNull(backend.inflightRecord);
        assertTrue(engine.abortRefreshSync("round-1", false, "ar1", 1).ok);
        assertNull(backend.inflightRecord);
        assertEquals("rt_K1", engine.readSync("r1", 1).value);

        // 2. 在途刷新期间进程强停重启 -> 重启后阻断旧凭据并清理
        assertTrue(engine.beginRefreshSync("round-2", "br2", 1).ok);
        engine.shutdown();

        AuthStorageEngine restarted = new AuthStorageEngine(backend);
        AuthStorageEngine.StorageResult interrupted = restarted.readSync("r2", 1);
        assertFalse(interrupted.ok);
        assertEquals("invalidated", interrupted.status);
        assertEquals(AuthStorageEngine.ERROR_PENDING_ROTATION_INTERRUPTED, interrupted.errorCode);
        assertNull("未决轮换中断后必须清理旧密文防止重放", backend.cipherFile);
        assertNull(backend.inflightRecord);

        // 3. 服务端成功返回 K2 但本地写回失败 -> 清除旧密文，禁止回退到 K1
        assertTrue(restarted.writeSync("rt_K1", "w2", 2).ok);
        assertTrue(restarted.beginRefreshSync("round-3", "br3", 2).ok);
        backend.writeCipherError = AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED;
        AuthStorageEngine.StorageResult commitFailed = restarted.commitRefreshSync("rt_K2", "round-3", "cr3", 2);
        assertFalse(commitFailed.ok);
        assertEquals("STORAGE_IO_FAILED", commitFailed.errorCode);
        assertNull("写回失败时必须删除旧凭据防重放", backend.cipherFile);
        restarted.shutdown();
    }

    @Test
    public void lateQueuedWriteFromOldGenerationIsRejectedAndDoesNotOverwriteNewAccount() throws Exception {
        InMemoryFaultyBackend backend = new InMemoryFaultyBackend();
        AuthStorageEngine engine = new AuthStorageEngine(backend);

        CountDownLatch gate = new CountDownLatch(1);
        backend.beforeWriteEncryptLatch = gate;

        // gen=1 写入在锁内排队阻塞，随后发起 gen=2 的退出与新代次操作
        Future<AuthStorageEngine.StorageResult> blockedFirst = engine.write("rt_BLOCKER", "req-0", 1, null);
        Future<AuthStorageEngine.StorageResult> lateOldWrite = engine.write("rt_OLD_USER", "req-1", 1, null);

        // 触发 gen=2 退出（在提交入队前立即推进 latestGeneration）
        Future<AuthStorageEngine.StorageResult> logout = engine.beginLogout("req-2", 2, null);
        Future<AuthStorageEngine.StorageResult> completeLogout = engine.completeLogout("req-3", 2, null);

        // 放行阻塞任务
        backend.beforeWriteEncryptLatch = null;
        gate.countDown();

        AuthStorageEngine.StorageResult r0 = blockedFirst.get(3, TimeUnit.SECONDS);
        AuthStorageEngine.StorageResult r1 = lateOldWrite.get(3, TimeUnit.SECONDS);
        AuthStorageEngine.StorageResult r2 = logout.get(3, TimeUnit.SECONDS);
        AuthStorageEngine.StorageResult r3 = completeLogout.get(3, TimeUnit.SECONDS);

        assertEquals("旧阻塞写入完成后应因代次已推进而被标记为 stale 并被清理", "stale", r0.phase);
        assertEquals("queued 旧写入应被直接隔离为 stale", "stale", r1.phase);
        assertTrue(r2.ok);
        assertTrue(r3.ok);
        assertEquals("empty", engine.readSync("req-4", 2).status);
        engine.shutdown();
    }

    @Test
    public void staleAbortRefreshWithResultUnknownDoesNotWipeNewAccountCredentials() throws Exception {
        InMemoryFaultyBackend backend = new InMemoryFaultyBackend();
        AuthStorageEngine engine = new AuthStorageEngine(backend);

        // 账号 A (gen=1) 开启在途刷新，随后用户直接换号登录账号 B (gen=2)
        assertTrue(engine.writeSync("rt_A", "wa", 1).ok);
        assertTrue(engine.beginRefreshSync("round-A", "ba", 1).ok);
        assertTrue(engine.writeSync("rt_B", "wb", 2).ok);

        // 账号 A 的迟到 abortRefresh(resultUnknown=true, gen=1) 必须被代次隔离，绝不能误删账号 B 的凭据
        AuthStorageEngine.StorageResult staleAbort = engine.abortRefresh("round-A", true, "aa", 1, null).get(3, TimeUnit.SECONDS);
        assertEquals("stale", staleAbort.phase);
        assertFalse(staleAbort.ok);

        AuthStorageEngine.StorageResult readB = engine.readSync("rb", 2);
        assertTrue(readB.ok);
        assertEquals("rt_B", readB.value);
        engine.shutdown();
    }

    @Test
    public void pendingLogoutPreservesFlagWhenInflightDeleteFails() throws Exception {
        InMemoryFaultyBackend backend = new InMemoryFaultyBackend();
        AuthStorageEngine engine = new AuthStorageEngine(backend);
        assertTrue(engine.writeSync("rt_K1", "w1", 1).ok);
        assertTrue(engine.beginRefreshSync("round-1", "br1", 1).ok);
        assertTrue(engine.beginLogoutSync("l1", 2).ok);

        backend.deleteInflightError = AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED;
        AuthStorageEngine.StorageResult readBlocked = engine.readSync("r1", 2);
        assertFalse(readBlocked.ok);
        assertEquals("unavailable", readBlocked.status);
        assertTrue("删除在途记录失败时必须保留退出标志以免重启误判", backend.pendingLogoutFlag);

        backend.deleteInflightError = null;
        AuthStorageEngine.StorageResult resolved = engine.readSync("r2", 2);
        assertTrue(resolved.ok);
        assertEquals("empty", resolved.status);
        assertTrue(resolved.hadPendingLogout);
        engine.shutdown();
    }

    @Test
    public void unknownAbortWithoutMatchingInflightRecordIsRejectedAsStale() throws Exception {
        InMemoryFaultyBackend backend = new InMemoryFaultyBackend();
        AuthStorageEngine engine = new AuthStorageEngine(backend);
        assertTrue(engine.writeSync("rt_K1", "w1", 1).ok);

        // 同代次下不存在匹配的 inflightRecord（如误调或已提交后迟到）绝不能删除有效密文
        AuthStorageEngine.StorageResult rejected = engine.abortRefresh("missing-round", true, "a1", 1, null).get(3, TimeUnit.SECONDS);
        assertEquals("stale", rejected.phase);
        assertFalse(rejected.ok);

        AuthStorageEngine.StorageResult stillPresent = engine.readSync("r1", 1);
        assertTrue(stillPresent.ok);
        assertEquals("rt_K1", stillPresent.value);
        engine.shutdown();
    }

    @Test
    public void logoutFlagWriteFailureReportsUnconfirmed() throws Exception {
        InMemoryFaultyBackend backend = new InMemoryFaultyBackend();
        AuthStorageEngine engine = new AuthStorageEngine(backend);
        backend.writeLogoutFlagError = AuthStorageBackend.ErrorCode.STORAGE_IO_FAILED;

        AuthStorageEngine.StorageResult res = engine.beginLogoutSync("l1", 1);
        assertFalse(res.ok);
        assertEquals("STORAGE_IO_FAILED", res.errorCode);
        engine.shutdown();
    }
}
