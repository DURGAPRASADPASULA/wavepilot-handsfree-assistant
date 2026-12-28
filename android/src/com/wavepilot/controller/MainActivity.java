package com.wavepilot.controller;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.media.AudioManager;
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
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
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
 * Native Android shell for WavePilot Agentic AI Assistant.
 * Serves bundled assets over https://appassets.androidplatform.net/ (100% offline-capable)
 * and bridges real Android SpeechRecognizer, TextToSpeech, AudioManager, PackageManager,
 * BatteryManager, Vibrator, Camera, and AccessibilityService gestures.
 */
public class MainActivity extends Activity {

    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final String APP_URL = "https://" + APP_HOST + "/index.html";
    private static final int PERMISSION_REQUEST_CODE = 1001;

    private WebView webView;
    private PermissionRequest pendingPermissionRequest;
    private SpeechRecognizer speechRecognizer;
    private TextToSpeech tts;
    private boolean ttsReady = false;
    private boolean speechActive = false;

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        window.setStatusBarColor(Color.parseColor("#0E1012"));
        window.setNavigationBarColor(Color.parseColor("#0E1012"));

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#0E1012"));
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setTextZoom(100);

        webView.addJavascriptInterface(new WavePilotNativeBridge(this), "WavePilotNative");
        webView.setWebViewClient(new LocalAssetWebViewClient(getAssets()));
        webView.setWebChromeClient(new SensorWebChromeClient());

