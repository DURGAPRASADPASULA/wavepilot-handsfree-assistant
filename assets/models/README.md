# Local Offline AI Models Directory

Place all on-device runtime assets here so WavePilot runs **100% offline** with zero external CDN requests:

```
assets/
├── vendor/
│   └── vision_bundle.mjs               # @mediapipe/tasks-vision ESM module
└── models/
    ├── hand_landmarker.task            # MediaPipe Hand Landmarker (~7.5 MB)
    ├── face_landmarker.task            # MediaPipe Face Landmarker (~3.6 MB)
    ├── wasm/
    │   ├── vision_wasm_internal.js     # WASM loader
    │   ├── vision_wasm_internal.wasm   # SIMD WASM runtime (~13 MB)
    │   ├── vision_wasm_nosimd_internal.js
    │   └── vision_wasm_nosimd_internal.wasm
    └── voice/
        └── vosk-model-small-en-us-0.15.zip  # Optional offline ASR model (~40 MB)
```

Run the one-time download script from the project root:

```bash
npm run download-models
# Optional: also fetch Vosk small English offline model
npm run download-models:vosk
```

Until those files are downloaded, WavePilot automatically keeps working in **Mock / Acoustic Simulation Mode** so you can explore every hand gesture, head gesture, and voice command without a webcam or external downloads.
