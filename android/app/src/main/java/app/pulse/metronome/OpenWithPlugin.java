package app.pulse.metronome;

import android.content.ContentProviderClient;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.ProviderInfo;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.os.RemoteException;
import android.provider.OpenableColumns;
import androidx.core.content.IntentCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * A file that another app opens with Pulse or shares with it (src/platform/open-with.ts). It is
 * copied into Pulse's cache before the page hears of it: the other app may withdraw it at any time
 * or take long to send it, and its address never becomes one of the page's.
 *
 * Any app can send any intent here, whatever the manifest's filters say, so nothing in it is trusted.
 */
@CapacitorPlugin(name = "OpenWith")
public class OpenWithPlugin extends Plugin {

    /** Above any song Pulse takes (15 minutes of 24-bit 96 kHz stereo are 520 MB). */
    private static final long MAX_BYTES = 600_000_000;
    /**
     * How often to see whether anything came. Looks are counted, not time: Android may freeze Pulse
     * in the background for minutes, and the other app has had no chance then.
     */
    private static final long LOOK_MS = 5_000;
    /** 10 minutes: another app may fetch the file from the internet before the first byte. */
    private static final int LOOKS_AT_FIRST = 120;
    /** 30 seconds: one that then sends nothing for this long won't any more. */
    private static final int LOOKS = 6;
    /** The page shortens it further, to what can be shown. */
    private static final int MAX_NAME = 1000;

    /** One file on its way in. Only the latest one counts. */
    private static final class Arrival {

        final File copy;
        volatile String name = "";
        /** As the other app says, or -1. */
        long size = -1;
        /** Looks left before Pulse gives up on it, unless something comes. */
        final AtomicInteger patience = new AtomicInteger(LOOKS_AT_FIRST);
        /** What the other app sends, once it is open. */
        volatile InputStream in;

        Arrival(File copy) {
            this.copy = copy;
        }

        void heard() {
            patience.set(LOOKS);
        }
    }

    /** Not one after the other: an app that never answers would hold up all later files. */
    private final ExecutorService work = Executors.newCachedThreadPool();
    private final ScheduledExecutorService watch = Executors.newSingleThreadScheduledExecutor();
    private Arrival arriving;
    /** What came of the latest one, until the page takes it. */
    private JSObject result;
    /** The copy in `result`, if there is one. */
    private File untaken;

    @Override
    public void load() {
        File[] left = folder().listFiles();
        if (left != null) for (File file : left) file.delete();
    }

    private File folder() {
        return new File(getContext().getCacheDir(), "shared");
    }

