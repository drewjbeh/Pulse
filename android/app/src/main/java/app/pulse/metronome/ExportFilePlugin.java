package app.pulse.metronome;

import androidx.annotation.NonNull;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Writes an export into the app's cache from binary messages (src/platform/export-file.ts).
 * Capacitor's own bridge takes only strings, and base64 made saving slower than rendering.
 *
 * The page sends "open:" and a path below the cache's exports folder, then the bytes in pieces,
 * then "close". Each message is answered once, with "ok" or the error's text.
 */
@CapacitorPlugin(name = "ExportFile")
public class ExportFilePlugin extends Plugin {

    private final ExecutorService disk = Executors.newSingleThreadExecutor();
    /** Used only on the disk thread. */
    private FileOutputStream out;

    @Override
    public void load() {
        if (
            !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)
        ) return; // the page falls back to Capacitor's Filesystem
        WebViewCompat.addWebMessageListener(
            getBridge().getWebView(),
            "pulseExportFile",
            getBridge().getAllowedOriginRules(),
            (view, message, sourceOrigin, isMainFrame, reply) -> {
                if (isMainFrame) disk.execute(() -> answer(message, reply));
            }
        );
    }

    private void answer(WebMessageCompat message, JavaScriptReplyProxy reply) {
        String result = "ok";
        try {
            handle(message);
        } catch (Exception error) {
            result = error.getMessage() == null ? error.toString() : error.getMessage();
        }
        String text = result;
        getBridge().executeOnMainThread(() -> reply.postMessage(text));
    }

    private void handle(@NonNull WebMessageCompat message) throws IOException {
        if (message.getType() == WebMessageCompat.TYPE_ARRAY_BUFFER) {
            if (out == null) throw new IOException("no export file is open");
            out.write(message.getArrayBuffer());
            return;
        }
        String text = message.getData();
        // Also before "open": a page that was closed while writing left its file open.
        if (out != null) {
            FileOutputStream last = out;
            out = null;
            last.close();
        }
        if (text == null || !text.startsWith("open:")) return;
        File exports = new File(getContext().getCacheDir(), "exports").getCanonicalFile();
        File file = new File(exports, text.substring("open:".length())).getCanonicalFile();
        if (!file.getPath().startsWith(exports.getPath() + File.separator)) throw new IOException("not an export path");
        File folder = file.getParentFile();
        if (folder != null && !folder.isDirectory() && !folder.mkdirs()) throw new IOException("the export folder could not be made");
        out = new FileOutputStream(file);
    }

    @Override
    protected void handleOnDestroy() {
        disk.shutdown();
    }
}
