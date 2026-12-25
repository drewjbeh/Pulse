package app.pulse.metronome;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(DeviceStoragePlugin.class);
        registerPlugin(ExportFilePlugin.class);
        registerPlugin(EdgeTouchPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // Back closes the open song (src/platform/back.ts); with none open it leaves the app, which
        // stays alive in the background.
        if (getBridge() == null) return; // the phone has no WebView: Capacitor's page says so
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                getBridge().getWebView().evaluateJavascript("window.pulseBack ? window.pulseBack() : false", (handled) -> {
                    if (!"true".equals(handled)) moveTaskToBack(true);
                });
            }
        });
    }
}
