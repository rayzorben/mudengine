package net.rayzorben.mudengine;

import android.app.DownloadManager;
import android.content.Context;
import android.net.Uri;
import android.os.Environment;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.URLUtil;

/**
 * A download the page starts that the shell did not fetch itself
 * (`OneFetchLinks`), handed to the system's DownloadManager with the page's
 * cookie so a link behind the sign-in still answers.
 */
final class SystemDownloads implements DownloadListener {
    private final Context context;
    private final Notice notice;

    SystemDownloads(Context context, Notice notice) {
        this.context = context;
        this.notice = notice;
    }

    @Override
    public void onDownloadStart(
            String url, String userAgent, String disposition, String mimeType, long length) {
        Uri uri = Uri.parse(url);
        String name = URLUtil.guessFileName(url, disposition, mimeType);
        if (!"https".equalsIgnoreCase(uri.getScheme())) {
            notice.say(context.getString(R.string.download_not_https, name));
            return;
        }
        try {
            enqueue(uri, userAgent, mimeType, name);
            notice.say(context.getString(R.string.download_started, name));
        } catch (RuntimeException failure) {
            notice.say(context.getString(
                    R.string.download_failed, name, DownloadFolder.reason(failure)));
        }
    }

    private void enqueue(Uri uri, String userAgent, String mimeType, String name) {
        String url = uri.toString();
        DownloadManager.Request request = new DownloadManager.Request(uri);
        String cookie = CookieManager.getInstance().getCookie(url);
        if (cookie != null) request.addRequestHeader("Cookie", cookie);
        request.addRequestHeader("User-Agent", userAgent);
        request.setMimeType(mimeType);
        request.setTitle(name);
        request.setNotificationVisibility(
                DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
        if (DownloadFolder.shared()) {
            request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
        } else {
            request.setDestinationInExternalFilesDir(
                    context, Environment.DIRECTORY_DOWNLOADS, name);
        }
        DownloadManager manager = context.getSystemService(DownloadManager.class);
        if (manager == null) throw new IllegalStateException("no DownloadManager on this phone");
        manager.enqueue(request);
    }
}
