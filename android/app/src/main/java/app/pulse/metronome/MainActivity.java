package app.pulse.metronome;

import android.content.Intent;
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
        registerPlugin(OpenWithPlugin.class);
        // Android gives the intent that once started the app again when it comes back after being
        // closed for its memory, or is opened from the recent apps: that file was opened before.
        boolean again = (getIntent().getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0;
        if (savedInstanceState != null || again) setIntent(new Intent(Intent.ACTION_MAIN));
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
