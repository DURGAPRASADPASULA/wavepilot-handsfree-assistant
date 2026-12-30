package com.wavepilot.controller;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.res.AssetFileDescriptor;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.media.AudioManager;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Native Android shell for WavePilot Agentic AI Assistant (v2.3.0).
 * Fixes:
 * - Proper system bar & display cutout insets for Android 15 (targetSdk 35)
 * - Fast HEAD / OPTIONS / 404 handling in shouldInterceptRequest (zero DNS hangs)
 * - Non-blocking cached model manifest (openFd) & background installed-apps scan
 * - Resilient SpeechRecognizer with automatic fallback to system voice dialog
 * - Console logging, error recovery, and safe try/catch around all OEM APIs
 */
public class MainActivity extends Activity {

    private static final String TAG = "WavePilot";
    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final String APP_URL = "https://" + APP_HOST + "/index.html";
    private static final int PERMISSION_REQUEST_CODE = 1001;
    private static final int REQUEST_VOICE_DIALOG = 1002;
    private static final int BG_COLOR = Color.parseColor("#0E1012");

    private FrameLayout rootContainer;
    private WebView webView;
    private PermissionRequest pendingPermissionRequest;
    private SpeechRecognizer speechRecognizer;
    private TextToSpeech tts;
    private volatile boolean ttsReady = false;
    private volatile boolean speechActive = false;
    private volatile boolean speechRetriedOnline = false;
    private volatile String cachedModelManifestJson = null;
    private volatile String cachedAppsJson = "[]";

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        try {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            window.setStatusBarColor(BG_COLOR);
            window.setNavigationBarColor(BG_COLOR);
        } catch (Throwable ignored) {
        }

