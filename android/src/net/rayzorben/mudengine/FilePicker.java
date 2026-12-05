package net.rayzorben.mudengine;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;

/**
 * A file input on the page (sending a file to the client, src/main/host/web/
 * uploads.ts) opens the system's picker; a WebView does nothing for one
 * unless asked to.
 */
final class FilePicker extends WebChromeClient {
    static final int REQUEST = 1;

    private final Activity activity;
    private ValueCallback<Uri[]> waiting;

    FilePicker(Activity activity) {
        this.activity = activity;
    }

    @Override
    public boolean onShowFileChooser(
            WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
        answer(null);
        waiting = callback;
        try {
            activity.startActivityForResult(params.createIntent(), REQUEST);
        } catch (ActivityNotFoundException missing) {
            answer(null);
        }
        return true;
    }

    /** The picker's result, from the activity's `onActivityResult`. */
    void picked(int resultCode, Intent data) {
        answer(FileChooserParams.parseResult(resultCode, data));
    }

    /** Each callback is answered once; an unanswered one blocks every later pick. */
    private void answer(Uri[] files) {
        if (waiting == null) return;
        waiting.onReceiveValue(files);
        waiting = null;
    }
}
