package app.streamitnow;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.content.pm.ApplicationInfo;
import android.util.Log;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

import app.streamitnow.engine.Engine;

/**
 * Hosts the app's pages (served by the engine on 127.0.0.1) in a web view. The pages talk to this
 * activity through window.AndroidBridge; the activity answers through window.appEvent().
 */
public class MainActivity extends Activity {
    static final int REQ_PLAYER = 1;
    static final int REQ_FILE = 2;

    private final Handler main = new Handler(Looper.getMainLooper());
    private WebView web;
    private String origin;
    private boolean pageReady;
    private final List<String> pending = new ArrayList<>();
    private ValueCallback<Uri[]> fileCallback;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#0D0E14"));
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0A0B10"));
        root.addView(web);
        setContentView(root);
        // Keep the page clear of the status and navigation bars.
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });

        // Nothing from an earlier run: storage, cookies and cache are cleared before the page loads.
        WebStorage.getInstance().deleteAllData();
        CookieManager.getInstance().removeAllCookies(null);
        web.clearCache(true);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setTextZoom(100);
        web.addJavascriptInterface(new Bridge(), "AndroidBridge");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                return origin == null || !req.getUrl().toString().startsWith(origin + "/");
            }
        });
        // Debug builds: WebView inspection and the sample videos on the home screen.
        final boolean debug = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        if (debug) WebView.setWebContentsDebuggingEnabled(true);
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) Log.w("StreamItNow", m.message() + " (" + m.sourceId() + ":" + m.lineNumber() + ")");
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                try {
                    startActivityForResult(pick, REQ_FILE);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });

        // The engine lives as long as the app's process; EngineService stops it when the app is swiped away.
        startService(new Intent(this, EngineService.class));
        File dir = new File(getFilesDir(), "engine");
        new Thread(() -> {
            try {
                Engine.setTest(debug);
                long port = Engine.start(dir.getAbsolutePath());
                main.post(() -> {
                    origin = "http://127.0.0.1:" + port;
                    web.loadUrl(origin + "/mobile.html");
                });
            } catch (Exception e) {
                main.post(() -> showError(e.getMessage()));
            }
        }).start();

        handleIntent(getIntent());
    }

    private void showError(String message) {
        TextView t = new TextView(this);
        t.setTextColor(Color.WHITE);
        t.setPadding(48, 48, 48, 48);
        t.setText("The engine could not start: " + message);
        setContentView(t);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleIntent(intent);
    }

    /** Magnet links and .torrent files opened from other apps. */
    private void handleIntent(Intent intent) {
        if (intent == null) return;
        try {
            JSONObject msg = new JSONObject();
            if (Intent.ACTION_SEND.equals(intent.getAction())) {
                String text = intent.getStringExtra(Intent.EXTRA_TEXT);
                if (text == null || !text.trim().startsWith("magnet:")) return;
                msg.put("input", text.trim());
            } else if (Intent.ACTION_VIEW.equals(intent.getAction()) && intent.getData() != null) {
                Uri uri = intent.getData();
                if ("magnet".equals(uri.getScheme())) {
                    msg.put("input", uri.toString());
                } else {
                    byte[] bytes = read(uri);
                    if (bytes == null) return;
                    msg.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                }
            } else {
                return;
            }
            send("open", msg);
        } catch (Exception ignored) {
        }
    }

    private byte[] read(Uri uri) {
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            if (in == null) return null;
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                if (out.size() > 20 * 1024 * 1024) return null;
            }
            return out.toByteArray();
        } catch (Exception e) {
            return null;
        }
    }

    /** Call window.appEvent(type, data) in the page, once it's ready. */
    private void send(String type, JSONObject data) {
        String js = "window.appEvent && appEvent(" + JSONObject.quote(type) + "," + data + ")";
        main.post(() -> {
            if (pageReady) web.evaluateJavascript(js, null);
            else pending.add(js);
        });
    }

    private class Bridge {
        @JavascriptInterface
        public void post(String json) {
            try {
                JSONObject msg = new JSONObject(json);
                String type = msg.optString("type");
                if ("ready".equals(type)) {
                    main.post(() -> {
                        pageReady = true;
                        for (String js : pending) web.evaluateJavascript(js, null);
                        pending.clear();
                    });
                } else if ("play".equals(type)) {
                    String url = msg.optString("url");
                    if (origin == null || !url.startsWith(origin + "/stream/")) return;
                    Intent i = new Intent(MainActivity.this, PlayerActivity.class)
                            .putExtra("url", url)
                            .putExtra("title", msg.optString("title"))
                            .putExtra("subtitles", String.valueOf(msg.optJSONArray("subtitles")))
                            .putExtra("start", msg.optDouble("start", 0))
                            .putExtra("key", msg.optString("key"))
                            .putExtra("tab", msg.optString("tab"));
                    main.post(() -> startActivityForResult(i, REQ_PLAYER));
                }
            } catch (Exception ignored) {
            }
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE) {
            if (fileCallback != null) {
                Uri uri = resultCode == RESULT_OK && data != null ? data.getData() : null;
                fileCallback.onReceiveValue(uri != null ? new Uri[]{uri} : null);
                fileCallback = null;
            }
        } else if (requestCode == REQ_PLAYER && data != null) {
            try {
                JSONObject msg = new JSONObject();
                msg.put("key", data.getStringExtra("key"));
                msg.put("tab", data.getStringExtra("tab"));
                msg.put("position", data.getDoubleExtra("position", 0));
                msg.put("duration", data.getDoubleExtra("duration", 0));
                send("playerClosed", msg);
            } catch (Exception ignored) {
            }
        }
    }

    @Override
    public void onBackPressed() {
        if (!pageReady) {
            moveTaskToBack(true);
            return;
        }
        web.evaluateJavascript("window.nativeBack ? nativeBack() : false", handled -> {
            if (!"true".equals(handled)) moveTaskToBack(true);
        });
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }
}
