/*
 * Postroom's first screen on Android. It runs before the app opens Postroom:
 *
 * 1. If your server answers straight away (home Wi-Fi, or Tailscale already on), Postroom opens at once.
 * 2. If not, it asks Tailscale to connect, shows what it is doing, and opens Postroom as soon as
 *    your server answers.
 * 3. If your server still doesn't answer, it says why in plain words and offers the next step.
 *
 * build-apk.sh copies this file into the Bubblewrap project and fills in __PACKAGE__ and __ORIGIN__.
 */
package __PACKAGE__;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.app.NotificationManager;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.AlphaAnimation;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URL;

public class ConnectActivity extends Activity {
    private static final String ORIGIN = "__ORIGIN__";
    private static final String TAILSCALE = "com.tailscale.ipn";
    private static final String CONNECT_VPN = "com.tailscale.ipn.CONNECT_VPN";
    /** Tailscale's receiver for CONNECT_VPN. Naming it, and including stopped apps, reaches Tailscale even after it was swiped away. */
    private static final String TAILSCALE_RECEIVER = "com.tailscale.ipn.IPNReceiver";
    /** If Tailscale hasn't come up this long after the first ask, open it once to wake it, then ask again. */
    private static final long WAKE_AFTER_MS = 6_000;
    /** Ask again this often while waiting, because Tailscale sometimes drops the first ask. */
    private static final long ASK_EVERY_MS = 4_000;
    private static final int NOTIFY_REQUEST = 7;
    /** Replaced by build-apk.sh with the app's version code, so the page knows which shell it runs in. */
    private static final String SHELL = "__SHELL__";
    /** How long to wait for your server after asking Tailscale to connect. */
    private static final long CONNECT_WAIT_MS = 25_000;
    /** Show the screen only if the first check takes longer than this, so a fast open never flickers. */
    private static final long SHOW_AFTER_MS = 350;

    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile boolean done = false;
    private volatile int attempt = 0;
    private boolean askedTailscale = false;
    private boolean wokeTailscale = false;
    private boolean shown = false;
    /** True while Android's notification question is on screen; Postroom opens once it is answered. */
    private boolean askingNotify = false;
    private Runnable afterNotify = null;
    private boolean resumed = false;
    /** Opening Postroom while another app is in front can be refused, so it waits here until this screen is back. */
    private Runnable pendingOpen = null;

