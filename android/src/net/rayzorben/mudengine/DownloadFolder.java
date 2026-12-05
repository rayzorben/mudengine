package net.rayzorben.mudengine;

import android.os.Build;

/**
 * Where a downloaded file goes. Before Android 10 the shared Downloads folder
 * needs a storage permission the app does not ask for, so there a file stays
 * in the app's own Downloads folder (Android/data/net.rayzorben.mudengine).
 */
final class DownloadFolder {
    private DownloadFolder() {}

    static boolean shared() {
        return Build.VERSION.SDK_INT >= 29;
    }

    /** The string resource that tells the player where a saved file is. */
    static int savedMessage() {
        return shared() ? R.string.download_saved : R.string.download_saved_app;
    }

    /** Why a download failed, never "null". */
    static String reason(Exception failure) {
        String message = failure.getMessage();
        return message != null ? message : failure.getClass().getSimpleName();
    }
}
