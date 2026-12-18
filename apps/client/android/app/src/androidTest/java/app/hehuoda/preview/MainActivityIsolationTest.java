package app.hehuoda.preview;

import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.content.Intent;
import android.webkit.WebView;
import androidx.lifecycle.Lifecycle;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import com.getcapacitor.PluginHandle;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * 验证 MainActivity 主 WebView 注册了 SourceReader 插件且不向独立阅读器泄漏业务桥。
 */
@RunWith(AndroidJUnit4.class)
public class MainActivityIsolationTest {

    @Test
    public void registersSourceReaderPluginInMainBridgeAndKeepsReaderExportedFalse()
            throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            scenario.onActivity(activity -> {
                assertNotNull(activity.getBridge());
                PluginHandle handle = activity.getBridge().getPlugin("SourceReader");
                assertNotNull("Expected SourceReader plugin registered in MainActivity", handle);
                PluginHandle authHandle = activity.getBridge().getPlugin("SecureAuthStorage");
                assertNotNull(
                        "Expected SecureAuthStorage plugin registered in MainActivity",
                        authHandle);

                WebView mainWebView = activity.getBridge().getWebView();
                assertNotNull(mainWebView);

                // 确保 SourceReaderActivity 未向外部导出（AndroidManifest android:exported="false"）
                Intent externalProbe = new Intent(activity, SourceReaderActivity.class);
                var resolved = activity.getPackageManager().resolveActivity(externalProbe, 0);
                assertNotNull(resolved);
                assertFalse(resolved.activityInfo.exported);
                assertNull(activity.getIntent().getStringExtra(SourceReaderActivity.EXTRA_URL));
            });
            assertTrue(scenario.getState().isAtLeast(Lifecycle.State.STARTED));
        }
    }
}
