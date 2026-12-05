package net.rayzorben.mudengine;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Collections;

/**
 * The web client's file links, `/download/<token>/<name>`
 * (src/main/host/web/server.ts), answer one GET and then 404. The WebView
 * sends that GET before it hands a download to DownloadManager, which would
 * then fetch a spent link, so the shell fetches these itself on the
 * WebView's network thread and writes the file into Downloads.
 */
final class OneFetchLinks {
    private static final String PREFIX = "/download/";

    private final Context context;
    private final Notice notice;

    OneFetchLinks(Context context, Notice notice) {
        this.context = context;
        this.notice = notice;
    }

    /** The answer the WebView gets for a file link: empty, the file being saved here. Null for any other request. */
    WebResourceResponse take(Uri server, WebResourceRequest request) {
        Uri url = request.getUrl();
        String path = url.getPath();
        if (!"GET".equalsIgnoreCase(request.getMethod())
                || !ServerAddress.isServer(server, url)
                || path == null
                || !path.startsWith(PREFIX)) {
            return null;
        }
        String name = safeName(url.getLastPathSegment());
        // A storage error is a RuntimeException from MediaStore; uncaught on
        // this network thread it would close the app and the session with it.
        try {
            String saved = save(url, request.getRequestHeaders().get("User-Agent"), name);
            notice.say(context.getString(DownloadFolder.savedMessage(), saved));
        } catch (IOException | RuntimeException failure) {
            notice.say(context.getString(
                    R.string.download_failed, name, DownloadFolder.reason(failure)));
        }
        return new WebResourceResponse(
                "text/plain", "utf-8", 204, "No Content",
                Collections.<String, String>emptyMap(),
                new ByteArrayInputStream(new byte[0]));
    }

    /** The name the file was saved under. */
    private String save(Uri url, String userAgent, String name) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(url.toString()).openConnection();
        try {
            String cookie = CookieManager.getInstance().getCookie(url.toString());
            if (cookie != null) connection.setRequestProperty("Cookie", cookie);
            if (userAgent != null) connection.setRequestProperty("User-Agent", userAgent);
            int status = connection.getResponseCode();
            if (status != HttpURLConnection.HTTP_OK) {
                throw new IOException("HTTP " + status);
            }
            try (InputStream in = connection.getInputStream()) {
                return write(in, name);
            }
        } finally {
            connection.disconnect();
        }
    }

    /** Into the folder `DownloadFolder` names; the name it was saved under. */
    private String write(InputStream in, String name) throws IOException {
        if (!DownloadFolder.shared()) {
            File folder = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (folder == null) throw new IOException("no storage");
            File file = unused(folder, name);
            try (OutputStream out = new FileOutputStream(file)) {
                copy(in, out);
            }
            return file.getName();
        }
        ContentResolver resolver = context.getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri item = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (item == null) throw new IOException("Downloads refused the file");
        boolean written = false;
        try (OutputStream out = resolver.openOutputStream(item)) {
            if (out == null) throw new IOException("Downloads refused the file");
            copy(in, out);
            written = true;
        } finally {
            if (written) {
                values.clear();
                values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver.update(item, values, null, null);
            } else {
                resolver.delete(item, null, null);
            }
        }
        return name;
    }

    /** `name`, or `2-name`, `3-name`..., so an earlier file is not written over, as MediaStore does from Android 10. */
    private static File unused(File folder, String name) {
        File file = new File(folder, name);
        for (int n = 2; file.exists(); n++) file = new File(folder, n + "-" + name);
        return file;
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        for (int read = in.read(buffer); read != -1; read = in.read(buffer)) {
            out.write(buffer, 0, read);
        }
    }

    /** The link's last segment as a file name, never a path. */
    private static String safeName(String segment) {
        if (segment == null) return "download";
        String name = segment.replace('/', '_').replace('\\', '_');
        return name.isEmpty() || name.equals(".") || name.equals("..") ? "download" : name;
    }
}
