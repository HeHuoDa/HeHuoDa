package app.hehuoda.preview;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import app.hehuoda.preview.auth.SecureAuthStoragePlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(SecureAuthStoragePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
