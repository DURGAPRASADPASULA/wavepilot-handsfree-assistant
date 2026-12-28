package com.wavepilot.controller;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.graphics.Path;
import android.os.Build;
import android.util.DisplayMetrics;
import android.view.accessibility.AccessibilityEvent;

/**
 * Optional user-enabled Accessibility Service allowing WavePilot to execute
 * real system-wide gestures and actions on any Android screen:
 * - Pinch Zoom In / Zoom Out
 * - Vertical & horizontal scrolling/swiping
 * - Screenshots (Android 9+ / API 28+)
 * - Back, Home, Recents, Notifications
 */
public class WavePilotAccessibilityService extends AccessibilityService {

    private static volatile WavePilotAccessibilityService instance;

    public static WavePilotAccessibilityService getInstance() {
        return instance;
    }

    public static boolean isConnected() {
        return instance != null;
    }

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        // WavePilot triggers actions strictly on explicit user commands — no passive screen reading.
    }

    @Override
    public void onInterrupt() {
        // Required override.
    }

    @Override
    public boolean onUnbind(android.content.Intent intent) {
        instance = null;
        return super.onUnbind(intent);
    }

    @Override
    public void onDestroy() {
        instance = null;
        super.onDestroy();
    }

    /**
     * Dispatch two-finger pinch gesture to zoom in (zoomIn = true) or zoom out (zoomIn = false).
     */
    public boolean performZoom(boolean zoomIn) {
        DisplayMetrics dm = getResources().getDisplayMetrics();
        float cx = dm.widthPixels / 2f;
        float cy = dm.heightPixels / 2f;
        float near = Math.min(dm.widthPixels, dm.heightPixels) * 0.08f;
        float far = Math.min(dm.widthPixels, dm.heightPixels) * 0.36f;

        float startOffset = zoomIn ? near : far;
        float endOffset = zoomIn ? far : near;

        Path finger1 = new Path();
        finger1.moveTo(cx - startOffset, cy - startOffset * 0.45f);
        finger1.lineTo(cx - endOffset, cy - endOffset * 0.45f);

        Path finger2 = new Path();
        finger2.moveTo(cx + startOffset, cy + startOffset * 0.45f);
        finger2.lineTo(cx + endOffset, cy + endOffset * 0.45f);

        GestureDescription.Builder builder = new GestureDescription.Builder();
        builder.addStroke(new GestureDescription.StrokeDescription(finger1, 0, 320));
        builder.addStroke(new GestureDescription.StrokeDescription(finger2, 0, 320));
        return dispatchGesture(builder.build(), null, null);
    }

    public boolean performScroll(boolean down) {
        DisplayMetrics dm = getResources().getDisplayMetrics();
        float cx = dm.widthPixels / 2f;
        float startY = down ? dm.heightPixels * 0.72f : dm.heightPixels * 0.30f;
        float endY = down ? dm.heightPixels * 0.28f : dm.heightPixels * 0.74f;

        Path path = new Path();
        path.moveTo(cx, startY);
        path.lineTo(cx, endY);

        GestureDescription.Builder builder = new GestureDescription.Builder();
        builder.addStroke(new GestureDescription.StrokeDescription(path, 0, 280));
        return dispatchGesture(builder.build(), null, null);
    }

    public boolean performSwipeHorizontal(boolean right) {
        DisplayMetrics dm = getResources().getDisplayMetrics();
        float cy = dm.heightPixels / 2f;
        float startX = right ? dm.widthPixels * 0.22f : dm.widthPixels * 0.78f;
        float endX = right ? dm.widthPixels * 0.80f : dm.widthPixels * 0.20f;

        Path path = new Path();
        path.moveTo(startX, cy);
        path.lineTo(endX, cy);

        GestureDescription.Builder builder = new GestureDescription.Builder();
        builder.addStroke(new GestureDescription.StrokeDescription(path, 0, 240));
        return dispatchGesture(builder.build(), null, null);
    }

    public boolean performTapCenter() {
        DisplayMetrics dm = getResources().getDisplayMetrics();
        Path path = new Path();
        path.moveTo(dm.widthPixels / 2f, dm.heightPixels / 2f);
        GestureDescription.Builder builder = new GestureDescription.Builder();
        builder.addStroke(new GestureDescription.StrokeDescription(path, 0, 60));
        return dispatchGesture(builder.build(), null, null);
    }

    public boolean takeScreenshotAction() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return performGlobalAction(GLOBAL_ACTION_TAKE_SCREENSHOT);
        }
        return false;
    }

    public boolean pressBack() {
        return performGlobalAction(GLOBAL_ACTION_BACK);
    }

    public boolean pressHome() {
        return performGlobalAction(GLOBAL_ACTION_HOME);
    }

    public boolean openRecents() {
        return performGlobalAction(GLOBAL_ACTION_RECENTS);
    }

    public boolean openNotifications() {
        return performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS);
    }
}
