#!/usr/bin/env node
/**
 * One-time downloader for WavePilot offline AI models & MediaPipe WASM binaries.
 * After running this script once, WavePilot requires ZERO external CDN requests.
 *
 * Usage:
 *   node scripts/download-models.mjs
 *   node scripts/download-models.mjs --with-vosk
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const MEDIAPIPE_VERSION = '0.10.22-rc.20250304'; // Pinned stable MediaPipe Tasks Vision bundle
const JSDELIVR_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}`;

const WITH_VOSK = process.argv.includes('--with-vosk');

const DOWNLOADS = [
  {
    url: `${JSDELIVR_BASE}/vision_bundle.mjs`,
    dest: 'assets/vendor/vision_bundle.mjs',
    label: 'MediaPipe Tasks Vision ESM Bundle'
  },
  {
    url: `${JSDELIVR_BASE}/wasm/vision_wasm_internal.js`,
    dest: 'assets/models/wasm/vision_wasm_internal.js',
    label: 'Vision WASM Loader (SIMD)'
  },
  {
    url: `${JSDELIVR_BASE}/wasm/vision_wasm_internal.wasm`,
    dest: 'assets/models/wasm/vision_wasm_internal.wasm',
    label: 'Vision WASM Binary (SIMD)'
  },
  {
    url: `${JSDELIVR_BASE}/wasm/vision_wasm_nosimd_internal.js`,
    dest: 'assets/models/wasm/vision_wasm_nosimd_internal.js',
    label: 'Vision WASM Loader (No-SIMD Fallback)'
  },
  {
    url: `${JSDELIVR_BASE}/wasm/vision_wasm_nosimd_internal.wasm`,
    dest: 'assets/models/wasm/vision_wasm_nosimd_internal.wasm',
    label: 'Vision WASM Binary (No-SIMD Fallback)'
  },
  {
    url: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
    dest: 'assets/models/hand_landmarker.task',
    label: 'Hand Landmarker Model (float16 .task)'
  },
  {
    url: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
    dest: 'assets/models/face_landmarker.task',
    label: 'Face Landmarker Model (float16 .task)'
  }
];

if (WITH_VOSK) {
  DOWNLOADS.push({
    url: 'https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip',
    dest: 'assets/models/voice/vosk-model-small-en-us-0.15.zip',
    label: 'Vosk Small English Offline Speech Model (~40 MB)'
  });
}

async function downloadFile({ url, dest, label }) {
  const targetPath = path.join(ROOT, dest);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  if (fs.existsSync(targetPath) && fs.statSync(targetPath).size > 0) {
    const mb = (fs.statSync(targetPath).size / (1024 * 1024)).toFixed(2);
    console.log(`[SKIP] ${label} already exists (${mb} MB) -> ${dest}`);
    return true;
  }

  console.log(`[GET ] ${label}`);
  console.log(`       ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} downloading ${url}`);
  }
  const arrayBuffer = await res.arrayBuffer();
  fs.writeFileSync(targetPath, Buffer.from(arrayBuffer));
  const mb = (arrayBuffer.byteLength / (1024 * 1024)).toFixed(2);
  console.log(`[DONE] Saved ${dest} (${mb} MB)`);
  return true;
}

async function main() {
  console.log('WavePilot Offline Asset Downloader');
  console.log('==================================\n');
  let failures = 0;
  for (const item of DOWNLOADS) {
    try {
      await downloadFile(item);
    } catch (err) {
      failures += 1;
      console.error(`[FAIL] ${item.label}: ${err.message}`);
    }
  }
  console.log('\n----------------------------------');
  if (failures === 0) {
    console.log('All offline assets downloaded successfully!');
    console.log('Start the server with: npm start');
    console.log('Then open the "Offline" tab in WavePilot and tap "Pre-cache Offline".');
  } else {
    console.error(`Completed with ${failures} failed download(s).`);
    console.error('Tip: If your pinned CDN version changed, pass an updated version in MEDIAPIPE_VERSION or download from:');
    console.error('  https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker');
    console.error('  https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker');
    process.exitCode = 1;
  }
}

main();