        // Wrap WebView inside a FrameLayout so Android 15 edge-to-edge bars never overlap buttons
        rootContainer = new FrameLayout(this);
        rootContainer.setBackgroundColor(BG_COLOR);
        rootContainer.setFitsSystemWindows(false);
        rootContainer.setOnApplyWindowInsetsListener((view, windowInsets) -> {
            int left = 0, top = 0, right = 0, bottom = 0;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Insets bars = windowInsets.getInsets(
                        WindowInsets.Type.systemBars()
                                | WindowInsets.Type.displayCutout()
                                | WindowInsets.Type.ime()
                );
                left = bars.left;
                top = bars.top;
                right = bars.right;
                bottom = bars.bottom;
            } else {
                left = windowInsets.getSystemWindowInsetLeft();
                top = windowInsets.getSystemWindowInsetTop();
                right = windowInsets.getSystemWindowInsetRight();
                bottom = windowInsets.getSystemWindowInsetBottom();
            }
            view.setPadding(left, top, right, bottom);
            return windowInsets;
        });

        webView = new WebView(this);
        webView.setBackgroundColor(BG_COLOR);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
                Gravity.CENTER
        );
        rootContainer.addView(webView, lp);
        setContentView(rootContainer);
        rootContainer.requestApplyInsets();

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setTextZoom(100);

        webView.addJavascriptInterface(new WavePilotNativeBridge(this), "WavePilotNative");
        webView.setWebViewClient(new LocalAssetWebViewClient(getAssets()));
        webView.setWebChromeClient(new SensorWebChromeClient());

        initTts();
        preloadCachesInBackground();
        webView.loadUrl(APP_URL);
        requestSensorPermissionsIfNeeded();
    }

    private void preloadCachesInBackground() {
        new Thread(() -> {
            try {
                cachedModelManifestJson = buildModelManifestJson(getAssets());
            } catch (Throwable ignored) {
            }
            try {
                cachedAppsJson = scanInstalledAppsJson(MainActivity.this);
            } catch (Throwable ignored) {
            }
        }, "wp-preload").start();
    }

    private void initTts() {
        try {
            tts = new TextToSpeech(getApplicationContext(), status -> {
                if (status == TextToSpeech.SUCCESS && tts != null) {
                    try {
                        int res = tts.setLanguage(Locale.getDefault());
                        if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                            res = tts.setLanguage(Locale.US);
                        }
                        ttsReady = (res != TextToSpeech.LANG_MISSING_DATA && res != TextToSpeech.LANG_NOT_SUPPORTED);
                    } catch (Throwable ignored) {
                        ttsReady = false;
                    }
                }
            });
        } catch (Throwable ignored) {
            ttsReady = false;
        }
    }

    private boolean isNetworkAvailable() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            NetworkInfo active = cm.getActiveNetworkInfo();
            return active != null && active.isConnected();
        } catch (Throwable ignored) {
            return false;
        }
    }

    private void emitSpeechEvent(String text, boolean isFinal, String error, boolean listening) {
        if (webView == null) return;
        try {
            JSONObject obj = new JSONObject();
            obj.put("text", text != null ? text : "");
            obj.put("isFinal", isFinal);
            obj.put("error", error != null ? error : "");
            obj.put("listening", listening);
            final String js = "window.__wavepilotNativeSpeech && window.__wavepilotNativeSpeech(" + obj.toString() + ");";
            runOnUiThread(() -> {
                if (webView != null) {
                    webView.evaluateJavascript(js, null);
                }
            });
        } catch (Throwable ignored) {
        }
    }

    private void launchVoiceDialogFallback() {
        try {
            Intent dialogIntent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            dialogIntent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            dialogIntent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag());
            dialogIntent.putExtra(RecognizerIntent.EXTRA_PROMPT, "Speak a command for WavePilot");
            startActivityForResult(dialogIntent, REQUEST_VOICE_DIALOG);
        } catch (Throwable e) {
            emitSpeechEvent("", false, "unavailable", false);
        }
    }

    private void startAndroidSpeech(boolean preferOffline) {
        runOnUiThread(() -> {
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, PERMISSION_REQUEST_CODE);
                emitSpeechEvent("", false, "mic-permission", false);
                return;
            }
            if (!SpeechRecognizer.isRecognitionAvailable(this)) {
                launchVoiceDialogFallback();
                return;
            }
            speechRetriedOnline = false;
            startInlineRecognizer(preferOffline);
        });
    }

    private void startInlineRecognizer(boolean preferOffline) {
        stopAndroidSpeechInternal();
        try {
            speechRecognizer = SpeechRecognizer.createSpeechRecognizer(this);
            speechRecognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle params) { emitSpeechEvent("", false, "", true); }
                @Override public void onBeginningOfSpeech() {}
                @Override public void onRmsChanged(float rmsdB) {}
                @Override public void onBufferReceived(byte[] buffer) {}
                @Override public void onEndOfSpeech() {}
                @Override public void onEvent(int eventType, Bundle params) {}

                @Override
                public void onError(int error) {
                    speechActive = false;
                    Log.w(TAG, "SpeechRecognizer error: " + error);
                    // Retry once without EXTRA_PREFER_OFFLINE if offline language pack is absent and online
                    if (preferOffline && !speechRetriedOnline && isNetworkAvailable()
                            && (error == SpeechRecognizer.ERROR_NO_MATCH
                            || error == SpeechRecognizer.ERROR_SERVER
                            || error == SpeechRecognizer.ERROR_NETWORK
                            || error == 12 /* ERROR_LANGUAGE_NOT_SUPPORTED */
                            || error == 13 /* ERROR_LANGUAGE_UNAVAILABLE */)) {
                        speechRetriedOnline = true;
                        startInlineRecognizer(false);
                        return;
                    }
                    // If inline recognizer service fails to bind on OEM devices, open system voice prompt
                    if (error == SpeechRecognizer.ERROR_CLIENT
                            || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY
                            || error == 10 /* ERROR_TOO_MANY_REQUESTS */) {
                        launchVoiceDialogFallback();
                        return;
                    }
                    String msg = error == SpeechRecognizer.ERROR_NO_MATCH ? "no-match"
                            : error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT ? "timeout"
                            : error == SpeechRecognizer.ERROR_NETWORK ? "network"
                            : error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ? "mic-permission"
                            : "error-" + error;
                    emitSpeechEvent("", false, msg, false);
                }

                @Override
                public void onResults(Bundle results) {
                    speechActive = false;
                    ArrayList<String> list = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    String text = (list != null && !list.isEmpty()) ? list.get(0) : "";
                    emitSpeechEvent(text, true, "", false);
                }

                @Override
                public void onPartialResults(Bundle partialResults) {
                    ArrayList<String> list = partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    String text = (list != null && !list.isEmpty()) ? list.get(0) : "";
                    if (!text.isEmpty()) {
                        emitSpeechEvent(text, false, "", true);
                    }
                }
            });

            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag());
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            if (preferOffline && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
            }
            speechActive = true;
            speechRecognizer.startListening(intent);
        } catch (Throwable e) {
            speechActive = false;
            Log.e(TAG, "Inline speech failed, trying dialog", e);
            launchVoiceDialogFallback();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_VOICE_DIALOG) {
            if (resultCode == RESULT_OK && data != null) {
                ArrayList<String> matches = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
                String text = (matches != null && !matches.isEmpty()) ? matches.get(0) : "";
                if (!text.isEmpty()) {
                    emitSpeechEvent(text, true, "", false);
                    return;
                }
            }
            emitSpeechEvent("", false, "no-match", false);
        }
    }

    private void stopAndroidSpeechInternal() {
        speechActive = false;
        if (speechRecognizer != null) {
            try {
                speechRecognizer.cancel();
                speechRecognizer.destroy();
            } catch (Throwable ignored) {
            }
            speechRecognizer = null;
        }
    }

    private void requestSensorPermissionsIfNeeded() {
        try {
            List<String> needed = new ArrayList<>();
            if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                needed.add(Manifest.permission.CAMERA);
            }
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                needed.add(Manifest.permission.RECORD_AUDIO);
            }
            if (!needed.isEmpty()) {
                requestPermissions(needed.toArray(new String[0]), PERMISSION_REQUEST_CODE);
            }
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == PERMISSION_REQUEST_CODE && pendingPermissionRequest != null) {
            final PermissionRequest req = pendingPermissionRequest;
            pendingPermissionRequest = null;
            runOnUiThread(() -> {
                try {
                    List<String> grant = new ArrayList<>();
                    for (String res : req.getResources()) {
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)
                                && checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                            grant.add(res);
                        } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)
                                && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                            grant.add(res);
                        }
                    }
                    if (!grant.isEmpty()) {
                        req.grant(grant.toArray(new String[0]));
                    } else {
                        req.deny();
                    }
                } catch (Throwable ignored) {
                }
            });
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
    }

    @Override
    protected void onPause() {
        stopAndroidSpeechInternal();
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        stopAndroidSpeechInternal();
        if (tts != null) {
            try {
                tts.stop();
                tts.shutdown();
            } catch (Throwable ignored) {
            }
            tts = null;
        }
        if (webView != null) {
            try {
                rootContainer.removeView(webView);
                webView.destroy();
            } catch (Throwable ignored) {
            }
            webView = null;
        }
        super.onDestroy();
    }

    private class SensorWebChromeClient extends WebChromeClient {
        @Override
        public boolean onConsoleMessage(ConsoleMessage cm) {
            if (cm != null) {
                Log.d(TAG + "Web", cm.messageLevel() + " [" + cm.sourceId() + ":" + cm.lineNumber() + "] " + cm.message());
            }
            return true;
        }

        @Override
        public void onPermissionRequest(final PermissionRequest request) {
            runOnUiThread(() -> {
                try {
                    List<String> neededOs = new ArrayList<>();
                    List<String> grantNow = new ArrayList<>();
                    for (String res : request.getResources()) {
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                            if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                                grantNow.add(res);
                            } else {
                                neededOs.add(Manifest.permission.CAMERA);
                            }
                        } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                                grantNow.add(res);
                            } else {
                                neededOs.add(Manifest.permission.RECORD_AUDIO);
                            }
                        }
                    }
                    if (neededOs.isEmpty()) {
                        if (!grantNow.isEmpty()) {
                            request.grant(grantNow.toArray(new String[0]));
                        } else {
                            request.deny();
                        }
                    } else {
                        pendingPermissionRequest = request;
                        requestPermissions(neededOs.toArray(new String[0]), PERMISSION_REQUEST_CODE);
                    }
                } catch (Throwable ignored) {
                }
            });
        }
    }

    private class LocalAssetWebViewClient extends WebViewClient {
        private final AssetManager assets;

        LocalAssetWebViewClient(AssetManager assets) {
            this.assets = assets;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request != null && request.isForMainFrame()) {
                Log.e(TAG, "Main frame load error: " + (error != null ? error.getDescription() : "unknown"));
                String fallback = "<html><body style='background:#0E1012;color:#F4F6F8;font-family:sans-serif;padding:32px;text-align:center;'>"
                        + "<h2>WavePilot</h2><p style='color:#9AA3AE'>Unable to load app screen. Tap below to reload.</p>"
                        + "<button onclick='location.href=\"" + APP_URL + "\"' style='padding:12px 24px;border-radius:10px;border:none;background:#14B8A6;color:#042F2C;font-weight:700;font-size:16px;'>Reload</button>"
                        + "</body></html>";
                view.loadDataWithBaseURL(APP_URL, fallback, "text/html", "utf-8", null);
            }
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            Log.e(TAG, "WebView render process gone — reloading");
            recreate();
            return true;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.ROOT) : "";
            if ("tel".equals(scheme) || "sms".equals(scheme) || "mailto".equals(scheme)) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Throwable e) {
                    Toast.makeText(MainActivity.this, "No app available for that action.", Toast.LENGTH_SHORT).show();
                }
                return true;
            }
            if (APP_HOST.equals(uri.getHost())) {
                return false;
            }
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (Throwable ignored) {
            }
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null || !APP_HOST.equals(uri.getHost())) {
                return super.shouldInterceptRequest(view, request);
            }

            String method = request.getMethod() != null ? request.getMethod().toUpperCase(Locale.ROOT) : "GET";
            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "https://" + APP_HOST);
            headers.put("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
            headers.put("Cache-Control", "no-cache");

            if ("OPTIONS".equals(method)) {
                return new WebResourceResponse("text/plain", "utf-8", 204, "No Content", headers, new ByteArrayInputStream(new byte[0]));
            }

            String path = uri.getPath();
            if (path == null || path.isEmpty() || "/".equals(path)) {
                path = "/index.html";
            }
            while (path.startsWith("//")) {
                path = path.substring(1);
            }

            if ("/api/model-manifest".equals(path)) {
                String json = cachedModelManifestJson != null ? cachedModelManifestJson : buildModelManifestJson(assets);
                byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
                headers.put("Cache-Control", "no-store");
                headers.put("Content-Length", String.valueOf(bytes.length));
                InputStream body = "HEAD".equals(method) ? new ByteArrayInputStream(new byte[0]) : new ByteArrayInputStream(bytes);
                return new WebResourceResponse("application/json", "utf-8", 200, "OK", headers, body);
            }

            if (path.contains("..")) {
                return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", headers, new ByteArrayInputStream(new byte[0]));
            }

            String assetPath = "www" + path;
            String mime = guessMimeType(path);

            if ("HEAD".equals(method)) {
                long len = getAssetLengthFast(assets, assetPath);
                if (len < 0) {
                    return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
                }
                headers.put("Content-Length", String.valueOf(len));
                return new WebResourceResponse(mime, isTextMime(mime) ? "utf-8" : null, 200, "OK", headers, new ByteArrayInputStream(new byte[0]));
            }

            try {
                InputStream stream = assets.open(assetPath);
                long len = getAssetLengthFast(assets, assetPath);
                if (len >= 0) {
                    headers.put("Content-Length", String.valueOf(len));
                }
                return new WebResourceResponse(mime, isTextMime(mime) ? "utf-8" : null, 200, "OK", headers, stream);
            } catch (IOException e) {
                Log.w(TAG, "Missing bundled asset: " + assetPath);
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
            }
        }
    }

    private static long getAssetLengthFast(AssetManager assets, String assetPath) {
        try (AssetFileDescriptor afd = assets.openFd(assetPath)) {
            return afd.getLength();
        } catch (IOException ignored) {
            // Compressed assets cannot be opened via openFd; verify existence cleanly
            try (InputStream is = assets.open(assetPath)) {
                return Math.max(0, is.available());
            } catch (IOException e) {
                return -1;
            }
        }
    }

    private static String guessMimeType(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".webmanifest")) return "application/manifest+json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".wasm")) return "application/wasm";
        if (lower.endsWith(".task") || lower.endsWith(".tflite") || lower.endsWith(".bin")) return "application/octet-stream";
        if (lower.endsWith(".md")) return "text/markdown";
        return "application/octet-stream";
    }

    private static boolean isTextMime(String mime) {
        return mime.startsWith("text/")
                || "application/javascript".equals(mime)
                || "application/json".equals(mime)
                || "application/manifest+json".equals(mime)
                || "image/svg+xml".equals(mime);
    }

    private static String buildModelManifestJson(AssetManager assets) {
        String[][] entries = {
                {"vision-esm", "/assets/vendor/vision_bundle.mjs", "Core Tracking Engine"},
                {"wasm-js", "/assets/models/wasm/vision_wasm_internal.js", "Performance Support"},
                {"wasm-bin", "/assets/models/wasm/vision_wasm_internal.wasm", "Fast Processing Pack"},
                {"hand-task", "/assets/models/hand_landmarker.task", "Hand Gesture Tracking"},
                {"face-task", "/assets/models/face_landmarker.task", "Head Movement Tracking"},
                {"vosk-model", "/assets/models/voice/vosk-model-small-en-us-0.15.zip", "Enhanced Offline Voice"}
        };
        try {
            JSONArray files = new JSONArray();
            for (String[] entry : entries) {
                JSONObject obj = new JSONObject();
                obj.put("id", entry[0]);
                obj.put("path", entry[1]);
                obj.put("label", entry[2]);
                long size = getAssetLengthFast(assets, "www" + entry[1]);
                obj.put("present", size > 0);
                obj.put("sizeBytes", Math.max(0, size));
                files.put(obj);
            }
            JSONObject root = new JSONObject();
            root.put("source", "android-assets");
            root.put("files", files);
            return root.toString();
        } catch (Throwable e) {
            return "{\"files\":[]}";
        }
    }

    private static String scanInstalledAppsJson(Context context) {
        try {
            PackageManager pm = context.getPackageManager();
            Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
            mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);
            List<ResolveInfo> apps = pm.queryIntentActivities(mainIntent, 0);
            JSONArray arr = new JSONArray();
            for (ResolveInfo ri : apps) {
                JSONObject obj = new JSONObject();
                obj.put("packageName", ri.activityInfo.packageName);
                obj.put("label", String.valueOf(ri.loadLabel(pm)));
                arr.put(obj);
            }
            return arr.toString();
        } catch (Throwable e) {
            return "[]";
        }
    }

    private class WavePilotNativeBridge {
        private final Context context;

        WavePilotNativeBridge(Context context) {
            this.context = context;
        }

        @JavascriptInterface public boolean isNativeAndroid() { return true; }
        @JavascriptInterface public String getVersion() { return "2.3.0"; }
        @JavascriptInterface public boolean isAccessibilityEnabled() { return false; }

        @JavascriptInterface
        public boolean hasNativeSpeech() {
            return true;
        }

        @JavascriptInterface
        public void startNativeSpeech(boolean preferOffline) {
            startAndroidSpeech(preferOffline);
        }

        @JavascriptInterface
        public void stopNativeSpeech() {
            runOnUiThread(MainActivity.this::stopAndroidSpeechInternal);
        }

        @JavascriptInterface
        public boolean speak(String text) {
            if (tts == null || !ttsReady || text == null || text.trim().isEmpty()) return false;
            try {
                tts.speak(text.trim(), TextToSpeech.QUEUE_FLUSH, null, "wp-" + System.currentTimeMillis());
                return true;
            } catch (Throwable e) {
                return false;
            }
        }

        @JavascriptInterface
        public void stopSpeaking() {
            if (tts != null) {
                try { tts.stop(); } catch (Throwable ignored) {}
            }
        }

        @JavascriptInterface
        public int getBatteryPercent() {
            try {
                BatteryManager bm = (BatteryManager) context.getSystemService(Context.BATTERY_SERVICE);
                return bm != null ? bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) : -1;
            } catch (Throwable e) {
                return -1;
            }
        }

        @JavascriptInterface
        public void vibrate(long durationMs) {
            try {
                long ms = Math.max(10, Math.min(durationMs, 400));
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    VibratorManager vm = (VibratorManager) context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                    if (vm != null) {
                        vm.getDefaultVibrator().vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
                    }
                } else {
                    Vibrator v = (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
                    if (v != null) v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
                }
            } catch (Throwable ignored) {}
        }

        @JavascriptInterface
        public void share(String title, String text) {
            runOnUiThread(() -> {
                try {
                    Intent send = new Intent(Intent.ACTION_SEND);
                    send.setType("text/plain");
                    send.putExtra(Intent.EXTRA_SUBJECT, title != null ? title : "WavePilot");
                    send.putExtra(Intent.EXTRA_TEXT, text != null ? text : "");
                    startActivity(Intent.createChooser(send, "Share via"));
                } catch (Throwable ignored) {}
            });
        }

        @JavascriptInterface
        public void dialPhone(String numberOrName) {
            runOnUiThread(() -> {
                try {
                    String digits = numberOrName != null ? numberOrName.replaceAll("[^0-9+*#]", "") : "";
                    Intent intent = new Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + digits));
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(intent);
                } catch (Throwable ignored) {}
            });
        }

        @JavascriptInterface
        public void setKeepScreenOn(boolean enabled) {
            runOnUiThread(() -> {
                if (enabled) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface public void openAccessibilitySettings() {}
        @JavascriptInterface public boolean zoomIn() { return false; }
        @JavascriptInterface public boolean zoomOut() { return false; }
        @JavascriptInterface public boolean globalScroll(boolean down) { return false; }
        @JavascriptInterface public boolean globalSwipe(boolean right) { return false; }

        @JavascriptInterface
        public boolean globalBack() {
            runOnUiThread(() -> {
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                }
            });
            return true;
        }

        @JavascriptInterface
        public boolean globalHome() {
            runOnUiThread(() -> {
                try {
                    Intent home = new Intent(Intent.ACTION_MAIN);
                    home.addCategory(Intent.CATEGORY_HOME);
                    home.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(home);
                } catch (Throwable ignored) {}
            });
            return true;
        }

        @JavascriptInterface public boolean takeScreenshot() { return false; }

        @JavascriptInterface
        public boolean openCameraForShot() {
            try {
                Intent camIntent = new Intent(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA);
                camIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(camIntent);
                return true;
            } catch (Throwable e) {
                try {
                    Intent fallback = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(fallback);
                    return true;
                } catch (Throwable ignored) {
                    return false;
                }
            }
        }

        @JavascriptInterface
        public int volumeOn() {
            try {
                AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
                if (am == null) return -1;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_UNMUTE, AudioManager.FLAG_SHOW_UI);
                }
                int current = am.getStreamVolume(AudioManager.STREAM_MUSIC);
                int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                if (current == 0 && max > 0) {
                    int target = Math.max(1, (int) Math.round(max * 0.6));
                    am.setStreamVolume(AudioManager.STREAM_MUSIC, target, AudioManager.FLAG_SHOW_UI);
                    current = target;
                }
                return max > 0 ? Math.round((current * 100f) / max) : 0;
            } catch (Throwable e) {
                return -1;
            }
        }

        @JavascriptInterface
        public int volumeUp() {
            try {
                AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
                if (am == null) return -1;
                am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_RAISE, AudioManager.FLAG_SHOW_UI);
                int current = am.getStreamVolume(AudioManager.STREAM_MUSIC);
                int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                return max > 0 ? Math.round((current * 100f) / max) : 0;
            } catch (Throwable e) {
                return -1;
            }
        }

        @JavascriptInterface
        public int volumeDown() {
            try {
                AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
                if (am == null) return -1;
                am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_LOWER, AudioManager.FLAG_SHOW_UI);
                int current = am.getStreamVolume(AudioManager.STREAM_MUSIC);
                int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                return max > 0 ? Math.round((current * 100f) / max) : 0;
            } catch (Throwable e) {
                return -1;
            }
        }

        @JavascriptInterface
        public int volumeMuteToggle() {
            try {
                AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
                if (am == null) return -1;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_TOGGLE_MUTE, AudioManager.FLAG_SHOW_UI);
                } else {
                    am.setStreamVolume(AudioManager.STREAM_MUSIC, 0, AudioManager.FLAG_SHOW_UI);
                }
                int current = am.getStreamVolume(AudioManager.STREAM_MUSIC);
                int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                return max > 0 ? Math.round((current * 100f) / max) : 0;
            } catch (Throwable e) {
                return -1;
            }
        }

        @JavascriptInterface
        public int getVolumePercent() {
            try {
                AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
                if (am == null) return -1;
                int current = am.getStreamVolume(AudioManager.STREAM_MUSIC);
                int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                return max > 0 ? Math.round((current * 100f) / max) : 0;
            } catch (Throwable e) {
                return -1;
            }
        }

        @JavascriptInterface
        public String getInstalledAppsJson() {
            return cachedAppsJson != null ? cachedAppsJson : "[]";
        }

        @JavascriptInterface
        public String openApp(String query) {
            if (query == null || query.trim().isEmpty()) return "";
            String q = query.trim().toLowerCase(Locale.ROOT);

            if (q.equals("camera") || q.contains("photo")) {
                return openCameraForShot() ? "Camera" : "";
            }
            if (q.equals("settings")) {
                try {
                    Intent s = new Intent(Settings.ACTION_SETTINGS);
                    s.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(s);
                    return "Settings";
                } catch (Throwable ignored) {}
            }
            if (q.equals("phone") || q.equals("dialer")) {
                try {
                    Intent p = new Intent(Intent.ACTION_DIAL);
                    p.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(p);
                    return "Phone";
                } catch (Throwable ignored) {}
            }

            try {
                PackageManager pm = context.getPackageManager();
                Intent exact = pm.getLaunchIntentForPackage(query.trim());
                if (exact != null) {
                    exact.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(exact);
                    return query.trim();
                }

                Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
                mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);
                List<ResolveInfo> apps = pm.queryIntentActivities(mainIntent, 0);

                ResolveInfo best = null;
                String bestLabel = "";
                for (ResolveInfo ri : apps) {
                    String label = String.valueOf(ri.loadLabel(pm));
                    String lowerLabel = label.toLowerCase(Locale.ROOT);
                    String lowerPkg = ri.activityInfo.packageName.toLowerCase(Locale.ROOT);
                    if (lowerLabel.equals(q) || lowerPkg.equals(q)) {
                        best = ri;
                        bestLabel = label;
                        break;
                    }
                    if (best == null && (lowerLabel.contains(q) || lowerPkg.contains(q))) {
                        best = ri;
                        bestLabel = label;
                    }
                }

                if (best != null) {
                    Intent launch = pm.getLaunchIntentForPackage(best.activityInfo.packageName);
                    if (launch != null) {
                        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(launch);
                        return bestLabel;
                    }
                }
            } catch (Throwable ignored) {}
            return "";
        }

        @JavascriptInterface
        public String getModelStatusJson() {
            if (cachedModelManifestJson == null) {
                cachedModelManifestJson = buildModelManifestJson(context.getAssets());
            }
            return cachedModelManifestJson;
        }
    }
}
