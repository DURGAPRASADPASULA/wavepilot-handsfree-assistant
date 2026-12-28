/**
 * Webcam-Free Mock / Test Mode Simulator
 * Generates synthetic animated hand skeletons and head pose telemetry on the preview canvas
 * so every gesture, head movement, and voice command can be tested without a webcam or mic.
 */

export function generateSyntheticHand(gesture, tSec) {
  const bob = Math.sin(tSec * 2.2) * 0.015;
  const cx = gesture === 'swipe_left'
    ? 0.55 - ((tSec * 0.9) % 0.4)
    : gesture === 'swipe_right'
      ? 0.28 + ((tSec * 0.9) % 0.4)
      : 0.5;
  const cy = 0.62 + bob;

  const isOpen = gesture === 'open_palm' || gesture === 'swipe_left' || gesture === 'swipe_right';
  const isFist = gesture === 'closed_fist';
  const isPinch = gesture === 'pinch';
  const isThumb = gesture === 'thumbs_up';

  const makeFinger = (baseX, baseY, extended, curlX = 0) => {
    const ext = extended ? 1 : 0.34;
    return [
      { x: baseX, y: baseY },
      { x: baseX + curlX * 0.4, y: baseY - 0.07 * ext },
      { x: baseX + curlX * 0.7, y: baseY - 0.13 * ext },
      { x: baseX + curlX, y: baseY - 0.19 * ext }
    ];
  };

  const lm = new Array(21);
  // Wrist
  lm[0] = { x: cx, y: cy + 0.14 };
  // Thumb
  const thumbUp = isThumb ? 1.3 : isOpen ? 0.95 : 0.5;
  lm[1] = { x: cx - 0.06, y: cy + 0.08 };
  lm[2] = { x: cx - 0.10, y: cy + 0.02 };
  lm[3] = { x: cx - (isPinch ? 0.05 : 0.12), y: cy - 0.04 * thumbUp };
  lm[4] = { x: cx - (isPinch ? 0.02 : isThumb ? 0.10 : 0.15), y: cy - (isThumb ? 0.17 : isPinch ? 0.13 : 0.09 * thumbUp) };

  // Index
  const idx = makeFinger(cx - 0.045, cy, isOpen || isPinch, isPinch ? 0.02 : -0.02);
  if (isPinch) idx[3] = { x: lm[4].x + 0.008, y: lm[4].y };
  [lm[5], lm[6], lm[7], lm[8]] = idx;

  // Middle
  [lm[9], lm[10], lm[11], lm[12]] = makeFinger(cx - 0.005, cy - 0.01, isOpen || isPinch, 0);
  // Ring
  [lm[13], lm[14], lm[15], lm[16]] = makeFinger(cx + 0.035, cy, isOpen || isPinch, 0.015);
  // Pinky
  [lm[17], lm[18], lm[19], lm[20]] = makeFinger(cx + 0.072, cy + 0.02, isOpen && !isFist && !isThumb, 0.03);

  return lm;
}

export function generateSyntheticPose(headGesture, tSec) {
  switch (headGesture) {
    case 'nod':
      return { pitch: Math.sin(tSec * 6) * 18, yaw: 0, roll: 0 };
    case 'shake_left':
      return { pitch: 0, yaw: -24, roll: -4 };
    case 'shake_right':
      return { pitch: 0, yaw: 24, roll: 4 };
    case 'tilt_up':
      return { pitch: -18, yaw: 0, roll: 0 };
    case 'tilt_down':
      return { pitch: 18, yaw: 0, roll: 0 };
    default:
      return {
        pitch: Math.sin(tSec * 0.9) * 3.5,
        yaw: Math.cos(tSec * 0.7) * 4.5,
        roll: Math.sin(tSec * 0.5) * 1.5
      };
  }
}
