package net.rayzorben.mudengine;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * The screen that asks for the server address: shown on the first launch,
 * from the launcher icon's "Change server" shortcut, and from the dialog a
 * page that did not load shows. Saving it opens the page afresh.
 */
public final class ServerActivity extends Activity {
    private EditText field;
    private TextView problem;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        int pad = dp(24);

        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER_VERTICAL);
        column.setPadding(pad, pad, pad, pad);
        column.setBackgroundColor(getColor(R.color.shell));

        TextView title = text(R.string.server_title, 22, R.color.shell_text);
        TextView hint = text(R.string.server_hint, 14, R.color.shell_muted);
        hint.setPadding(0, dp(8), 0, dp(16));

        field = new EditText(this);
        field.setSingleLine(true);
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        field.setImeOptions(EditorInfo.IME_ACTION_GO);
        field.setTextColor(getColor(R.color.shell_text));
        Uri saved = ServerAddress.saved(this);
        field.setText(saved != null ? saved.toString() : getString(R.string.default_server));
        field.setSelection(field.getText().length());
        field.setOnEditorActionListener((TextView view, int action, KeyEvent event) -> {
            if (action != EditorInfo.IME_ACTION_GO) return false;
            connect();
            return true;
        });

        problem = text(0, 14, R.color.shell_error);
        problem.setPadding(0, dp(8), 0, dp(8));

        Button connect = new Button(this);
        connect.setText(R.string.server_connect);
        connect.setOnClickListener((View view) -> connect());

        column.addView(title);
        column.addView(hint);
        column.addView(field);
        column.addView(problem);
        column.addView(connect);
        setContentView(column);
    }

    private void connect() {
        ServerAddress.Reading reading = ServerAddress.read(field.getText().toString());
        if (reading.address == null) {
            problem.setText(reading.problem);
            return;
        }
        ServerAddress.save(this, reading.address);
        Intent open = new Intent(this, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
        startActivity(open);
        finish();
    }

    private TextView text(int resource, int sizeSp, int color) {
        TextView view = new TextView(this);
        if (resource != 0) view.setText(resource);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp);
        view.setTextColor(getColor(color));
        return view;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
