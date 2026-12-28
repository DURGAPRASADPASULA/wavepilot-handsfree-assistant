# WavePilot — Offline-First Hands-Free Phone Controller PWA

WavePilot is a mobile-first Progressive Web App (PWA) for hands-free control using **front-camera hand gestures**, **head gestures**, and **hybrid online/offline voice commands**. Zero external CDNs are required at runtime after downloading the local model bundle once.

## Features

1. **100% Offline-First PWA**
   - Installable via Web App Manifest (`manifest.webmanifest`) and PNG icons.
   - Versioned Service Worker (`sw.js`) caches the full app shell and heavy `.task` / `.wasm` files locally via Cache Storage.
   - Live **Online / Offline** status pill automatically switches voice engines without crashing (tap the badge to simulate offline mode anytime).

2. **Local Hand Gesture Tracking (`src/engine/handTracker.js`)**
   - Uses locally bundled MediaPipe `HandLandmarker` (`.task` + WASM + ESM SDK).
   - Detects: **Open Palm**, **Closed Fist**, **Swipe Left**, **Swipe Right**, **Pinch**, and **Thumbs Up**.
   - Toggleable camera preview with live skeleton overlay, confidence threshold slider, mirror switch, and cooldown/debounce timer.

3. **Local Head Gesture Tracking (`src/engine/headTracker.js`)**
   - Uses locally bundled MediaPipe `FaceLandmarker` (`.task` + WASM + 4x4 facial transformation matrix).
   - Detects: **Head Nod**, **Shake Left**, **Shake Right**, **Tilt Up**, and **Tilt Down**.
   - Quick **Calibrate Neutral Pose** button, live canvas pitch/yaw horizon gauge, and dead-zone slider to prevent drift.

4. **Hybrid Online + Offline Voice Engine (`src/engine/voiceEngine.js`)**
   - **Online Mode:** Continuous Web Speech API (`SpeechRecognition`) with automatic restart and customizable phrase mappings.
   - **Offline Fallback:** Automatically falls back to an in-browser Web Audio API acoustic recognizer with zero-training cadence triggers (single tap → Select, double tap → Next, sustained tone → Scroll Down) **plus** user-trainable spoken command templates stored in IndexedDB (`Record 1.3s` in the Sensors tab). Also detects an optional local Vosk model at `assets/models/voice/`.

5. **Safety, Accessibility & Local Persistence (`src/storage/db.js`)**
   - Persists settings, calibration offsets, custom hand/head/voice mappings, notes, and voice templates in **IndexedDB** (`wavepilot-db`) with a `localStorage` fast-boot mirror.
   - Large high-contrast touch targets, **High-Contrast Sunlight Boost** toggle, Web Audio synthesized chimes, **Vibration API** haptics, **Battery-Saver FPS** toggle (`30` / `15` / `8 Eco`), and an emergency **Pause All** kill-switch.

6. **Webcam-Free Mock / Test Mode (`src/engine/mockController.js`)**
   - Animates synthetic hand skeletons and head pose telemetry on the preview canvas and provides one-tap triggers for every hand gesture, head gesture, and voice phrase.

---

## Directory Structure

```text
.
├── index.html
├── styles.css
├── manifest.webmanifest
├── sw.js
├── server.js
├── package.json
├── assets/
│   ├── icons/
│   │   ├── favicon.svg
│   │   ├── icon-192.png
│   │   ├── icon-512.png
│   │   └── icon-maskable-512.png
│   ├── vendor/                      # Downloaded local @mediapipe/tasks-vision bundle
│   └── models/
│       ├── hand_landmarker.task
│       ├── face_landmarker.task
│       ├── wasm/
│       │   ├── vision_wasm_internal.js
│       │   ├── vision_wasm_internal.wasm
│       │   ├── vision_wasm_nosimd_internal.js
│       │   └── vision_wasm_nosimd_internal.wasm
│       └── voice/
│           └── vosk-model-small-en-us-0.15.zip   # Optional (--with-vosk)
├── scripts/
│   ├── download-models.mjs
│   └── download-models.sh
└── src/
    ├── app.js
    ├── config/defaults.js
    ├── storage/db.js
    ├── utils/feedback.js
    └── engine/
        ├── actions.js
        ├── handTracker.js
        ├── headTracker.js
        ├── voiceEngine.js
        └── mockController.js
```

---

## Quick Start

### 1. Download Offline AI Models Once
```bash
npm run download-models
# Optional: also download the small English Vosk model (~40 MB)
npm run download-models:vosk
```

### 2. Start the Local Server
```bash
npm start
```
Open `http://localhost:8080` in your browser, go to the **Offline** tab, and tap **Pre-cache Offline** to store every app file and local model inside Cache Storage.

### 3. Verify Offline Operation
- Tap the **Online** pill in the top bar (or enable DevTools → Network → Offline) and notice the voice engine switches cleanly to **Offline Acoustic** mode.
- Reload the page while offline — the entire app loads from the Service Worker cache.

---

## HTTPS Setup Guide for Mobile Testing

Mobile browsers require a **secure origin (`https://` or `localhost`)** to unlock `getUserMedia` (camera & microphone) and Service Workers.

### Option A: Trusted Local Certificate with `mkcert` (Recommended for LAN)
1. Install `mkcert` on your computer and trust its local root CA:
   ```bash
   mkcert -install
   ```
2. Find your computer's LAN IP (e.g. `192.168.1.42`) and generate a certificate:
   ```bash
   mkcert -cert-file cert.pem -key-file key.pem localhost 127.0.0.1 192.168.1.42
   ```
3. Start WavePilot with HTTPS enabled:
   ```bash
   HOST=0.0.0.0 HTTPS_CERT=./cert.pem HTTPS_KEY=./key.pem npm start
   ```
4. Open `https://192.168.1.42:8080` on your phone (install the `mkcert` root CA on the phone if prompted).

### Option B: Instant HTTPS Tunnel (Cloudflared / ngrok)
```bash
cloudflared tunnel --url http://localhost:8080
# or
ngrok http 8080
```
Open the generated `https://...` URL on your phone.

### Option C: Android USB Port Forwarding
1. Connect your Android device via USB with USB Debugging enabled.
2. On desktop Chrome, open `chrome://inspect/#devices` → **Port forwarding…** → forward `8080` to `localhost:8080`.
3. Open `http://localhost:8080` on mobile Chrome (treated as a secure origin!).

---

## Browser Sandboxing Limits

Because WavePilot runs as a standard Progressive Web App inside a mobile browser tab:
- **Allowed:** Controlling in-app cards, smooth scrolling, local audio playback, IndexedDB notes, Read Aloud (`SpeechSynthesis`), haptic cues (`Vibration API`), Web Share, and safe URL intents (`tel:`, `sms:`, `mailto:`).
- **Not allowed by browsers:** Unlocking OS lock screens, simulating touch swipes inside other native apps, or overriding hardware system buttons. OS-wide hands-free control requires a native Accessibility Service (Android) or Switch Control (iOS).