        initTts();
        requestSensorPermissionsIfNeeded();
        webView.loadUrl(APP_URL);
    }

    private void initTts() {
        try {
            tts = new TextToSpeech(this, status -> {
                if (status == TextToSpeech.SUCCESS && tts != null) {
                    int res = tts.setLanguage(Locale.getDefault());
                    ttsReady = (res != TextToSpeech.LANG_MISSING_DATA && res != TextToSpeech.LANG_NOT_SUPPORTED);
                }
            });
        } catch (Exception ignored) {
            ttsReady = false;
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
        } catch (Exception ignored) {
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
                emitSpeechEvent("", false, "unavailable", false);
                return;
            }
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
            } catch (Exception e) {
                speechActive = false;
                emitSpeechEvent("", false, "start-failed", false);
            }
        });
    }

    private void stopAndroidSpeechInternal() {
        speechActive = false;
        if (speechRecognizer != null) {
            try {
                speechRecognizer.cancel();
                speechRecognizer.destroy();
            } catch (Exception ignored) {
            }
            speechRecognizer = null;
        }
    }

    private void requestSensorPermissionsIfNeeded() {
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
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == PERMISSION_REQUEST_CODE && pendingPermissionRequest != null) {
            final PermissionRequest req = pendingPermissionRequest;
            pendingPermissionRequest = null;
            runOnUiThread(() -> {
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
            } catch (Exception ignored) {
            }
            tts = null;
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private class SensorWebChromeClient extends WebChromeClient {
        @Override
        public void onPermissionRequest(final PermissionRequest request) {
            runOnUiThread(() -> {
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
            });
        }
    }

    private class LocalAssetWebViewClient extends WebViewClient {
        private final AssetManager assets;

        LocalAssetWebViewClient(AssetManager assets) {
            this.assets = assets;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.ROOT) : "";
            if ("tel".equals(scheme) || "sms".equals(scheme) || "mailto".equals(scheme)) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "No app available for that action.", Toast.LENGTH_SHORT).show();
                }
                return true;
            }
            if (APP_HOST.equals(uri.getHost())) {
                return false;
            }
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (Exception ignored) {
            }
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (!APP_HOST.equals(uri.getHost())) {
                return super.shouldInterceptRequest(view, request);
            }

            String path = uri.getPath();
            if (path == null || path.isEmpty() || "/".equals(path)) {
                path = "/index.html";
            }

            if ("/api/model-manifest".equals(path)) {
                byte[] bytes = buildModelManifestJson(assets).getBytes(StandardCharsets.UTF_8);
                Map<String, String> headers = new HashMap<>();
                headers.put("Cache-Control", "no-store");
                headers.put("Access-Control-Allow-Origin", "https://" + APP_HOST);
                return new WebResourceResponse("application/json", "utf-8", 200, "OK", headers, new ByteArrayInputStream(bytes));
            }

            if (path.contains("..")) {
                return null;
            }

            String assetPath = "www" + path;
            try {
                InputStream stream = assets.open(assetPath);
                String mime = guessMimeType(path);
                Map<String, String> headers = new HashMap<>();
                headers.put("Access-Control-Allow-Origin", "https://" + APP_HOST);
                headers.put("Cache-Control", "no-cache");
                return new WebResourceResponse(mime, isTextMime(mime) ? "utf-8" : null, 200, "OK", headers, stream);
            } catch (IOException e) {
                return null;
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
                String assetPath = "www" + entry[1];
                try (InputStream is = assets.open(assetPath)) {
                    int size = 0;
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = is.read(buf)) != -1) size += n;
                    obj.put("present", size > 0);
                    obj.put("sizeBytes", size);
                } catch (IOException e) {
                    obj.put("present", false);
                    obj.put("sizeBytes", 0);
                }
                files.put(obj);
            }
            JSONObject root = new JSONObject();
            root.put("source", "android-assets");
            root.put("files", files);
            return root.toString();
        } catch (Exception e) {
            return "{\"files\":[]}";
        }
    }

    private class WavePilotNativeBridge {
        private final Context context;

        WavePilotNativeBridge(Context context) {
            this.context = context;
        }

        @JavascriptInterface public boolean isNativeAndroid() { return true; }
        @JavascriptInterface public String getVersion() { return "2.1.0"; }
        @JavascriptInterface public boolean isAccessibilityEnabled() { return WavePilotAccessibilityService.isConnected(); }

        @JavascriptInterface
        public boolean hasNativeSpeech() {
            return SpeechRecognizer.isRecognitionAvailable(context);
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
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public void stopSpeaking() {
            if (tts != null) {
                try { tts.stop(); } catch (Exception ignored) {}
            }
        }

        @JavascriptInterface
        public int getBatteryPercent() {
            try {
                BatteryManager bm = (BatteryManager) context.getSystemService(Context.BATTERY_SERVICE);
                return bm != null ? bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) : -1;
            } catch (Exception e) {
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
            } catch (Exception ignored) {}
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
                } catch (Exception ignored) {}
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
                } catch (Exception ignored) {}
            });
        }

        @JavascriptInterface
        public void setKeepScreenOn(boolean enabled) {
            runOnUiThread(() -> {
                if (enabled) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        public void openAccessibilitySettings() {
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(intent);
                    Toast.makeText(context, "Turn on \"WavePilot Hands-Free Control\" for full phone control", Toast.LENGTH_LONG).show();
                } catch (Exception e) {
                    Toast.makeText(context, "Unable to open Accessibility settings.", Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public boolean zoomIn() {
            WavePilotAccessibilityService svc = WavePilotAccessibilityService.getInstance();
            return svc != null && svc.performZoom(true);
        }

        @JavascriptInterface
        public boolean zoomOut() {
            WavePilotAccessibilityService svc = WavePilotAccessibilityService.getInstance();
            return svc != null && svc.performZoom(false);
        }

        @JavascriptInterface
        public boolean globalScroll(boolean down) {
            WavePilotAccessibilityService svc = WavePilotAccessibilityService.getInstance();
            return svc != null && svc.performScroll(down);
        }

        @JavascriptInterface
        public boolean globalSwipe(boolean right) {
            WavePilotAccessibilityService svc = WavePilotAccessibilityService.getInstance();
            return svc != null && svc.performSwipeHorizontal(right);
        }

        @JavascriptInterface
        public boolean globalBack() {
            WavePilotAccessibilityService svc = WavePilotAccessibilityService.getInstance();
            return svc != null && svc.pressBack();
        }

        @JavascriptInterface
        public boolean globalHome() {
            WavePilotAccessibilityService svc = WavePilotAccessibilityService.getInstance();
            return svc != null && svc.pressHome();
        }

        @JavascriptInterface
        public boolean takeScreenshot() {
            WavePilotAccessibilityService svc = WavePilotAccessibilityService.getInstance();
            if (svc == null) {
                runOnUiThread(() -> Toast.makeText(context, "Turn on WavePilot in Accessibility settings to take screenshots.", Toast.LENGTH_LONG).show());
                return false;
            }
            return svc.takeScreenshotAction();
        }

        @JavascriptInterface
        public boolean openCameraForShot() {
            try {
                Intent camIntent = new Intent(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA);
                camIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(camIntent);
                return true;
            } catch (Exception e) {
                try {
                    Intent fallback = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(fallback);
                    return true;
                } catch (Exception ignored) {
                    return false;
                }
            }
        }

        @JavascriptInterface
        public int volumeOn() {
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
        }

        @JavascriptInterface
        public int volumeUp() {
            AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return -1;
            am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_RAISE, AudioManager.FLAG_SHOW_UI);
            int current = am.getStreamVolume(AudioManager.STREAM_MUSIC);
            int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
            return max > 0 ? Math.round((current * 100f) / max) : 0;
        }

        @JavascriptInterface
        public int volumeDown() {
            AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return -1;
            am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_LOWER, AudioManager.FLAG_SHOW_UI);
            int current = am.getStreamVolume(AudioManager.STREAM_MUSIC);
            int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
            return max > 0 ? Math.round((current * 100f) / max) : 0;
        }

        @JavascriptInterface
        public int volumeMuteToggle() {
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
        }

        @JavascriptInterface
        public int getVolumePercent() {
            AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return -1;
            int current = am.getStreamVolume(AudioManager.STREAM_MUSIC);
            int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
            return max > 0 ? Math.round((current * 100f) / max) : 0;
        }

        @JavascriptInterface
        public String getInstalledAppsJson() {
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
            } catch (Exception e) {
                return "[]";
            }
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
                } catch (Exception ignored) {}
            }
            if (q.equals("phone") || q.equals("dialer")) {
                try {
                    Intent p = new Intent(Intent.ACTION_DIAL);
                    p.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(p);
                    return "Phone";
                } catch (Exception ignored) {}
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
            } catch (Exception ignored) {}
            return "";
        }

        @JavascriptInterface
        public String getModelStatusJson() {
            return buildModelManifestJson(context.getAssets());
        }
    }
}
