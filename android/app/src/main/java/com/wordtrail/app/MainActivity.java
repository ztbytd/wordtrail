package com.wordtrail.app;

import android.annotation.SuppressLint;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONObject;

public final class MainActivity extends ComponentActivity {
    private FrameLayout root;
    private WebView webView;
    private ProgressBar progress;
    private LinearLayout errorPanel;
    private TextView errorTitle, errorDetail;
    private SpeechBridge speech;
    private boolean navigationFailed;
    private boolean supported;

    @SuppressLint("SetJavaScriptEnabled")
    @Override public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        root = new FrameLayout(this);
        setContentView(root);
        configureInsets();
        updateAppearance((getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES);
        webView = new WebView(this);
        root.addView(webView, new FrameLayout.LayoutParams(-1, -1));
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setGeolocationEnabled(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setSafeBrowsingEnabled(true);
        settings.setUserAgentString(settings.getUserAgentString() + " WordtrailAndroid/" + BuildConfig.VERSION_NAME);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, false);

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setMax(100);
        root.addView(progress, new FrameLayout.LayoutParams(-1, dp(2), Gravity.TOP));
        createErrorPanel();
        webView.setWebChromeClient(new WebChromeClient() {
            @Override public void onProgressChanged(WebView view, int value) {
                progress.setProgress(value);
                progress.setVisibility(value == 100 || navigationFailed ? View.GONE : View.VISIBLE);
            }
            @Override public void onPermissionRequest(PermissionRequest request) { request.deny(); }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (AppUrlPolicy.isAppUrl(url)) return false;
                if (request.isForMainFrame() && AppUrlPolicy.isExternalWebUrl(url)) openExternal(url);
                return true;
            }
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                if (speech != null) speech.cancel();
                navigationFailed = false;
                errorPanel.setVisibility(View.GONE);
            }
            @Override public void onPageFinished(WebView view, String url) {
                progress.setVisibility(View.GONE);
                CookieManager.getInstance().flush();
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showError("暂时无法打开词途", "检查网络连接后重试。已缓存的课程可在联网加载后离线使用。");
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame()) showError("服务暂时不可用", "稍后重试即可。");
            }
            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                showError("无法验证服务器连接", "请检查手机日期和网络，或更新词途后重试。");
            }
        });
        supported = supportsCurrentWebView();
        if (!supported) {
            showError("请更新 Android 系统 WebView", "当前浏览器内核较旧，更新后即可使用词途。");
        } else {
            speech = new SpeechBridge(this);
            WebViewCompat.addWebMessageListener(webView, "WordtrailNative", Collections.singleton(AppUrlPolicy.ORIGIN),
                (view, message, origin, mainFrame, reply) -> {
                    if (!mainFrame || !AppUrlPolicy.ORIGIN.equals(origin.toString()) || !AppUrlPolicy.isAppUrl(view.getUrl())) return;
                    String data = message.getData();
                    if (data == null || data.length() > 12000) return;
                    try {
                        JSONObject value = new JSONObject(data);
                        if ("appearance".equals(value.optString("type"))) {
                            updateAppearance(value.optBoolean("dark"));
                            return;
                        }
                    } catch (Exception ignored) { return; }
                    speech.onMessage(data, reply);
                });
            try {
                String script;
                try (InputStream input = getAssets().open("speech-bridge.js")) {
                    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                    byte[] buffer = new byte[4096];
                    int count;
                    while ((count = input.read(buffer)) != -1) bytes.write(buffer, 0, count);
                    script = new String(bytes.toByteArray(), StandardCharsets.UTF_8);
                }
                WebViewCompat.addDocumentStartJavaScript(webView, script + appearanceScript(), Collections.singleton(AppUrlPolicy.ORIGIN));
                if (savedInstanceState == null || webView.restoreState(savedInstanceState) == null) webView.loadUrl(AppUrlPolicy.START_URL);
            } catch (Exception error) {
                showError("应用资源无法读取", "请重新安装词途。");
            }
        }
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() { navigateBack(); }
        });
    }

    private boolean supportsCurrentWebView() {
        Matcher version = Pattern.compile("(?:Chrome|Chromium)/(\\d+)").matcher(webView.getSettings().getUserAgentString());
        return version.find() && Integer.parseInt(version.group(1)) >= 123
            && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
            && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER);
    }
    private void navigateBack() {
        if (speech != null) speech.cancel();
        if (!supported) { finish(); return; }
        // WebView's native history can omit pushState entries with an unchanged URL.
        webView.evaluateJavascript("(()=>{const s=history.state;if(s&&s.wordtrail&&history.length>1&&(s.popup||(s.view!=='home'&&s.view!=='onboarding'))){history.back();return true;}return false;})()", handled -> {
            if (isFinishing() || isDestroyed() || "true".equals(handled)) return;
            if (webView.canGoBack()) webView.goBack(); else finish();
        });
    }

    private void configureInsets() {
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        else getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                android.graphics.Insets ime = insets.getInsets(WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            } else view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(), insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
    }
    private void updateAppearance(boolean dark) {
        int color = Color.parseColor(dark ? "#181c28" : "#f5f7fb");
        root.setBackgroundColor(color);
        if (webView != null) webView.setBackgroundColor(color);
        if (errorPanel != null) errorPanel.setBackgroundColor(color);
        if (errorTitle != null) errorTitle.setTextColor(dark ? Color.WHITE : Color.parseColor("#202636"));
        if (errorDetail != null) errorDetail.setTextColor(dark ? Color.parseColor("#a4afc3") : Color.parseColor("#697386"));
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) controller.setSystemBarsAppearance(dark ? 0 : WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
                    WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
        } else {
            int flags = getWindow().getDecorView().getSystemUiVisibility();
            int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            getWindow().getDecorView().setSystemUiVisibility(dark ? flags & ~light : flags | light);
        }
    }
    private String appearanceScript() {
        return "\n;(()=>{const send=()=>{const scheme=getComputedStyle(document.documentElement).colorScheme;const dark=scheme==='dark'||(scheme!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches);WordtrailNative.postMessage(JSON.stringify({type:'appearance',dark}));};document.addEventListener('DOMContentLoaded',()=>{new MutationObserver(send).observe(document.documentElement,{attributes:true,attributeFilter:['style','class']});send();});matchMedia('(prefers-color-scheme: dark)').addEventListener('change',send);})();";
    }
    private void createErrorPanel() {
        errorPanel = new LinearLayout(this);
        errorPanel.setOrientation(LinearLayout.VERTICAL);
        errorPanel.setGravity(Gravity.CENTER);
        errorPanel.setPadding(dp(28), dp(28), dp(28), dp(28));
        errorTitle = new TextView(this);
        errorTitle.setTextSize(18); errorTitle.setGravity(Gravity.CENTER);
        errorDetail = new TextView(this);
        errorDetail.setTextSize(14); errorDetail.setGravity(Gravity.CENTER);
        errorDetail.setPadding(0, dp(12), 0, dp(20));
        Button retry = new Button(this); retry.setText("重试"); retry.setTextSize(14);
        retry.setOnClickListener(view -> {
            if (!supported) openExternal("https://play.google.com/store/apps/details?id=com.google.android.webview");
            else webView.reload();
        });
        errorPanel.addView(errorTitle); errorPanel.addView(errorDetail); errorPanel.addView(retry);
        root.addView(errorPanel, new FrameLayout.LayoutParams(-1, -1));
        errorPanel.setVisibility(View.GONE);
        updateAppearance((getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES);
    }
    private void showError(String title, String detail) {
        navigationFailed = true;
        errorTitle.setText(title); errorDetail.setText(detail);
        errorPanel.setVisibility(View.VISIBLE); progress.setVisibility(View.GONE);
    }
    private void openExternal(String url) {
        try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) { }
    }
    private int dp(int value) { return Math.round(getResources().getDisplayMetrics().density * value); }
    public WebView getWebViewForTesting() { return webView; }
    @Override protected void onSaveInstanceState(Bundle state) { webView.saveState(state); super.onSaveInstanceState(state); }
    @Override protected void onPause() {
        if (speech != null) speech.cancel();
        if (webView != null) webView.onPause();
        CookieManager.getInstance().flush();
        super.onPause();
    }
    @Override protected void onResume() { super.onResume(); if (webView != null) webView.onResume(); }
    @Override protected void onDestroy() {
        if (speech != null) speech.shutdown();
        if (webView != null) { root.removeView(webView); webView.destroy(); }
        super.onDestroy();
    }
}
