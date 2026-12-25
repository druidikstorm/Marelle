// SPDX-License-Identifier: Apache-2.0
package fr.marelle.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.res.AssetManager;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.ConsoleMessage;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/** Marelle dans un WebView : les pages viennent des assets de l'APK, servies sur une origine https. */
public class MainActivity extends Activity {
    private static final String HOST = "appassets.marelle.invalid";
    private static final String HOME = "https://" + HOST + "/index.html";
    private static final String SUPPORT_URL = "https://ko-fi.com/french_druid";
    private static final int PICK_FILES = 1;
    private static final String TAG = "Marelle";
    private static final int BARS_COLOR = 0xFF121219;
    private static final Map<String, String> TYPES = new HashMap<>();
    private static final Map<String, String> HEADERS = new HashMap<>();

    static {
        HEADERS.put("Cache-Control", "no-store");
        HEADERS.put("X-Content-Type-Options", "nosniff");
        TYPES.put("html", "text/html");
        TYPES.put("js", "text/javascript");
        TYPES.put("mjs", "text/javascript");
        TYPES.put("css", "text/css");
        TYPES.put("svg", "image/svg+xml");
        TYPES.put("json", "application/json");
        TYPES.put("txt", "text/plain");
        TYPES.put("webmanifest", "application/manifest+json");
        TYPES.put("wasm", "application/wasm");
        TYPES.put("onnx", "application/octet-stream");
    }

    private WebView web;
    private PanelEngine engine;
    private boolean rendererGone;
    ValueCallback<Uri[]> pendingFiles;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        web = new WebView(this);
        web.setLayoutParams(new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setGeolocationEnabled(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        engine = new PanelEngine(this, web);
        web.addJavascriptInterface(engine, "MarelleNative");
        web.setWebViewClient(new AssetClient(this));
        web.setWebChromeClient(new Chrome(this));
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(BARS_COLOR);
        root.addView(web);
        setContentView(root);
        // À partir d'Android 15, l'application s'affiche sous les barres système : on s'en écarte.
        if (Build.VERSION.SDK_INT >= 35) root.setOnApplyWindowInsetsListener(new BarsInsets());
        // À partir d'Android 13, le retour passe par ce rappel ; onBackPressed n'est plus appelé.
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, new BackInvoked(this));
        }
        if (state == null || web.restoreState(state) == null) web.loadUrl(HOME);
    }

    /** En arrière-plan, la page se met en pause : plus d'affichage, ni de décompte du temps d'usage. */
    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    /** L'application passe en arrière-plan : le modèle libère sa mémoire, il se recharge au besoin. */
    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (level >= TRIM_MEMORY_UI_HIDDEN) engine.release();
    }

    @Override
    protected void onDestroy() {
        engine.release();
        web.destroy();
        super.onDestroy();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (!rendererGone) web.saveState(out);
    }

    /** Le bouton retour ferme d'abord ce qui est ouvert dans Marelle, puis l'application. */
    @SuppressWarnings("unchecked")
    void goBack() {
        web.evaluateJavascript("window.marelleBack ? window.marelleBack() : false", new BackResult(this));
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        goBack();
    }

    static class BackInvoked implements OnBackInvokedCallback {
        private final MainActivity activity;

        BackInvoked(MainActivity activity) {
            this.activity = activity;
        }

        @Override
        public void onBackInvoked() {
            activity.goBack();
        }
    }

    static class BarsInsets implements View.OnApplyWindowInsetsListener {
        @Override
        public WindowInsets onApplyWindowInsets(View view, WindowInsets insets) {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request != PICK_FILES || pendingFiles == null) {
            super.onActivityResult(request, result, data);
            return;
        }
        Uri[] uris = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                uris = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < uris.length; i++) uris[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) {
                uris = new Uri[] {data.getData()};
            }
        }
        pendingFiles.onReceiveValue(uris);
        pendingFiles = null;
    }

    // Classes statiques, sans méthode pont : le d8 des build-tools 34 plante sur les paramètres
    // cachés et sans nom que les JDK récents y déclarent.
    @SuppressWarnings("rawtypes")
    static class BackResult implements ValueCallback {
        private final Activity activity;

        BackResult(Activity activity) {
            this.activity = activity;
        }

        @Override
        public void onReceiveValue(Object value) {
            if (!"true".equals(value)) activity.finish();
        }
    }

    static class Chrome extends WebChromeClient {
        private final MainActivity activity;

        Chrome(MainActivity activity) {
            this.activity = activity;
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (activity.pendingFiles != null) activity.pendingFiles.onReceiveValue(null);
            activity.pendingFiles = callback;
            // Android ne connaît pas les types CBZ et CBR : tout est proposé, Marelle trie à l'import.
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("*/*");
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            activity.startActivityForResult(intent, PICK_FILES);
            return true;
        }

        @Override
        public boolean onConsoleMessage(ConsoleMessage message) {
            // Les messages peuvent citer des noms de fichiers : rien dans les journaux en version finale.
            if ((activity.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
                Log.i(TAG, message.messageLevel() + " " + message.sourceId() + ":" + message.lineNumber() + " " + message.message());
            }
            return true;
        }
    }

    static class AssetClient extends WebViewClient {
        private final MainActivity activity;

        AssetClient(MainActivity activity) {
            this.activity = activity;
        }

        /** Une page piégée peut faire tomber le moteur de rendu : on repart proprement, sans planter. */
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            activity.rendererGone = true;
            activity.recreate();
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            String scheme = url.getScheme();
            if (!"http".equals(scheme) && !"https".equals(scheme)) return null;
            // Aucune ressource extérieure, jamais.
            if (!HOST.equals(url.getHost())) return notFound();
            String path = url.getPath();
            if (path == null || path.equals("/")) path = "/index.html";
            if (path.contains("..")) return notFound();
            return serve(activity.getAssets(), "www" + path);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (HOST.equals(url.getHost())) return false;
            // Seul le lien de soutien sort de l'application, et il s'ouvre dans le navigateur.
            if (SUPPORT_URL.equals(url.toString())) {
                try {
                    activity.startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (ActivityNotFoundException noBrowser) {
                    Log.w(TAG, "aucun navigateur");
                }
            }
            return true;
        }
    }

    private static WebResourceResponse serve(AssetManager assets, String path) {
        try {
            InputStream stream = assets.open(path);
            String extension = path.substring(path.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
            String type = TYPES.containsKey(extension) ? TYPES.get(extension) : "application/octet-stream";
            return new WebResourceResponse(type, "UTF-8", 200, "OK", HEADERS, stream);
        } catch (IOException missing) {
            return notFound();
        }
    }

    private static WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", HEADERS, null);
    }
}
