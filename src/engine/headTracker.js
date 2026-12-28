/**
 * Local Offline Head Gesture Tracker (MediaPipe Tasks Vision / Face Landmarker)
 * Loads strictly from local same-origin files:
 *   - /assets/vendor/vision_bundle.mjs
 *   - /assets/models/wasm/
 *   - /assets/models/face_landmarker.task
 *
 * Detects: nod, shake_left, shake_right, tilt_up, tilt_down
 * Includes neutral pose calibration offsets & dead-zone drift protection.
 */

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export class LocalHeadTracker {
  constructor() {
    this.landmarker = null;
    this.ready = false;
    this.status = 'uninitialized'; // 'uninitialized' | 'loading' | 'ready' | 'missing' | 'error'
    this.error = null;
    this.rawPose = { pitch: 0, yaw: 0, roll: 0 };
    this.pose = { pitch: 0, yaw: 0, roll: 0 };
    this.lastGestureAt = 0;
    this.lastScrollAt = 0;
    this.pitchHistory = [];
    this.yawHistory = [];
  }

  async init({ minConfidence = 0.6 } = {}) {
    if (this.ready && this.landmarker) return { ok: true, mode: 'local-mediapipe' };
    this.status = 'loading';
    this.error = null;

    try {
      const checkTask = await fetch('/assets/models/face_landmarker.task', { method: 'HEAD' });
      const checkWasm = await fetch('/assets/models/wasm/vision_wasm_internal.wasm', { method: 'HEAD' });
      const checkSdk = await fetch('/assets/vendor/vision_bundle.mjs', { method: 'HEAD' });
      if (!checkTask.ok || !checkWasm.ok || !checkSdk.ok) {
        this.status = 'missing';
        this.error = 'Head tracking pack is not installed yet.';
        return { ok: false, reason: 'missing', error: this.error };
      }

      const visionModule = await import('/assets/vendor/vision_bundle.mjs');
      const { FilesetResolver, FaceLandmarker } = visionModule;
      const wasmFileset = await FilesetResolver.forVisionTasks('/assets/models/wasm');

      this.landmarker = await FaceLandmarker.createFromOptions(wasmFileset, {
        baseOptions: {
          modelAssetPath: '/assets/models/face_landmarker.task',
          delegate: 'GPU'
        },
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFacialTransformationMatrixes: true,
        minFaceDetectionConfidence: minConfidence,
        minFacePresenceConfidence: minConfidence,
        minTrackingConfidence: Math.max(0.4, minConfidence - 0.1)
      });

      this.ready = true;
      this.status = 'ready';
      return { ok: true, mode: 'local-mediapipe' };
    } catch (err) {
      try {
        const visionModule = await import('/assets/vendor/vision_bundle.mjs');
        const { FilesetResolver, FaceLandmarker } = visionModule;
        const wasmFileset = await FilesetResolver.forVisionTasks('/assets/models/wasm');
        this.landmarker = await FaceLandmarker.createFromOptions(wasmFileset, {
          baseOptions: {
            modelAssetPath: '/assets/models/face_landmarker.task',
            delegate: 'CPU'
          },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFacialTransformationMatrixes: true,
          minFaceDetectionConfidence: minConfidence,
          minFacePresenceConfidence: minConfidence,
          minTrackingConfidence: Math.max(0.4, minConfidence - 0.1)
        });
        this.ready = true;
        this.status = 'ready';
        return { ok: true, mode: 'local-mediapipe-cpu' };
      } catch (fallbackErr) {
        this.status = 'error';
        this.error = fallbackErr?.message || err?.message || 'Unable to initialize FaceLandmarker';
        return { ok: false, reason: 'error', error: this.error };
      }
    }
  }

  estimatePose(result, mirrored = true) {
    // Prefer 4x4 transformation matrix when provided by FaceLandmarker
    const mat = result?.facialTransformationMatrixes?.[0]?.data;
    if (mat && mat.length >= 16) {
      const m00 = mat[0], m10 = mat[1], m20 = mat[2];
      const m21 = mat[6], m22 = mat[10];
      const sy = Math.hypot(m00, m10);
      let pitch = Math.atan2(m21, m22) * (180 / Math.PI);
      let yaw = Math.atan2(-m20, sy) * (180 / Math.PI);
      let roll = Math.atan2(m10, m00) * (180 / Math.PI);
      if (mirrored) yaw = -yaw;
      return {
        pitch: clamp(pitch, -60, 60),
        yaw: clamp(yaw, -60, 60),
        roll: clamp(roll, -45, 45)
      };
    }

    // Fallback geometric approximation from key face landmarks (nose tip 1, chin 152, forehead 10, cheeks 234/454)
    const lm = result?.faceLandmarks?.[0];
    if (!lm || lm.length < 455) return { pitch: 0, yaw: 0, roll: 0 };
    const nose = lm[1];
    const leftCheek = lm[234];
    const rightCheek = lm[454];
    const forehead = lm[10];
    const chin = lm[152];

    const faceWidth = Math.max(0.05, Math.abs(rightCheek.x - leftCheek.x));
    const faceHeight = Math.max(0.05, Math.abs(chin.y - forehead.y));
    const centerX = (leftCheek.x + rightCheek.x) / 2;
    const centerY = (forehead.y + chin.y) / 2;

    let yaw = ((nose.x - centerX) / faceWidth) * 110;
    const pitch = ((nose.y - centerY) / faceHeight) * 95;
    const roll = Math.atan2(rightCheek.y - leftCheek.y, rightCheek.x - leftCheek.x) * (180 / Math.PI);
    if (mirrored) yaw = -yaw;
    return {
      pitch: clamp(pitch, -60, 60),
      yaw: clamp(yaw, -60, 60),
      roll: clamp(roll, -45, 45)
    };
  }

  detect(videoEl, timestampMs, {
    calibration = { pitch: 0, yaw: 0, roll: 0 },
    deadZoneDeg = 8,
    sensitivity = 1.0,
    cooldownMs = 750,
    mirrored = true
  } = {}) {
    if (!this.ready || !this.landmarker || !videoEl || videoEl.readyState < 2) {
      return { landmarks: null, pose: this.pose, gesture: null, confidence: 0 };
    }

    const result = this.landmarker.detectForVideo(videoEl, timestampMs);
    if (!result?.faceLandmarks?.length) {
      return { landmarks: null, pose: this.pose, gesture: null, confidence: 0 };
    }

    const lm = result.faceLandmarks[0];
    this.rawPose = this.estimatePose(result, mirrored);
    const pitch = this.rawPose.pitch - (calibration?.pitch || 0);
    const yaw = this.rawPose.yaw - (calibration?.yaw || 0);
    const roll = this.rawPose.roll - (calibration?.roll || 0);

    // Smooth slightly to reduce micro jitter
    this.pose = {
      pitch: this.pose.pitch * 0.45 + pitch * 0.55,
      yaw: this.pose.yaw * 0.45 + yaw * 0.55,
      roll: this.pose.roll * 0.45 + roll * 0.55
    };

    const gesture = this.classifyPose(this.pose, timestampMs, { deadZoneDeg, sensitivity, cooldownMs });
    return { landmarks: lm, pose: this.pose, gesture, confidence: gesture ? 0.9 : 0.7 };
  }

  classifyPose(pose, timestampMs, { deadZoneDeg = 8, sensitivity = 1.0, cooldownMs = 750 } = {}) {
    const yawThresh = Math.max(8, (deadZoneDeg + 11) / sensitivity);
    const nodThresh = Math.max(7, (deadZoneDeg + 9) / sensitivity);
    const tiltThresh = Math.max(6, (deadZoneDeg + 4) / sensitivity);

    this.pitchHistory.push({ v: pose.pitch, t: timestampMs });
    this.yawHistory.push({ v: pose.yaw, t: timestampMs });
    while (this.pitchHistory.length && timestampMs - this.pitchHistory[0].t > 650) this.pitchHistory.shift();
    while (this.yawHistory.length && timestampMs - this.yawHistory[0].t > 650) this.yawHistory.shift();

    // Detect discrete nod (sharp pitch excursion + return near neutral)
    if (timestampMs - this.lastGestureAt >= cooldownMs) {
      const pMin = Math.min(...this.pitchHistory.map((p) => p.v));
      const pMax = Math.max(...this.pitchHistory.map((p) => p.v));
      if (pMax - pMin > nodThresh * 1.15 && Math.abs(pose.pitch) < deadZoneDeg + 4 && pMax > nodThresh) {
        this.lastGestureAt = timestampMs;
        this.pitchHistory = [];
        return 'nod';
      }

      if (pose.yaw <= -yawThresh) {
        this.lastGestureAt = timestampMs;
        this.yawHistory = [];
        return 'shake_left';
      }
      if (pose.yaw >= yawThresh) {
        this.lastGestureAt = timestampMs;
        this.yawHistory = [];
        return 'shake_right';
      }
    }

    // Continuous gentle scroll for sustained tilt up/down outside dead zone
    if (timestampMs - this.lastScrollAt >= Math.max(260, cooldownMs * 0.55)) {
      if (pose.pitch <= -tiltThresh) {
        this.lastScrollAt = timestampMs;
        return 'tilt_up';
      }
      if (pose.pitch >= tiltThresh) {
        this.lastScrollAt = timestampMs;
        return 'tilt_down';
      }
    }

    return null;
  }

  getCalibrationOffset() {
    return {
      pitch: Number(this.rawPose.pitch.toFixed(1)),
      yaw: Number(this.rawPose.yaw.toFixed(1)),
      roll: Number(this.rawPose.roll.toFixed(1)),
      calibratedAt: new Date().toISOString()
    };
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

export function drawHeadOverlay(ctx, pose, width, height, deadZoneDeg = 8) {
  if (!ctx) return;
  const cx = width - 48;
  const cy = 48;
  const radius = 32;
  const dzRadius = Math.max(4, Math.min(radius - 6, (deadZoneDeg / 35) * radius));
  const dotX = cx + clamp(pose.yaw / 35, -1, 1) * (radius - 5);
  const dotY = cy + clamp(pose.pitch / 35, -1, 1) * (radius - 5);

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(14, 16, 18, 0.72)';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.stroke();

  // Dead-zone ring
  ctx.beginPath();
  ctx.arc(cx, cy, dzRadius, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.65)';
  ctx.setLineDash([3, 3]);
  ctx.stroke();
  ctx.setLineDash([]);

  // Pose dot
  const outside = Math.hypot(pose.yaw, pose.pitch) > deadZoneDeg;
  ctx.beginPath();
  ctx.arc(dotX, dotY, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = outside ? '#14B8A6' : '#F4F6F8';
  ctx.fill();
  ctx.restore();
}

export function drawPoseGauge(canvas, pose, deadZoneDeg = 8) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) * 0.41;
  const dzR = Math.max(8, Math.min(r - 8, (deadZoneDeg / 35) * r));

  ctx.clearRect(0, 0, w, h);

  // Outer reticle
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(30, 34, 40, 0.9)';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.stroke();

  // Crosshair
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - r, cy);
  ctx.lineTo(cx + r, cy);
  ctx.moveTo(cx, cy - r);
  ctx.lineTo(cx, cy + r);
  ctx.stroke();

  // Dead zone circle
  ctx.beginPath();
  ctx.arc(cx, cy, dzR, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(245, 158, 11, 0.08)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.72)';
  ctx.setLineDash([4, 4]);
  ctx.stroke();
  ctx.setLineDash([]);

  // Live head dot
  const x = cx + clamp(pose.yaw / 35, -1, 1) * (r - 8);
  const y = cy + clamp(pose.pitch / 35, -1, 1) * (r - 8);
  const outside = Math.hypot(pose.yaw, pose.pitch) > deadZoneDeg;

  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(x, y);
  ctx.strokeStyle = outside ? 'rgba(20, 184, 166, 0.7)' : 'rgba(255,255,255,0.25)';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(x, y, 7, 0, Math.PI * 2);
  ctx.fillStyle = outside ? '#14B8A6' : '#F4F6F8';
  ctx.fill();
}
