package net.rayzorben.mudengine;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * Where the WebView's requests go: the server's pages stay in it, its file
 * links are saved by `OneFetchLinks`, every other link opens in the browser,
 * and a page that did not load is reported to `Unreachable`.
 */
final class ShellClient extends WebViewClient {
    /** The page itself did not load: no network, no answer, a bad certificate. */
    interface Unreachable {
        void failed(String description);
    }

    private final Context context;
    private final Uri server;
    private final OneFetchLinks files;
    private final Notice notice;
    private final Unreachable unreachable;

    ShellClient(Context context, Uri server, OneFetchLinks files, Notice notice, Unreachable unreachable) {
        this.context = context;
        this.server = server;
        this.files = files;
        this.notice = notice;
        this.unreachable = unreachable;
    }

    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        Uri link = request.getUrl();
        if (ServerAddress.isServer(server, link)) return false;
        try {
            context.startActivity(new Intent(Intent.ACTION_VIEW, link));
        } catch (ActivityNotFoundException missing) {
            notice.say(context.getString(R.string.no_browser, link.toString()));
        }
        return true;
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        return files.take(server, request);
    }

    @Override
    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        if (request.isForMainFrame()) unreachable.failed(String.valueOf(error.getDescription()));
    }

    /** The default refuses the page; this also says so instead of leaving it blank. */
    @Override
    public void onReceivedSslError(
            WebView view, android.webkit.SslErrorHandler handler, android.net.http.SslError error) {
        handler.cancel();
        unreachable.failed(context.getString(R.string.certificate_refused, error.getUrl()));
    }
}