    private int bg, ink, muted, line, hi, hiInk;
    private LinearLayout root;
    private TextView title, detail;
    private Row homeRow, vpnRow, serverRow;
    private LinearLayout actions;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        pickColors();
        buildScreen();
        askNotifyOnce();
        start();
    }

    @Override
    protected void onPause() {
        resumed = false;
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (pendingOpen != null) {
            Runnable r = pendingOpen;
            pendingOpen = null;
            r.run();
            return;
        }
        // Back from Tailscale's own screen (for example after allowing the VPN): try again at once.
        if (askedTailscale && !done && actions.getVisibility() == View.VISIBLE) start();
    }

    @Override
    protected void onDestroy() {
        done = true;
        main.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    // ---- The flow -------------------------------------------------------------------------------

    private void start() {
        final int my = ++attempt;
        actions.setVisibility(View.GONE);
        title.setText("Opening Postroom");
        detail.setText("Looking for your server");
        homeRow.working("Checking this network");
        vpnRow.waiting("Tailscale");
        serverRow.waiting("Server");
        main.postDelayed(() -> { if (my == attempt && !done) show(); }, SHOW_AFTER_MS);

        new Thread(() -> {
            if (reachable(2500)) { ui(my, () -> openPostroom(tailscaleUp() ? "Connected through Tailscale" : "Connected on this network")); return; }
            final boolean ts = tailscaleUp();
            final boolean otherVpn = !ts && vpnActive();
            ui(my, () -> {
                show();
                homeRow.skipped(ts ? "Not on the home network" : "Your server isn't on this network");
            });
            if (!tailscaleInstalled()) {
                ui(my, () -> fail(
                        "Tailscale isn't on this phone",
                        "Postroom reaches your server through Tailscale when you're away from home. Install it and sign in once.",
                        "Get Tailscale", () -> openStore()));
                return;
            }
            if (!ts) {
                ui(my, () -> {
                    vpnRow.working(otherVpn ? "Another VPN is on, asking Tailscale" : "Turning on Tailscale");
                    detail.setText("Connecting to your tailnet");
                    askTailscale();
                });
            } else {
                ui(my, () -> vpnRow.done("Tailscale is on"));
            }
            ui(my, () -> serverRow.working("Reaching your server"));
            long started = System.currentTimeMillis();
            long until = started + CONNECT_WAIT_MS;
            long nextAsk = started + ASK_EVERY_MS;
            boolean tsSeen = ts;
            while (System.currentTimeMillis() < until && my == attempt && !done) {
                long now = System.currentTimeMillis();
                if (!tsSeen && tailscaleUp()) { tsSeen = true; ui(my, () -> vpnRow.done("Tailscale is on")); }
                if (!tsSeen && !wokeTailscale && now - started >= WAKE_AFTER_MS) {
                    // Tailscale often ignores the ask while its app is asleep. Opening it once wakes it up.
                    ui(my, this::wakeTailscale);
                    until = Math.max(until, now + 15_000);
                    nextAsk = now + 1_500;
                } else if (!tsSeen && now >= nextAsk) {
                    ui(my, this::askTailscale);
                    nextAsk = now + ASK_EVERY_MS;
                }
                if (reachable(3000)) { ui(my, () -> openPostroom("Connected through Tailscale")); return; }
                sleep(1000);
            }
            final boolean tsOn = tailscaleUp();
            final boolean vpnOn = vpnActive();
            ui(my, () -> {
                if (tsOn) {
                    vpnRow.done("Tailscale is on");
                    fail("Your server isn't answering",
                            "Tailscale is connected, but your server didn't reply. It may be off, restarting or offline.",
                            "Try again", this::start);
                } else if (vpnOn) {
                    vpnRow.failed("Another VPN is in the way");
                    fail("Another VPN is on",
                            "Android runs one VPN at a time, and a different one is on. Turn it off or switch to Tailscale, then try again.",
                            "Open Tailscale", this::openTailscale);
                } else {
                    vpnRow.failed("Tailscale didn't connect");
                    fail("Tailscale is off",
                            "Open Tailscale and turn it on, or allow the VPN if Android asks. Postroom opens by itself once it can reach your server.",
                            "Open Tailscale", this::openTailscale);
                }
            });
        }).start();
    }

    private boolean reachable(int timeoutMs) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(ORIGIN + "/api/health").openConnection();
            c.setConnectTimeout(timeoutMs);
            c.setReadTimeout(timeoutMs);
            c.setUseCaches(false);
            c.setInstanceFollowRedirects(false);
            return c.getResponseCode() == 200;
        } catch (Exception e) {
            return false;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private void openPostroom(String how) {
        if (done) return;
        if (askingNotify) { afterNotify = () -> openPostroom(how); return; }
        done = true;
        if (shown) {
            serverRow.done("Server answered");
            detail.setText(how);
        }
        Runnable go = () -> {
            Intent i = new Intent(this, LauncherActivity.class);
            Intent from = getIntent();
            String path = "/?source=twa";
            if (from != null) {
                Uri data = from.getData();
                if (data != null && "postroom".equals(data.getScheme())) {
                    // From the page's Reconnect button: go back to the page it was on.
                    path = safePath(data.getQueryParameter("path"));
                } else if (data != null && data.toString().startsWith(ORIGIN + "/")) {
                    path = data.toString().substring(ORIGIN.length());
                }
                if (from.getExtras() != null) i.putExtras(from.getExtras());
            }
            // Tell the page which shell this is and whether Android lets Postroom show notifications,
            // so its notification switch can say what is really going on.
            i.setData(Uri.parse(ORIGIN + withShellParams(path, notificationsAllowed())));
            startActivity(i);
            overridePendingTransition(0, 0);
            finish();
        };
        if (!resumed) {
            // Tailscale is in front (it was opened to wake it). Come back first, then open Postroom.
            pendingOpen = go;
            comeBack();
            return;
        }
        if (shown) main.postDelayed(go, 450); else go.run();
    }

    /** Only a path inside Postroom, never another site. */
    static String safePath(String path) {
        if (path == null || !path.startsWith("/") || path.startsWith("//") || path.contains("\\") || path.matches(".*\\s.*")) return "/";
        return path;
    }

    /** Adds source, shell and notif to a Postroom path, keeping any query it already has. */
    static String withShellParams(String path, boolean notify) {
        String p = path == null || path.isEmpty() ? "/" : path;
        String hash = "";
        int h = p.indexOf('#');
        if (h >= 0) { hash = p.substring(h); p = p.substring(0, h); }
        // Drop any shell or notif left over from an earlier launch.
        int qi = p.indexOf('?');
        if (qi >= 0) {
            StringBuilder kept = new StringBuilder();
            for (String part : p.substring(qi + 1).split("&")) {
                if (part.isEmpty() || part.startsWith("shell=") || part.startsWith("notif=")) continue;
                if (kept.length() > 0) kept.append('&');
                kept.append(part);
            }
            p = p.substring(0, qi) + (kept.length() > 0 ? "?" + kept : "");
        }
        StringBuilder q = new StringBuilder();
        if (!p.contains("source=")) q.append("source=twa&");
        q.append("shell=").append(SHELL).append("&notif=").append(notify ? "on" : "off");
        return p + (p.contains("?") ? "&" : "?") + q + hash;
    }

    private void fail(String head, String body, String primary, Runnable primaryAction) {
        if (done) return;
        show();
        title.setText(head);
        detail.setText(body);
        if (serverRow.state == Row.WORKING) serverRow.failed("Server didn't answer");
        actions.removeAllViews();
        actions.addView(button(primary, true, primaryAction));
        if (!"Try again".equals(primary)) actions.addView(button("Try again", false, this::start));
        actions.addView(button("Open anyway", false, () -> openPostroom("")));
        actions.setVisibility(View.VISIBLE);
        fadeIn(actions);
    }

    // ---- Tailscale --------------------------------------------------------------------------------

    private boolean tailscaleInstalled() {
        try {
            getPackageManager().getPackageInfo(TAILSCALE, 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    /**
     * Tailscale's own "connect" action: a broadcast to its receiver. Named explicitly and allowed to reach a
     * stopped app, so it still works after Tailscale was swiped away. It opens Tailscale only when it needs a
     * sign-in or the VPN permission.
     */
    private void askTailscale() {
        askedTailscale = true;
        Intent connect = new Intent(CONNECT_VPN)
                .setClassName(TAILSCALE, TAILSCALE_RECEIVER)
                .addFlags(Intent.FLAG_INCLUDE_STOPPED_PACKAGES | Intent.FLAG_RECEIVER_FOREGROUND);
        try {
            sendBroadcast(connect);
        } catch (SecurityException ignored) {
        }
    }

    /** Opens Tailscale once in this task so its app is awake, asks it to connect, and comes back. */
    private void wakeTailscale() {
        if (wokeTailscale || done) return;
        wokeTailscale = true;
        askedTailscale = true;
        vpnRow.working("Waking Tailscale");
        detail.setText("Tailscale opens for a moment. Postroom comes back by itself.");
        Intent i = getPackageManager().getLaunchIntentForPackage(TAILSCALE);
        if (i == null) return;
        // In this task (no NEW_TASK), so Postroom can bring itself back once your server answers.
        i.setFlags(i.getFlags() & ~Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(i);
        } catch (ActivityNotFoundException | SecurityException ignored) {
            return;
        }
        main.postDelayed(this::askTailscale, 1_200);
        main.postDelayed(this::askTailscale, 3_500);
    }

    /** Back to this screen after Tailscale was opened, so Postroom opens in front again. */
    private void comeBack() {
        try {
            Intent back = new Intent(this, ConnectActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            startActivity(back);
        } catch (Exception ignored) {
            // Android may refuse from the background. Coming back by hand runs onResume, which carries on.
        }
    }

    private void openTailscale() {
        askedTailscale = true;
        Intent i = getPackageManager().getLaunchIntentForPackage(TAILSCALE);
        if (i != null) startActivity(i); else openStore();
    }

    private void openStore() {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + TAILSCALE)));
        } catch (ActivityNotFoundException e) {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=" + TAILSCALE)));
        }
    }

    /** A VPN with a Tailscale address (100.64.0.0/10 or fd7a:115c:a1e0::/48) is up. */
    private boolean tailscaleUp() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        if (cm == null) return false;
        try {
            for (Network n : cm.getAllNetworks()) {
                NetworkCapabilities caps = cm.getNetworkCapabilities(n);
                if (caps == null || !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) continue;
                LinkProperties lp = cm.getLinkProperties(n);
                if (lp == null) continue;
                for (LinkAddress la : lp.getLinkAddresses()) if (isTailscaleAddress(la.getAddress())) return true;
            }
        } catch (SecurityException ignored) {
        }
        return false;
    }

    static boolean isTailscaleAddress(InetAddress a) {
        byte[] b = a.getAddress();
        if (a instanceof Inet4Address) return (b[0] & 0xff) == 100 && (b[1] & 0xc0) == 64;
        if (a instanceof Inet6Address) return (b[0] & 0xff) == 0xfd && (b[1] & 0xff) == 0x7a && (b[2] & 0xff) == 0x11
                && (b[3] & 0xff) == 0x5c && (b[4] & 0xff) == 0xa1 && (b[5] & 0xff) == 0xe0;
        return false;
    }

    // ---- Notifications --------------------------------------------------------------------------------

    private boolean notificationsAllowed() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return false;
        if (Build.VERSION.SDK_INT >= 24) return nm.areNotificationsEnabled();
        return true;
    }

    /** Android 13+ asks once for notifications, with its own dialog, the first time Postroom opens. */
    private void askNotifyOnce() {
        if (Build.VERSION.SDK_INT < 33 || notificationsAllowed()) return;
        SharedPreferences prefs = getSharedPreferences("postroom", MODE_PRIVATE);
        if (prefs.getBoolean("askedNotify", false)) return;
        prefs.edit().putBoolean("askedNotify", true).apply();
        askingNotify = true;
        requestPermissions(new String[] {"android.permission.POST_NOTIFICATIONS"}, NOTIFY_REQUEST);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != NOTIFY_REQUEST) return;
        askingNotify = false;
        Runnable r = afterNotify;
        afterNotify = null;
        if (r != null) r.run();
    }

    private boolean vpnActive() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        if (cm == null) return false;
        try {
            for (Network n : cm.getAllNetworks()) {
                NetworkCapabilities caps = cm.getNetworkCapabilities(n);
                if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return true;
            }
        } catch (SecurityException ignored) {
        }
        return false;
    }

    // ---- The screen ---------------------------------------------------------------------------------

    private void pickColors() {
        boolean dark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        bg = Color.parseColor(dark ? "#0C0C11" : "#F2F1EC");
        ink = Color.parseColor(dark ? "#F2F1EC" : "#0D0D12");
        muted = Color.parseColor(dark ? "#8F8D87" : "#6F6D68");
        line = Color.parseColor(dark ? "#24242B" : "#E2E0D8");
        hi = Color.parseColor("#E4FF3B");
        hiInk = Color.parseColor("#0D0D12");
        if (Build.VERSION.SDK_INT >= 21) {
            getWindow().setStatusBarColor(bg);
            getWindow().setNavigationBarColor(bg);
        }
        if (Build.VERSION.SDK_INT >= 23 && !dark) {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        }
    }

    private void buildScreen() {
        FrameLayout frame = new FrameLayout(this);
        frame.setBackgroundColor(bg);

        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setPadding(dp(28), dp(28), dp(28), dp(28));
        root.setVisibility(View.INVISIBLE);
        FrameLayout.LayoutParams rp = new FrameLayout.LayoutParams(Math.min(dp(420), screenWidth()), ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
        frame.addView(root, rp);

        ImageView icon = new ImageView(this);
        icon.setImageResource(getApplicationInfo().icon);
        root.addView(icon, new LinearLayout.LayoutParams(dp(72), dp(72)));

        title = text(24, ink, true);
        title.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams tp = wrap();
        tp.topMargin = dp(20);
        root.addView(title, tp);

        detail = text(15, muted, false);
        detail.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams dpm = wrap();
        dpm.topMargin = dp(6);
        root.addView(detail, dpm);

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(18), dp(10), dp(18), dp(10));
        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setCornerRadius(dp(20));
        cardBg.setStroke(dp(1), line);
        card.setBackground(cardBg);
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cp.topMargin = dp(28);
        root.addView(card, cp);
        homeRow = new Row(card);
        vpnRow = new Row(card);
        serverRow = new Row(card);

        actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.VERTICAL);
        actions.setVisibility(View.GONE);
        LinearLayout.LayoutParams ap = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ap.topMargin = dp(24);
        root.addView(actions, ap);

        setContentView(frame);
    }

    private void show() {
        if (shown || done) return;
        shown = true;
        root.setVisibility(View.VISIBLE);
        fadeIn(root);
    }

    private Button button(String label, boolean primary, Runnable action) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setTextColor(primary ? hiInk : ink);
        GradientDrawable d = new GradientDrawable();
        d.setCornerRadius(dp(999));
        if (primary) d.setColor(hi); else d.setStroke(dp(1), line);
        b.setBackground(d);
        b.setStateListAnimator(null);
        b.setOnClickListener(v -> action.run());
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52));
        lp.topMargin = dp(10);
        b.setLayoutParams(lp);
        return b;
    }

    private TextView text(int sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setLineSpacing(0, 1.15f);
        return t;
    }

    /** One line of the checklist: a status mark and what is happening. */
    private final class Row {
        static final int WAITING = 0, WORKING = 1, DONE = 2, SKIPPED = 3, FAILED = 4;
        int state = WAITING;
        final FrameLayout mark = new FrameLayout(ConnectActivity.this);
        final ProgressBar spinner = new ProgressBar(ConnectActivity.this);
        final TextView glyph = text(15, muted, true);
        final TextView label = text(16, ink, false);

        Row(LinearLayout parent) {
            LinearLayout row = new LinearLayout(ConnectActivity.this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(0, dp(10), 0, dp(10));
            spinner.setIndeterminate(true);
            if (Build.VERSION.SDK_INT >= 21) spinner.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(ink));
            mark.addView(spinner, new FrameLayout.LayoutParams(dp(20), dp(20), Gravity.CENTER));
            glyph.setGravity(Gravity.CENTER);
            mark.addView(glyph, new FrameLayout.LayoutParams(dp(24), dp(24), Gravity.CENTER));
            row.addView(mark, new LinearLayout.LayoutParams(dp(24), dp(24)));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1);
            lp.leftMargin = dp(14);
            row.addView(label, lp);
            parent.addView(row);
            waiting("");
        }

        void waiting(String s) { set(WAITING, "•", muted, s, muted); }
        void working(String s) { set(WORKING, "", ink, s, ink); }
        void done(String s) { set(DONE, "✓", hiInk, s, ink); circle(hi); }
        void skipped(String s) { set(SKIPPED, "–", muted, s, muted); }
        void failed(String s) { set(FAILED, "!", Color.WHITE, s, ink); circle(Color.parseColor("#E5484D")); }

        private void set(int st, String g, int gColor, String s, int lColor) {
            state = st;
            spinner.setVisibility(st == WORKING ? View.VISIBLE : View.GONE);
            glyph.setVisibility(st == WORKING ? View.GONE : View.VISIBLE);
            glyph.setText(g);
            glyph.setTextColor(gColor);
            glyph.setBackground(null);
            label.setText(s);
            label.setTextColor(lColor);
            if (shown) fadeIn(label);
        }

        private void circle(int color) {
            GradientDrawable d = new GradientDrawable();
            d.setShape(GradientDrawable.OVAL);
            d.setColor(color);
            glyph.setBackground(d);
        }
    }

    // ---- Small helpers --------------------------------------------------------------------------------

    private void ui(int my, Runnable r) {
        main.post(() -> { if (my == attempt && !done) r.run(); });
    }

    private static void sleep(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException ignored) { }
    }

    private void fadeIn(View v) {
        AlphaAnimation a = new AlphaAnimation(0f, 1f);
        a.setDuration(220);
        v.startAnimation(a);
    }

    private LinearLayout.LayoutParams wrap() {
        return new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    private int screenWidth() {
        return getResources().getDisplayMetrics().widthPixels;
    }

    private int dp(int v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }
}
