package app.pulse.metronome;

import android.graphics.Rect;
import androidx.core.view.ViewCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Collections;
import java.util.List;

/** The part of the page where a touch from the screen's side is no Back gesture (src/platform/edge-touch.ts). */
@CapacitorPlugin(name = "EdgeTouch")
public class EdgeTouchPlugin extends Plugin {

    /** Physical pixels of the page; an empty area ends it. */
    @PluginMethod
    public void keep(PluginCall call) {
        Rect area = new Rect(call.getInt("left", 0), call.getInt("top", 0), call.getInt("right", 0), call.getInt("bottom", 0));
        List<Rect> areas = area.isEmpty() ? Collections.emptyList() : Collections.singletonList(area);
        getBridge().executeOnMainThread(() -> {
            // Does nothing before Android 10.
            ViewCompat.setSystemGestureExclusionRects(getBridge().getWebView(), areas);
            call.resolve();
        });
    }
}
