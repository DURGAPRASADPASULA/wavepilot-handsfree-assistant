/**
 * Local Offline Hand Gesture Tracker (MediaPipe Tasks Vision / Hand Landmarker)
 * Loads strictly from local same-origin files:
 *   - /assets/vendor/vision_bundle.mjs
 *   - /assets/models/wasm/
 *   - /assets/models/hand_landmarker.task
 *
 * Classifies: open_palm, closed_fist, swipe_left, swipe_right, pinch, thumbs_up
 * Includes skeleton overlay rendering, confidence threshold, and debounce cooldown.
 */

export const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17]
];

function dist2D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function isFingerExtended(lm, tipIdx, pipIdx, mcpIdx, wrist) {
  const dTip = dist2D(lm[tipIdx], wrist);
  const dPip = dist2D(lm[pipIdx], wrist);
  const dMcp = dist2D(lm[mcpIdx], wrist);
  return dTip > dPip * 1.12 && dTip > dMcp * 1.25;
}

export class LocalHandTracker {
  constructor() {
    this.landmarker = null;
    this.ready = false;
    this.status = 'uninitialized'; // 'uninitialized' | 'loading' | 'ready' | 'missing' | 'error'
    this.error = null;
    this.lastGestureAt = 0;
    this.wristHistory = [];
    this.lastLandmarks = null;
  }

  async init({ minConfidence = 0.65 } = {}) {
    if (this.ready && this.landmarker) return { ok: true, mode: 'local-mediapipe' };
    this.status = 'loading';
    this.error = null;

    try {
      const checkTask = await fetch('/assets/models/hand_landmarker.task', { method: 'HEAD' });
      const checkWasm = await fetch('/assets/models/wasm/vision_wasm_internal.wasm', { method: 'HEAD' });
      const checkSdk = await fetch('/assets/vendor/vision_bundle.mjs', { method: 'HEAD' });
      if (!checkTask.ok || !checkWasm.ok || !checkSdk.ok) {
        this.status = 'missing';
        this.error = 'Hand tracking pack is not installed yet.';
        return { ok: false, reason: 'missing', error: this.error };
      }

      const visionModule = await import('/assets/vendor/vision_bundle.mjs');
      const { FilesetResolver, HandLandmarker } = visionModule;
      const wasmFileset = await FilesetResolver.forVisionTasks('/assets/models/wasm');

      this.landmarker = await HandLandmarker.createFromOptions(wasmFileset, {
        baseOptions: {
          modelAssetPath: '/assets/models/hand_landmarker.task',
          delegate: 'GPU'
        },
        runningMode: 'VIDEO',
        numHands: 1,
        minHandDetectionConfidence: minConfidence,
        minHandPresenceConfidence: minConfidence,
        minTrackingConfidence: Math.max(0.4, minConfidence - 0.1)
      });

      this.ready = true;
      this.status = 'ready';
      return { ok: true, mode: 'local-mediapipe' };
    } catch (err) {
      // Try CPU fallback if GPU delegate fails on older mobile WebView
      try {
        const visionModule = await import('/assets/vendor/vision_bundle.mjs');
        const { FilesetResolver, HandLandmarker } = visionModule;
        const wasmFileset = await FilesetResolver.forVisionTasks('/assets/models/wasm');
        this.landmarker = await HandLandmarker.createFromOptions(wasmFileset, {
          baseOptions: {
            modelAssetPath: '/assets/models/hand_landmarker.task',
            delegate: 'CPU'
          },
          runningMode: 'VIDEO',
          numHands: 1,
          minHandDetectionConfidence: minConfidence,
          minHandPresenceConfidence: minConfidence,
          minTrackingConfidence: Math.max(0.4, minConfidence - 0.1)
        });
        this.ready = true;
        this.status = 'ready';
        return { ok: true, mode: 'local-mediapipe-cpu' };
      } catch (fallbackErr) {
        this.status = 'error';
        this.error = fallbackErr?.message || err?.message || 'Unable to initialize HandLandmarker';
        return { ok: false, reason: 'error', error: this.error };
      }
    }
  }

