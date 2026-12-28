/**
 * Audio cues (Web Audio API synthesizer), haptic vibration cues (Vibration API),
 * and offline-capable Read Aloud (Web SpeechSynthesis API).
 * Zero external audio files required.
 */

let audioCtx = null;

function ensureAudioContext() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(freq, durationMs = 75, type = 'sine', volume = 0.08, endFreq = null) {
  const ctx = ensureAudioContext();
  if (!ctx) return;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    const now = ctx.currentTime;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(endFreq, now + durationMs / 1000);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationMs / 1000);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationMs / 1000 + 0.02);
  } catch {
    // Audio playback blocked or unavailable
  }
}

export function triggerFeedback(kind, { audioCues = true, haptics = true } = {}) {
  if (audioCues) {
    switch (kind) {
      case 'confirm':
      case 'select':
        playTone(620, 80, 'sine', 0.08, 840);
        break;
      case 'approve':
        playTone(523.25, 70, 'triangle', 0.08, 783.99);
        setTimeout(() => playTone(783.99, 100, 'triangle', 0.08, 1046.5), 65);
        break;
      case 'next':
        playTone(440, 60, 'sine', 0.06, 560);
        break;
      case 'prev':
      case 'back':
        playTone(480, 60, 'sine', 0.06, 360);
        break;
      case 'pause':
      case 'lock':
        playTone(320, 110, 'triangle', 0.08, 210);
        break;
      case 'calibrate':
        playTone(587.33, 60, 'sine', 0.07);
        setTimeout(() => playTone(880, 90, 'sine', 0.07), 70);
        break;
      case 'error':
        playTone(220, 130, 'sawtooth', 0.04, 160);
        break;
      default:
        playTone(520, 55, 'sine', 0.05);
        break;
    }
  }

  if (haptics) {
    const durationMs = kind === 'approve' || kind === 'calibrate'
      ? 45
      : kind === 'pause' || kind === 'lock'
        ? 75
        : kind === 'error'
          ? 120
          : 26;
    if (window.WavePilotNative && typeof window.WavePilotNative.vibrate === 'function') {
      try {
        window.WavePilotNative.vibrate(durationMs);
        return;
      } catch {
        // Fallback to web Vibration API
      }
    }
    if (typeof navigator.vibrate === 'function') {
      try {
        if (kind === 'approve' || kind === 'calibrate') {
          navigator.vibrate([22, 35, 32]);
        } else if (kind === 'pause' || kind === 'lock') {
          navigator.vibrate([45, 30, 45]);
        } else if (kind === 'error') {
          navigator.vibrate([60, 40, 60]);
        } else {
          navigator.vibrate(24);
        }
      } catch {
        // Vibration ignored if browser blocks without gesture
      }
    }
  }
}

export function speakText(text) {
  if (!text) return false;
  if (window.WavePilotNative && typeof window.WavePilotNative.speak === 'function') {
    try {
      if (window.WavePilotNative.speak(String(text))) return true;
    } catch {
      // Fallback to browser speech
    }
  }
  if (!('speechSynthesis' in window)) return false;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = 1.0;
    utter.pitch = 1.0;
    utter.lang = navigator.language || 'en-US';
    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    return false;
  }
}

export function stopSpeaking() {
  if (window.WavePilotNative && typeof window.WavePilotNative.stopSpeaking === 'function') {
    try {
      window.WavePilotNative.stopSpeaking();
    } catch {
      // Ignore
    }
  }
  if ('speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore
    }
  }
}
