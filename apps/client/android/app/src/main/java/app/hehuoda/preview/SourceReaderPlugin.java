package app.hehuoda.preview;

import android.content.Intent;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Capacitor 插件入口：校验来源 URL 后启动隔离的 SourceReaderActivity。 */
@CapacitorPlugin(name = "SourceReader")
public class SourceReaderPlugin extends Plugin {

    @PluginMethod
    public void open(PluginCall call) {
        String rawUrl = call.getString("url");
        String title = call.getString("title", "官方原文");
        SourceUrlPolicy.ValidationResult check = SourceUrlPolicy.resolvePublicUrl(rawUrl);
        if (!check.allowed) {
            call.reject("INVALID_SOURCE_URL");
            return;
        }
        Intent intent = new Intent(getActivity(), SourceReaderActivity.class);
        intent.putExtra(SourceReaderActivity.EXTRA_URL, check.url);
        intent.putExtra(SourceReaderActivity.EXTRA_TITLE, title);
        startActivityForResult(call, intent, "onReaderClosed");
    }

    @ActivityCallback
    private void onReaderClosed(PluginCall call, ActivityResult result) {
        if (call != null) {
            call.resolve();
        }
    }
}
