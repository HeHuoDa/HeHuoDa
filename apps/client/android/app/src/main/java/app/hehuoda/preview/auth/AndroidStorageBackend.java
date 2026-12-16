package app.hehuoda.preview.auth;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.core.util.AtomicFile;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.Key;
import java.security.KeyStore;
import java.security.KeyStoreException;
import java.security.ProviderException;
import java.security.UnrecoverableKeyException;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.crypto.BadPaddingException;
import javax.crypto.Cipher;
import javax.crypto.IllegalBlockSizeException;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * 基于 AndroidKeyStore + AES-GCM + noBackupFilesDir AtomicFile 的原生安全存储实现。
 */
public final class AndroidStorageBackend implements AuthStorageBackend {

    public static final String KEY_ALIAS = "hehuoda.preview.auth.refresh.v1";
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int KEY_BITS = 256;
    private static final int GCM_TAG_BITS = 128;
    private static final int GCM_IV_BYTES = 12;
    private static final Pattern ENVELOPE_PATTERN = Pattern.compile("^v1:([A-Za-z0-9+/=]+):([A-Za-z0-9+/=]+)$");

    private final File rootDir;
    private final File cipherFile;
    private final File pendingLogoutFile;
    private final File inflightRefreshFile;
    private final String keyAlias;

    public AndroidStorageBackend(Context context) {
        this(new File(context.getNoBackupFilesDir(), "hehuoda-auth"), KEY_ALIAS);
    }

    public AndroidStorageBackend(File rootDir, String keyAlias) {
        this.rootDir = rootDir;
        this.keyAlias = keyAlias;
        this.cipherFile = new File(rootDir, "refresh.enc");
        this.pendingLogoutFile = new File(rootDir, "pending_logout.flag");
        this.inflightRefreshFile = new File(rootDir, "inflight_refresh.rec");
    }

    private void ensureDir() throws BackendException {
        if (!rootDir.exists() && !rootDir.mkdirs() && !rootDir.isDirectory()) {
            throw new BackendException(ErrorCode.STORAGE_IO_FAILED, "dir-create-failed");
        }
    }

