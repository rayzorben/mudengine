package net.rayzorben.mudengine;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;

/**
 * The app: the web client's page, full screen. The phone layout and the
 * on-screen keyboard are the page's own (src/renderer/src/lib/phone.ts);
 * this keeps the screen on while it is in front and sends back through the
 * page's history before leaving.
 */
public final class MainActivity extends Activity {
    private WebView web;
    private FilePicker picker;
    private AlertDialog unreachable;
    /** The page did not load and has not been tried again since. */
    private boolean unloaded;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Uri server = ServerAddress.saved(this);
        if (server == null) {
            startActivity(new Intent(this, ServerActivity.class));
            finish();
            return;
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        Notice notice = (String line) ->
                runOnUiThread(() -> Toast.makeText(this, line, Toast.LENGTH_LONG).show());
        picker = new FilePicker(this);

        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.shell));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        CookieManager.getInstance().setAcceptCookie(true);

        web.setWebViewClient(new ShellClient(
                this, server, new OneFetchLinks(this, notice), notice,
                (String description) -> showUnreachable(server, description)));
        web.setWebChromeClient(picker);
        web.setDownloadListener(new SystemDownloads(this, notice));
        setContentView(web);
        web.loadUrl(server.toString());
    }

    private void showUnreachable(Uri server, String description) {
        unloaded = true;
        if (isFinishing() || (unreachable != null && unreachable.isShowing())) return;
        unreachable = new AlertDialog.Builder(this)
                .setTitle(R.string.unreachable_title)
                .setMessage(getString(R.string.unreachable_body, server.getHost(), description))
                .setPositiveButton(R.string.retry, (dialog, which) -> loadAgain())
                .setNegativeButton(R.string.change_server, (dialog, which) ->
                        startActivity(new Intent(this, ServerActivity.class)))
                // Tapped away, it would leave a blank page with nothing to press.
                .setCancelable(false)
                .show();
    }

    private void loadAgain() {
        unloaded = false;
        web.reload();
    }

    /** Back from another app or from Change server, a page that did not load is tried again. */
    @Override
    protected void onResume() {
        super.onResume();
        if (!unloaded) return;
        if (unreachable != null) unreachable.dismiss();
        loadAgain();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FilePicker.REQUEST && picker != null) picker.picked(resultCode, data);
    }

    /** A cookie set since the last write reaches the disk before the app may be stopped. */
    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onDestroy() {
        if (unreachable != null) unreachable.dismiss();
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