  detect(videoEl, timestampMs, { confidenceThreshold = 0.65, cooldownMs = 750, mirrored = true } = {}) {
    if (!this.ready || !this.landmarker || !videoEl || videoEl.readyState < 2) {
      return { landmarks: null, gesture: null, confidence: 0 };
    }

    const result = this.landmarker.detectForVideo(videoEl, timestampMs);
    if (!result?.landmarks?.length) {
      this.lastLandmarks = null;
      this.wristHistory = [];
      return { landmarks: null, gesture: null, confidence: 0 };
    }

    const lm = result.landmarks[0];
    this.lastLandmarks = lm;
    const rawScore = result.handednesses?.[0]?.[0]?.score ?? 0.85;
    if (rawScore < confidenceThreshold) {
      return { landmarks: lm, gesture: null, confidence: rawScore };
    }

    // Track wrist horizontal velocity for swipe_left / swipe_right
    const wrist = lm[0];
    const xCoord = mirrored ? 1 - wrist.x : wrist.x;
    this.wristHistory.push({ x: xCoord, t: timestampMs });
    while (this.wristHistory.length && timestampMs - this.wristHistory[0].t > 360) {
      this.wristHistory.shift();
    }

    let detected = null;
    let conf = rawScore;

    if (this.wristHistory.length >= 3) {
      const first = this.wristHistory[0];
      const last = this.wristHistory[this.wristHistory.length - 1];
      const dt = Math.max(1, last.t - first.t);
      const dx = last.x - first.x;
      const vx = dx / (dt / 1000);
      if (Math.abs(dx) > 0.17 && Math.abs(vx) > 0.62) {
        detected = dx > 0 ? 'swipe_right' : 'swipe_left';
        conf = Math.min(0.99, 0.72 + Math.abs(dx));
        this.wristHistory = [];
      }
    }

    if (!detected) {
      const indexExt = isFingerExtended(lm, 8, 6, 5, wrist);
      const middleExt = isFingerExtended(lm, 12, 10, 9, wrist);
      const ringExt = isFingerExtended(lm, 16, 14, 13, wrist);
      const pinkyExt = isFingerExtended(lm, 20, 18, 17, wrist);

      const palmSize = Math.max(0.08, dist2D(lm[0], lm[9]));
      const pinchDist = dist2D(lm[4], lm[8]) / palmSize;
      const thumbUpDist = lm[3].y - lm[4].y; // positive when thumb tip is above IP joint
      const thumbExtended = dist2D(lm[4], lm[17]) > dist2D(lm[3], lm[17]) * 1.12;

      if (pinchDist < 0.32 && (middleExt || ringExt)) {
        detected = 'pinch';
        conf = Math.min(0.99, Math.max(rawScore, 1 - pinchDist));
      } else if (thumbExtended && thumbUpDist > 0.04 && !indexExt && !middleExt && !ringExt && !pinkyExt) {
        detected = 'thumbs_up';
        conf = Math.min(0.98, rawScore);
      } else if (indexExt && middleExt && ringExt && pinkyExt && thumbExtended) {
        detected = 'open_palm';
        conf = Math.min(0.98, rawScore);
      } else if (!indexExt && !middleExt && !ringExt && !pinkyExt) {
        detected = 'closed_fist';
        conf = Math.min(0.96, rawScore);
      }
    }

    if (detected && conf >= confidenceThreshold) {
      if (timestampMs - this.lastGestureAt >= cooldownMs) {
        this.lastGestureAt = timestampMs;
        return { landmarks: lm, gesture: detected, confidence: conf };
      }
    }

    return { landmarks: lm, gesture: null, confidence: rawScore };
  }

  close() {
    try {
      this.landmarker?.close();
    } catch {
      // Ignore cleanup errors
    }
    this.landmarker = null;
    this.ready = false;
  }
}

export function drawHandSkeleton(ctx, landmarks, width, height, { mirrored = true, activeGesture = null } = {}) {
  if (!ctx || !landmarks || !landmarks.length) return;
  const px = (pt) => (mirrored ? 1 - pt.x : pt.x) * width;
  const py = (pt) => pt.y * height;

  ctx.save();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = activeGesture ? '#14B8A6' : 'rgba(20, 184, 166, 0.85)';
  ctx.lineCap = 'round';

  for (const [a, b] of HAND_CONNECTIONS) {
    const p1 = landmarks[a];
    const p2 = landmarks[b];
    if (!p1 || !p2) continue;
    ctx.beginPath();
    ctx.moveTo(px(p1), py(p1));
    ctx.lineTo(px(p2), py(p2));
    ctx.stroke();
  }

  for (let i = 0; i < landmarks.length; i++) {
    const pt = landmarks[i];
    const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
    ctx.beginPath();
    ctx.arc(px(pt), py(pt), isTip ? 4.5 : 3, 0, Math.PI * 2);
    ctx.fillStyle = isTip ? '#F4F6F8' : '#14B8A6';
    ctx.fill();
  }
  ctx.restore();
}
