package app.pulse.metronome;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** The device's free space: WebView's own storage quota is a fixed number (src/platform/device-storage.ts). */
@CapacitorPlugin(name = "DeviceStorage")
public class DeviceStoragePlugin extends Plugin {

    @PluginMethod
    public void free(PluginCall call) {
        JSObject result = new JSObject();
        result.put("bytes", getContext().getFilesDir().getUsableSpace());
        call.resolve(result);
    }
}
