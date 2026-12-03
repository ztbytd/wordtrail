package com.wordtrail.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.graphics.Bitmap;
import android.os.SystemClock;
import android.util.Log;
import android.webkit.WebView;

import androidx.test.ext.junit.rules.ActivityScenarioRule;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.File;
import java.io.FileOutputStream;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;

/** Online smoke test for an isolated emulator; it never signs in or submits an answer. */
@RunWith(AndroidJUnit4.class)
public final class AppSmokeTest {
    private static final String TAG = "WordtrailSmoke";
    private static final long POLL_TIMEOUT_MS = 60_000;
    private static final String STORAGE_KEY = "wordtrail:android-smoke:storage";
    private static final String BOOTED =
            "!!(window.WTUi && window.WORDTRAIL_CONFIG && "
            + "window.WORDTRAIL_CONFIG.authMode === 'local' && document.body && "
            + "/词途|选择词书|今日计划/.test(document.body.innerText))";

    @Rule
    public final ActivityScenarioRule<MainActivity> activity =
            new ActivityScenarioRule<>(MainActivity.class);

    @Test(timeout = 360_000)
    public void onlinePageKeepsStorageAndOpensTheComponentCalendar() throws Exception {
        String previousStorage = null;
        boolean storageTouched = false;
        try {
            waitFor("online application boot", BOOTED);
            waitFor("document-start native speech shim",
                    "!!(window.speechSynthesis && "
                    + "window.speechSynthesis.__wordtrailNative === true && "
                    + "typeof window.speechSynthesis.speak === 'function' && "
                    + "typeof window.speechSynthesis.getVoices === 'function' && "
                    + "typeof window.SpeechSynthesisUtterance === 'function')");

            // Fresh emulator onboarding writes guest settings only. No account or lesson is created.
            evaluate("var direct = Array.from(document.querySelectorAll('button'))"
                    + ".find(function (button) { return button.innerText.trim() === '直接开始学习'; });"
                    + "if (direct) direct.click(); return true;");
            waitFor("main navigation", "!!document.querySelector('[role=tab]')");

            clickProfile();
            waitFor("exam date setting", "!!Array.from(document.querySelectorAll('button'))"
                    + ".find(function (button) { return (button.getAttribute('aria-label') || '')"
                    + ".indexOf('考试日期，') === 0; })");
            evaluate("var dateButton = Array.from(document.querySelectorAll('button'))"
                    + ".find(function (button) { return (button.getAttribute('aria-label') || '')"
                    + ".indexOf('考试日期，') === 0; });"
                    + "dateButton.click(); return true;");
            waitFor("visible Vant calendar", "(function () {"
                    + "var calendar = document.querySelector('.app-popup .van-calendar');"
                    + "return !!calendar && calendar.getClientRects().length > 0; })()");
            assertEquals("The exam setting must not use the browser's native date input",
                    "0", evaluate("return document.querySelectorAll('input[type=date]').length;"));
            screenshot("wordtrail-calendar.png");

            onWebView(webView -> {
                assertTrue("The calendar must create a history entry", webView.canGoBack());
                webView.goBack();
            });
            waitFor("back closes calendar without leaving the profile",
                    "(function () { var calendar = document.querySelector('.app-popup .van-calendar');"
                    + "return !(calendar && calendar.getClientRects().length > 0) && "
                    + "window.history.state && window.history.state.view === 'profile' && "
                    + "!window.history.state.popup; })()");

            previousStorage = evaluate("return localStorage.getItem(" + quote(STORAGE_KEY) + ");");
            String marker = UUID.randomUUID().toString();
            evaluate("localStorage.setItem(" + quote(STORAGE_KEY) + ", " + quote(marker)
                    + "); return true;");
            storageTouched = true;
            onWebView(WebView::reload);
            waitFor("application boot after reload", BOOTED);
            waitFor("DOM storage after reload", "localStorage.getItem(" + quote(STORAGE_KEY)
                    + ") === " + quote(marker));
            waitFor("native speech shim after reload",
                    "!!(window.speechSynthesis && window.speechSynthesis.__wordtrailNative === true)");
            clickProfile();
            waitFor("profile restored after reload", "window.history.state && "
                    + "window.history.state.view === 'profile'");
            screenshot("wordtrail-settings.png");
        } finally {
            if (storageTouched) {
                try {
                    evaluate("var previous = " + previousStorage + ";"
                            + "if (previous === null) localStorage.removeItem(" + quote(STORAGE_KEY)
                            + "); else localStorage.setItem(" + quote(STORAGE_KEY)
                            + ", previous); return true;");
                } catch (Exception error) {
                    Log.w(TAG, "Could not restore the smoke-test-only storage key", error);
                }
            }
            screenshot("wordtrail-last-state.png");
        }
    }

    private void clickProfile() throws Exception {
        evaluate("var profile = Array.from(document.querySelectorAll('[role=tab]'))"
                + ".find(function (tab) { return tab.innerText.trim() === '我的'; });"
                + "if (!profile) return false; profile.click(); return true;");
    }

    private void waitFor(String label, String expression) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + POLL_TIMEOUT_MS;
        String last = "not evaluated";
        while (SystemClock.elapsedRealtime() < deadline) {
            last = evaluate("return !!(" + expression + ");");
            if ("true".equals(last)) return;
            SystemClock.sleep(250);
        }
        throw new AssertionError(label + " timed out; result=" + last + "; " + diagnostics());
    }

    private String evaluate(String body) throws Exception {
        CountDownLatch completed = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        // Only scheduling is on the UI thread. Waiting here allows JS callbacks to run there.
        onWebView(webView -> webView.evaluateJavascript("(function () {" + body + "})()", value -> {
            result.set(value);
            completed.countDown();
        }));
        assertTrue("WebView JavaScript callback timed out", completed.await(30, TimeUnit.SECONDS));
        return result.get();
    }

    private void onWebView(Consumer<WebView> action) {
        activity.getScenario().onActivity(current -> {
            WebView webView = current.getWebViewForTesting();
            assertTrue("MainActivity must expose its initialized WebView", webView != null);
            action.accept(webView);
        });
    }

    private String diagnostics() {
        try {
            return evaluate("return JSON.stringify({url: location.origin + location.pathname, "
                    + "ready: document.readyState, text: document.body ? "
                    + "document.body.innerText.slice(0, 350) : ''});");
        } catch (Exception error) {
            return "DOM diagnostics unavailable: " + error.getClass().getSimpleName();
        }
    }

    private static String quote(String value) {
        return JSONObject.quote(value);
    }

    private static void screenshot(String name) {
        Bitmap image = null;
        try {
            Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
            File directory = new File(context.getExternalFilesDir(null), "smoke");
            if (!directory.isDirectory() && !directory.mkdirs()) {
                Log.w(TAG, "Screenshot directory unavailable");
                return;
            }
            image = InstrumentationRegistry.getInstrumentation().getUiAutomation().takeScreenshot();
            if (image == null) return;
            try (FileOutputStream output = new FileOutputStream(new File(directory, name))) {
                image.compress(Bitmap.CompressFormat.PNG, 100, output);
            }
            Log.i(TAG, "Screenshot saved: " + name);
        } catch (Exception error) {
            Log.w(TAG, "Screenshot unavailable", error);
        } finally {
            if (image != null) image.recycle();
        }
    }
}
