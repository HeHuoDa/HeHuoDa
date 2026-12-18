package app.hehuoda.preview;

import static org.junit.Assert.*;

import android.content.Context;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import app.hehuoda.preview.auth.AndroidStorageBackend;
import app.hehuoda.preview.auth.AuthStorageEngine;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.KeyStore;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class SecureAuthStorageInstrumentedTest {

    private static final String TEST_KEY_ALIAS = "hehuoda.preview.auth.refresh.instrumented_test";
    private File testRoot;
    private AndroidStorageBackend backend;

    @Before
    public void setUp() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        testRoot = new File(context.getNoBackupFilesDir(), "hehuoda-auth-instrumented-test");
        deleteRecursively(testRoot);
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(TEST_KEY_ALIAS)) {
            ks.deleteEntry(TEST_KEY_ALIAS);
        }
        backend = new AndroidStorageBackend(testRoot, TEST_KEY_ALIAS);
    }

    @After
    public void tearDown() throws Exception {
        deleteRecursively(testRoot);
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(TEST_KEY_ALIAS)) {
            ks.deleteEntry(TEST_KEY_ALIAS);
        }
    }

    private static void deleteRecursively(File file) {
        if (file == null || !file.exists()) return;
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) {
                deleteRecursively(child);
            }
        }
        file.delete();
    }

    @Test
    public void realKeystoreWriteReplaceRestartReadAndDelete() throws Exception {
        AuthStorageEngine first = new AuthStorageEngine(backend);
        assertEquals("empty", first.readSync("r1", 0).status);

        AuthStorageEngine.StorageResult w1 = first.writeSync("rt_real_K1", "w1", 1);
        assertTrue(w1.ok);
        String env1 = backend.readCipherFile();
        assertNotNull(env1);
        assertTrue(env1.startsWith("v1:"));
        assertFalse(env1.contains("rt_real_K1"));

        first.shutdown();

        // 模拟强停后新进程实例读取 K1，再替换为 K2
        AuthStorageEngine second = new AuthStorageEngine(backend);
        AuthStorageEngine.StorageResult r1 = second.readSync("r2", 1);
        assertEquals("available", r1.status);
        assertEquals("rt_real_K1", r1.value);

        assertTrue(second.writeSync("rt_real_K2", "w2", 1).ok);
        String env2 = backend.readCipherFile();
        assertNotEquals(env1, env2);
        second.shutdown();

        AuthStorageEngine third = new AuthStorageEngine(backend);
        AuthStorageEngine.StorageResult r2 = third.readSync("r3", 1);
        assertEquals("available", r2.status);
        assertEquals("rt_real_K2", r2.value);

        assertTrue(third.beginLogoutSync("l1", 2).ok);
        AuthStorageEngine.StorageResult cleared = third.completeLogoutSync("l2", 2);
        assertTrue(cleared.ok);
        assertEquals("cleared", cleared.status);
        assertEquals("empty", third.readSync("r4", 2).status);
        third.shutdown();
    }

    @Test
    public void realKeystoreInvalidationAndCorruptedFileCleanup() throws Exception {
        AuthStorageEngine engine = new AuthStorageEngine(backend);
        assertTrue(engine.writeSync("rt_real_K1", "w1", 1).ok);

        // 删除 Keystore 条目模拟密钥失效
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        ks.deleteEntry(TEST_KEY_ALIAS);

        AuthStorageEngine.StorageResult invalidated = engine.readSync("r1", 1);
        assertFalse(invalidated.ok);
        assertEquals("invalidated", invalidated.status);
        assertEquals("DECRYPT_FAILED", invalidated.errorCode);
        assertFalse("失效后密文应被清理", backend.hasCipherFile());

        // 写入损坏密文文件
        assertTrue(engine.writeSync("rt_real_K2", "w2", 2).ok);
        File cipherFile = new File(testRoot, "refresh.enc");
        Files.write(cipherFile.toPath(), "broken-envelope".getBytes(StandardCharsets.UTF_8));

        AuthStorageEngine.StorageResult corrupted = engine.readSync("r2", 2);
        assertFalse(corrupted.ok);
        assertEquals("invalidated", corrupted.status);
        assertEquals("DECRYPT_FAILED", corrupted.errorCode);
        assertFalse(backend.hasCipherFile());
        engine.shutdown();
    }

    @Test
    public void realInflightRefreshAndPendingLogoutGuardsSurviveRestart() throws Exception {
        AuthStorageEngine first = new AuthStorageEngine(backend);
        assertTrue(first.writeSync("rt_real_K1", "w1", 1).ok);
        assertTrue(first.beginRefreshSync("round-real-1", "br1", 1).ok);
        first.shutdown();

        AuthStorageEngine afterCrash = new AuthStorageEngine(backend);
        AuthStorageEngine.StorageResult interrupted = afterCrash.readSync("r1", 1);
        assertFalse(interrupted.ok);
        assertEquals("invalidated", interrupted.status);
        assertEquals(AuthStorageEngine.ERROR_PENDING_ROTATION_INTERRUPTED, interrupted.errorCode);
        assertFalse(backend.hasCipherFile());

        assertTrue(afterCrash.writeSync("rt_real_K2", "w2", 2).ok);
        assertTrue(afterCrash.beginLogoutSync("bl1", 3).ok);
        afterCrash.shutdown();

        AuthStorageEngine afterLogoutCrash = new AuthStorageEngine(backend);
        AuthStorageEngine.StorageResult cleaned = afterLogoutCrash.readSync("r2", 3);
        assertTrue(cleaned.ok);
        assertEquals("empty", cleaned.status);
        assertTrue(cleaned.hadPendingLogout);
        assertFalse(backend.hasCipherFile());
        afterLogoutCrash.shutdown();
    }
}