    private String readAtomicText(File file) throws BackendException {
        if (!file.exists()) {
            File backup = new File(file.getParentFile(), file.getName() + ".bak");
            if (!backup.exists()) {
                return null;
            }
        }
        try {
            byte[] bytes = new AtomicFile(file).readFully();
            return new String(bytes, StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new BackendException(ErrorCode.STORAGE_IO_FAILED, "atomic-read-failed", e);
        }
    }

    private void writeAtomicTextAndVerify(File file, String content) throws BackendException {
        ensureDir();
        byte[] expected = content.getBytes(StandardCharsets.UTF_8);
        AtomicFile atomicFile = new AtomicFile(file);
        FileOutputStream fos = null;
        try {
            fos = atomicFile.startWrite();
            fos.write(expected);
            fos.flush();
            fos.getFD().sync();
            atomicFile.finishWrite(fos);
            fos = null;
        } catch (IOException e) {
            if (fos != null) {
                atomicFile.failWrite(fos);
            }
            throw new BackendException(ErrorCode.STORAGE_IO_FAILED, "atomic-write-failed", e);
        }
        String readBack = readAtomicText(file);
        if (!content.equals(readBack)) {
            throw new BackendException(ErrorCode.STORAGE_IO_FAILED, "atomic-write-readback-mismatch");
        }
    }

    private void deleteAtomicAndVerify(File file) throws BackendException {
        if (!file.exists()) {
            File backup = new File(file.getParentFile(), file.getName() + ".bak");
            if (!backup.exists()) {
                return;
            }
        }
        AtomicFile atomicFile = new AtomicFile(file);
        atomicFile.delete();
        File backup = new File(file.getParentFile(), file.getName() + ".bak");
        if (file.exists() && !file.delete()) {
            throw new BackendException(ErrorCode.STORAGE_IO_FAILED, "file-delete-verify-failed");
        }
        if (backup.exists() && !backup.delete()) {
            throw new BackendException(ErrorCode.STORAGE_IO_FAILED, "backup-delete-verify-failed");
        }
        if (file.exists() || backup.exists()) {
            throw new BackendException(ErrorCode.STORAGE_IO_FAILED, "file-still-exists");
        }
    }

    private KeyStore openKeyStore() throws BackendException {
        try {
            KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
            ks.load(null);
            return ks;
        } catch (GeneralSecurityException | IOException | ProviderException e) {
            throw new BackendException(ErrorCode.KEYSTORE_UNAVAILABLE, "keystore-open-failed", e);
        }
    }

    private SecretKey loadOrCreateKey() throws BackendException {
        KeyStore ks = openKeyStore();
        try {
            Key existing = ks.getKey(keyAlias, null);
            if (existing instanceof SecretKey) {
                return (SecretKey) existing;
            }
        } catch (UnrecoverableKeyException e) {
            // 已有密钥失效时删除重建（仅用于写入新凭据）
            try {
                ks.deleteEntry(keyAlias);
            } catch (KeyStoreException ignored) {}
        } catch (GeneralSecurityException | ProviderException e) {
            throw new BackendException(ErrorCode.KEYSTORE_UNAVAILABLE, "keystore-load-key-failed", e);
        }

        try {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
            KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
                keyAlias,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(KEY_BITS)
                .setUserAuthenticationRequired(false)
                .build();
            generator.init(spec);
            SecretKey key = generator.generateKey();
            if (key == null) {
                throw new BackendException(ErrorCode.KEYSTORE_UNAVAILABLE, "keystore-null-key");
            }
            return key;
        } catch (GeneralSecurityException | ProviderException e) {
            throw new BackendException(ErrorCode.KEYSTORE_UNAVAILABLE, "keystore-generate-failed", e);
        }
    }

    @Override
    public boolean hasCipherFile() {
        File backup = new File(cipherFile.getParentFile(), cipherFile.getName() + ".bak");
        return cipherFile.exists() || backup.exists();
    }

    @Override
    public String readCipherFile() throws BackendException {
        return readAtomicText(cipherFile);
    }

    @Override
    public void writeCipherFileAndVerify(String envelope) throws BackendException {
        writeAtomicTextAndVerify(cipherFile, envelope);
    }

    @Override
    public void deleteCipherFileAndVerify() throws BackendException {
        deleteAtomicAndVerify(cipherFile);
    }

    @Override
    public String encrypt(String plainText) throws BackendException {
        SecretKey key = loadOrCreateKey();
        try {
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            if (iv == null || iv.length == 0) {
                throw new BackendException(ErrorCode.KEYSTORE_UNAVAILABLE, "empty-iv");
            }
            byte[] cipherBytes = cipher.doFinal(plainText.getBytes(StandardCharsets.UTF_8));
            return (
                "v1:" +
                Base64.encodeToString(iv, Base64.NO_WRAP) +
                ":" +
                Base64.encodeToString(cipherBytes, Base64.NO_WRAP)
            );
        } catch (GeneralSecurityException | ProviderException e) {
            throw new BackendException(ErrorCode.KEYSTORE_UNAVAILABLE, "cipher-encrypt-failed", e);
        }
    }

    @Override
    public String decrypt(String envelope) throws BackendException {
        if (envelope == null) {
            throw new BackendException(ErrorCode.DECRYPT_FAILED, "null-envelope");
        }
        Matcher matcher = ENVELOPE_PATTERN.matcher(envelope);
        if (!matcher.matches()) {
            throw new BackendException(ErrorCode.DECRYPT_FAILED, "malformed-envelope");
        }
        final byte[] iv;
        final byte[] cipherBytes;
        try {
            iv = Base64.decode(matcher.group(1), Base64.NO_WRAP);
            cipherBytes = Base64.decode(matcher.group(2), Base64.NO_WRAP);
        } catch (IllegalArgumentException e) {
            throw new BackendException(ErrorCode.DECRYPT_FAILED, "invalid-base64", e);
        }
        if (iv.length != GCM_IV_BYTES || cipherBytes.length == 0) {
            throw new BackendException(ErrorCode.DECRYPT_FAILED, "invalid-iv-or-cipher-length");
        }

        KeyStore ks = openKeyStore();
        final Key key;
        try {
            if (!ks.containsAlias(keyAlias)) {
                throw new BackendException(ErrorCode.DECRYPT_FAILED, "key-alias-missing");
            }
            key = ks.getKey(keyAlias, null);
            if (!(key instanceof SecretKey)) {
                throw new BackendException(ErrorCode.DECRYPT_FAILED, "key-missing");
            }
        } catch (UnrecoverableKeyException e) {
            throw new BackendException(ErrorCode.DECRYPT_FAILED, "key-invalidated", e);
        } catch (GeneralSecurityException | ProviderException e) {
            throw new BackendException(ErrorCode.KEYSTORE_UNAVAILABLE, "keystore-get-key-failed", e);
        }

        try {
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
            byte[] plain = cipher.doFinal(cipherBytes);
            return new String(plain, StandardCharsets.UTF_8);
        } catch (KeyPermanentlyInvalidatedException | BadPaddingException | IllegalBlockSizeException e) {
            throw new BackendException(ErrorCode.DECRYPT_FAILED, "cipher-decrypt-invalid", e);
        } catch (GeneralSecurityException | ProviderException e) {
            throw new BackendException(ErrorCode.KEYSTORE_UNAVAILABLE, "cipher-decrypt-unavailable", e);
        }
    }

    @Override
    public void deleteKeyEntryAndVerify() throws BackendException {
        KeyStore ks = openKeyStore();
        try {
            if (ks.containsAlias(keyAlias)) {
                ks.deleteEntry(keyAlias);
            }
            if (ks.containsAlias(keyAlias)) {
                throw new BackendException(ErrorCode.STORAGE_IO_FAILED, "key-delete-verify-failed");
            }
        } catch (KeyStoreException | ProviderException e) {
            throw new BackendException(ErrorCode.STORAGE_IO_FAILED, "key-delete-failed", e);
        }
    }

    @Override
    public boolean hasPendingLogoutFlag() throws BackendException {
        String value = readAtomicText(pendingLogoutFile);
        return "1".equals(value);
    }

    @Override
    public void writePendingLogoutFlagAndVerify() throws BackendException {
        writeAtomicTextAndVerify(pendingLogoutFile, "1");
    }

    @Override
    public void deletePendingLogoutFlagAndVerify() throws BackendException {
        deleteAtomicAndVerify(pendingLogoutFile);
    }

    @Override
    public String readInflightRefreshRecord() throws BackendException {
        return readAtomicText(inflightRefreshFile);
    }

    @Override
    public void writeInflightRefreshRecordAndVerify(String record) throws BackendException {
        writeAtomicTextAndVerify(inflightRefreshFile, record);
    }

    @Override
    public void deleteInflightRefreshRecordAndVerify() throws BackendException {
        deleteAtomicAndVerify(inflightRefreshFile);
    }
}
