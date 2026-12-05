package net.rayzorben.mudengine;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

/**
 * The web client's address: read from what was typed, kept in the app's
 * preferences. Only https is taken, so the password and the session cookie
 * never cross the network in the clear.
 */
final class ServerAddress {
    private static final String PREFERENCES = "server";
    private static final String KEY = "address";

    /** What a typed address became: the address, or the string resource saying why not. */
    static final class Reading {
        final Uri address;
        final int problem;

        private Reading(Uri address, int problem) {
            this.address = address;
            this.problem = problem;
        }
    }

    private ServerAddress() {}

    /** A bare host name is read as https; any other scheme is refused. */
    static Reading read(String typed) {
        String text = typed.trim();
        if (text.isEmpty()) return new Reading(null, R.string.server_empty);
        if (!text.contains("://")) text = "https://" + text;
        Uri uri = Uri.parse(text);
        if (!"https".equalsIgnoreCase(uri.getScheme())) {
            return new Reading(null, R.string.server_not_https);
        }
        String host = uri.getHost();
        if (host == null || host.isEmpty()) return new Reading(null, R.string.server_no_host);
        String path = uri.getEncodedPath();
        Uri.Builder clean = uri.buildUpon().scheme("https").fragment(null);
        if (path == null || path.isEmpty()) clean.encodedPath("/");
        return new Reading(clean.build(), 0);
    }

    /** The saved address, or null before one has been saved. */
    static Uri saved(Context context) {
        String stored = preferences(context).getString(KEY, null);
        if (stored == null) return null;
        return read(stored).address;
    }

    static void save(Context context, Uri address) {
        preferences(context).edit().putString(KEY, address.toString()).apply();
    }

    /** Whether a link points at the saved server, which the WebView keeps. */
    static boolean isServer(Uri address, Uri link) {
        return "https".equalsIgnoreCase(link.getScheme())
                && address.getHost() != null
                && address.getHost().equalsIgnoreCase(link.getHost())
                && portOf(address) == portOf(link);
    }

    private static int portOf(Uri uri) {
        return uri.getPort() == -1 ? 443 : uri.getPort();
    }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }
}