    /** Also called with the intent that started the app. */
    @Override
    protected void handleOnNewIntent(Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_VIEW.equals(action) && !Intent.ACTION_SEND.equals(action)) return;
        Uri uri = fileOf(intent);
        Arrival arrival;
        synchronized (this) {
            abandon();
            dropUntaken();
            // Never a name used before: the page may still be reading an earlier copy.
            arrival = arriving = new Arrival(new File(folder(), UUID.randomUUID().toString()));
        }
        changed();
        work.execute(() -> {
            String error = receive(uri, arrival);
            if (!finish(arrival, error)) arrival.copy.delete();
        });
        watchOver(arrival);
    }

    /**
     * { pending: name } while a file is on its way; { file: { name, path, size } } or { error } once,
     * when it is there or can't be had; {} otherwise.
     */
    @PluginMethod
    public synchronized void take(PluginCall call) {
        JSObject answer = new JSObject();
        if (result != null) answer = result;
        else if (arriving != null) answer.put("pending", arriving.name);
        result = null;
        untaken = null;
        call.resolve(answer);
    }

    /** The user doesn't want the file that is on its way, or has just come. */
    @PluginMethod
    public synchronized void decline(PluginCall call) {
        abandon();
        dropUntaken();
        call.resolve();
    }

    /** Nobody waits any more for the file on its way. What has come of it goes now: its app may hang. */
    private void abandon() {
        if (arriving != null) stop(arriving);
        arriving = null;
    }

    private void stop(Arrival arrival) {
        arrival.copy.delete();
        InputStream in = arrival.in;
        if (in == null) return;
        // Ends a read that waits, and so frees the storage. On another thread, as it may wait too.
        work.execute(() -> {
            try {
                in.close();
            } catch (IOException | RuntimeException closed) {
                // Nothing more to do.
            }
        });
    }

    private void dropUntaken() {
        if (untaken != null) untaken.delete();
        untaken = null;
        result = null;
    }

    /** The page has read the copy, or won't. */
    @PluginMethod
    public void discard(PluginCall call) {
        File file = new File(call.getString("path", ""));
        if (folder().equals(file.getParentFile())) file.delete();
        call.resolve();
    }

    private void changed() {
        getBridge().executeOnMainThread(() -> notifyListeners("changed", new JSObject()));
    }

    /** False if nobody waits for it any more, or it is finished already. */
    private boolean finish(Arrival arrival, String error) {
        synchronized (this) {
            if (arriving != arrival) return false;
            arriving = null;
            result = new JSObject();
            if (error != null) {
                arrival.copy.delete();
                result.put("error", error);
            } else {
                JSObject file = new JSObject();
                file.put("name", arrival.name);
                file.put("path", arrival.copy.getPath());
                file.put("size", arrival.copy.length());
                result.put("file", file);
                untaken = arrival.copy;
            }
        }
        changed();
        return true;
    }

    private synchronized boolean wanted(Arrival arrival) {
        return arriving == arrival;
    }

    /** Gives up on an app that has gone silent. */
    private void watchOver(Arrival arrival) {
        Runnable look = () -> {
            if (!wanted(arrival)) return;
            if (arrival.patience.decrementAndGet() > 0) {
                watchOver(arrival);
                return;
            }
            if (finish(arrival, "unreadable")) stop(arrival);
        };
        watch.schedule(look, LOOK_MS, TimeUnit.MILLISECONDS);
    }

    private static Uri fileOf(Intent intent) {
        try {
            if (Intent.ACTION_VIEW.equals(intent.getAction())) return intent.getData();
            Uri uri = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri.class);
            if (uri != null || intent.getClipData() == null || intent.getClipData().getItemCount() == 0) return uri;
            return intent.getClipData().getItemAt(0).getUri();
        } catch (RuntimeException broken) { // extras that can't be unpacked
            return null;
        }
    }

    /** Copies the file; null, or what went wrong. */
    private String receive(Uri uri, Arrival arrival) {
        if (!isContent(uri)) return "unsupported";
        if (isOwn(uri)) return "own";
        // "Unstable": if the other app dies meanwhile, Android doesn't end Pulse with it.
        try (ContentProviderClient other = getContext().getContentResolver().acquireUnstableContentProviderClient(uri)) {
            if (other == null) return "unreadable";
            describe(uri, other, arrival);
            try (AssetFileDescriptor file = other.openAssetFile(uri, "r")) {
                if (file == null) return "unreadable";
                try (InputStream in = file.createInputStream()) {
                    arrival.in = in; // before asking whether it is still wanted
                    String error = wanted(arrival) ? copy(in, arrival) : null;
                    if (error != null || !wanted(arrival)) return error;
                    // The end of the data is also what an app that failed halfway leaves behind.
                    try {
                        file.getParcelFileDescriptor().checkError();
                    } catch (ParcelFileDescriptor.FileDescriptorDetachedException silent) {
                        // The app can't tell; the size may.
                    }
                    long size = Math.max(arrival.size, file.getLength());
                    return arrival.copy.length() < size ? "unreadable" : null;
                }
            }
        } catch (IOException | RemoteException | RuntimeException failed) {
            return "unreadable";
        }
    }

    private String copy(InputStream in, Arrival arrival) throws IOException {
        byte[] buffer = new byte[1 << 20];
        long total = 0;
        folder().mkdirs();
        FileOutputStream out;
        try {
            out = new FileOutputStream(arrival.copy);
        } catch (IOException noPlace) {
            return "full";
        }
        try (out) {
            for (int bytes; (bytes = read(in, buffer)) >= 0; ) {
                arrival.heard();
                if (!wanted(arrival)) return null; // finish() removes the copy
                total += bytes;
                if (total > MAX_BYTES) return "large";
                try {
                    out.write(buffer, 0, bytes);
                } catch (IOException noRoom) {
                    return "full";
                }
            }
        }
        return total == 0 ? "unreadable" : null;
    }

    /** Reads on; at the end, Android also asks an app that can tell whether it failed. */
    private static int read(InputStream in, byte[] buffer) throws IOException {
        try {
            return in.read(buffer);
        } catch (ParcelFileDescriptor.FileDescriptorDetachedException silent) {
            return -1; // all there is, from an app that can't tell: the size may
        }
    }

    /** Its name and size, as far as the other app tells them. */
    private static void describe(Uri uri, ContentProviderClient other, Arrival arrival) throws RemoteException {
        String name = null;
        String[] columns = { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE };
        try (Cursor row = other.query(uri, columns, null, null, null)) {
            if (row != null && row.moveToFirst()) {
                int nameAt = row.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int sizeAt = row.getColumnIndex(OpenableColumns.SIZE);
                if (nameAt >= 0) name = row.getString(nameAt);
                if (sizeAt >= 0 && !row.isNull(sizeAt)) arrival.size = row.getLong(sizeAt);
            }
        } catch (RuntimeException unknown) {
            // Not every app says more than the bytes.
        }
        if (name == null) name = uri.getLastPathSegment();
        if (name == null) name = "";
        arrival.name = name.length() > MAX_NAME ? name.substring(name.length() - MAX_NAME) : name;
    }

    /** Not a path (file:), which may lead to Pulse's private files. */
    private static boolean isContent(Uri uri) {
        return uri != null && ContentResolver.SCHEME_CONTENT.equals(uri.getScheme()) && uri.getAuthority() != null;
    }

    /** From Pulse's own provider: an export, or an attempt to get at private files. */
    private boolean isOwn(Uri uri) {
        String authority = uri.getAuthority();
        // "10@media": the media of another user profile.
        String provider = authority.substring(authority.lastIndexOf('@') + 1);
        ProviderInfo info = getContext().getPackageManager().resolveContentProvider(provider, 0);
        return info != null && getContext().getPackageName().equals(info.packageName);
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (this) {
            abandon();
        }
        work.shutdownNow();
        watch.shutdownNow();
    }
}
