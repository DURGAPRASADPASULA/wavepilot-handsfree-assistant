/**
 * WavePilot Main Application Controller
 * Orchestrates Service Worker, IndexedDB persistence, Online/Offline switching,
 * local MediaPipe Hand/Head tracking, Hybrid Voice Engine, Mock Simulator, and UI.
 */
import {
  AVAILABLE_ACTIONS,
  HAND_GESTURES,
  HEAD_GESTURES,
  DEFAULT_SETTINGS,
  DEFAULT_HAND_MAPPINGS,
  DEFAULT_HEAD_MAPPINGS,
  DEFAULT_VOICE_MAPPINGS,
  DEMO_DECK_CARDS,
  DEMO_TRACKS,
  DEFAULT_NOTES
} from './config/defaults.js';
import {
  readSettingsFast,
  kvGet,
  kvSet,
  getAllNotes,
  saveNote,
  deleteNote,
  getAllVoiceProfiles,
  saveVoiceProfile,
  deleteVoiceProfile,
  getStorageSummary,
  exportAllData
} from './storage/db.js';
import { triggerFeedback, speakText, stopSpeaking } from './utils/feedback.js';
import { executeMappedAction, getActionLabel, getActionIcon } from './engine/actions.js';
import { LocalHandTracker, drawHandSkeleton } from './engine/handTracker.js';
import { LocalHeadTracker, drawHeadOverlay, drawPoseGauge } from './engine/headTracker.js';
import { HybridVoiceEngine } from './engine/voiceEngine.js';
import { generateSyntheticHand, generateSyntheticPose } from './engine/mockController.js';
import { planGoal, executePlan } from './engine/agentEngine.js';

const $ = (id) => document.getElementById(id);

const state = {
  settings: { ...DEFAULT_SETTINGS, ...(readSettingsFast() || {}) },
  handMappings: { ...DEFAULT_HAND_MAPPINGS },
  headMappings: { ...DEFAULT_HEAD_MAPPINGS },
  voiceMappings: [...DEFAULT_VOICE_MAPPINGS],
  notes: [...DEFAULT_NOTES],
  voiceProfiles: [],
  activeTab: 'controller',
  activeDeck: 'cards',
  cardIndex: 0,
  approvedCards: new Set(),
  trackIndex: 0,
  mediaPlaying: false,
  mediaElapsedSec: 28,
  mediaTimer: null,
  zoomLevel: 1.0,
  appVolume: 65,
  isPausedAll: false,
  isLocked: false,
  cameraRunning: false,
  cameraStream: null,
  rafId: null,
  lastFrameAt: 0,
  fpsWindow: [],
  currentPose: { pitch: 0, yaw: 0, roll: 0 },
  mockHandGesture: 'open_palm',
  mockHeadGesture: 'neutral',
  mockGestureUntil: 0,
  lastHighlightGesture: null,
  deferredInstallPrompt: null,
  swRegistration: null
};

const handTracker = new LocalHandTracker();
const headTracker = new LocalHeadTracker();
const voiceEngine = new HybridVoiceEngine({
  onCommand: handleVoiceCommand,
  onTranscript: handleTranscript,
  onEngineChange: handleVoiceEngineChange,
  onLevel: handleMicLevel,
  onError: (msg) => showNotice(msg)
});

// Synthesized media demo oscillator (works 100% offline with zero audio files)
let mediaAudioCtx = null;
let mediaOsc = null;
let mediaGain = null;

function effectiveOnline() {
  return navigator.onLine && !state.settings.simulateOffline;
}

function showNotice(msg, ms = 6000) {
  const el = $('sensor-notice');
  if (!el) return;
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showNotice._t);
  if (ms > 0) {
    showNotice._t = setTimeout(() => el.classList.add('hidden'), ms);
  }
}

function formatBytes(bytes) {
  if (bytes == null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function saveSettings() {
  kvSet('settings', state.settings);
}

/* =========================================================================
 * Feedback & Action Handlers
 * ========================================================================= */
function flashCooldownBar(ms) {
  const bar = $('cooldown-bar');
  if (!bar) return;
  bar.style.transition = 'none';
  bar.style.width = '100%';
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      bar.style.transition = `width ${ms}ms linear`;
      bar.style.width = '0%';
    });
  });
}

function showCommandFeedback({ title, sub, source, icon = '◎', pulse = true }) {
  $('feedback-title').textContent = title;
  $('feedback-sub').textContent = sub;
  $('feedback-source').textContent = source;
  $('feedback-icon').textContent = icon;
  const strip = document.querySelector('.feedback-strip');
  if (strip && pulse) {
    strip.classList.add('pulse');
    clearTimeout(showCommandFeedback._t);
    showCommandFeedback._t = setTimeout(() => strip.classList.remove('pulse'), 450);
  }
  flashCooldownBar(state.settings.cooldownMs);
}

function getActionHandlers() {
  return {
    scroll_up: () => {
      window.scrollBy({ top: -260, behavior: 'smooth' });
      triggerFeedback('prev', state.settings);
    },
    scroll_down: () => {
      window.scrollBy({ top: 260, behavior: 'smooth' });
      triggerFeedback('next', state.settings);
    },
    next_item: () => {
      if (state.activeDeck === 'media') {
        state.trackIndex = (state.trackIndex + 1) % DEMO_TRACKS.length;
        state.mediaElapsedSec = 0;
        renderMedia();
      } else {
        state.cardIndex = (state.cardIndex + 1) % DEMO_DECK_CARDS.length;
        renderCard(true);
      }
      triggerFeedback('next', state.settings);
    },
    prev_item: () => {
      if (state.activeDeck === 'media') {
        state.trackIndex = (state.trackIndex - 1 + DEMO_TRACKS.length) % DEMO_TRACKS.length;
        state.mediaElapsedSec = 0;
        renderMedia();
      } else {
        state.cardIndex = (state.cardIndex - 1 + DEMO_DECK_CARDS.length) % DEMO_DECK_CARDS.length;
        renderCard(true);
      }
      triggerFeedback('prev', state.settings);
    },
    select: () => {
      if (state.activeDeck === 'media') {
        toggleMediaPlayback();
      } else {
        renderCard(true);
      }
      triggerFeedback('select', state.settings);
    },
    pause_toggle: () => {
      if (state.activeDeck === 'media') {
        toggleMediaPlayback();
      } else {
        toggleEmergencyPause();
      }
    },
    lock_toggle: () => {
      state.isLocked = !state.isLocked;
      $('sensor-lock-badge').classList.toggle('hidden', !state.isLocked);
      triggerFeedback('lock', state.settings);
    },
    approve: () => {
      if (state.activeDeck === 'notes' && state.notes[0]) {
        state.notes[0].approved = !state.notes[0].approved;
        saveNote(state.notes[0]);
        renderNotes();
      } else {
        const card = DEMO_DECK_CARDS[state.cardIndex];
        state.approvedCards.add(card.id);
        renderCard(true);
      }
      triggerFeedback('approve', state.settings);
    },
    dismiss_back: () => {
      stopSpeaking();
      if (state.activeTab !== 'controller') {
        switchTab('controller');
      } else if (state.activeDeck !== 'cards') {
        switchDeck('cards');
      } else {
        state.cardIndex = Math.max(0, state.cardIndex - 1);
        renderCard(true);
      }
      triggerFeedback('back', state.settings);
    },
    read_aloud: () => {
      const card = DEMO_DECK_CARDS[state.cardIndex];
      const text =
        state.activeDeck === 'notes' && state.notes[0]
          ? state.notes[0].text
          : `${card.title}. ${card.body}`;
      const ok = speakText(text);
      if (!ok) showNotice('Read aloud is not available on this device.');
      triggerFeedback('select', state.settings);
    },
    calibrate: () => {
      calibrateHeadPose();
    },
    zoom_in: () => adjustZoom(0.2),
    zoom_out: () => adjustZoom(-0.2),
    volume_on: () => setNativeVolume('on'),
    volume_up: () => setNativeVolume('up'),
    volume_down: () => setNativeVolume('down'),
    volume_mute: () => setNativeVolume('mute'),
    take_screenshot: () => captureScreenshot(),
    take_photo: () => capturePhotoShot(),
    open_camera: () => launchAppByName('Camera'),
    global_home: () => {
      if (nativeBridge()?.globalHome) {
        const ok = nativeBridge().globalHome();
        if (!ok) showNotice('Enable WavePilot in Accessibility settings for Home control.');
      } else {
        showNotice('Home control is available in the installed phone app.');
      }
      triggerFeedback('back', state.settings);
    }
  };
}

function nativeBridge() {
  return window.WavePilotNative || null;
}

function updateZoomUI() {
  const pct = Math.round(state.zoomLevel * 100);
  const badge = $('zoom-badge');
  if (badge) badge.textContent = `${pct}%`;
  const card = $('active-card');
  if (card) card.style.fontSize = `${state.zoomLevel}rem`;
  const canvas = $('overlay-canvas');
  const video = $('camera-video');
  if (video && state.cameraRunning) {
    const mirror = state.settings.mirrorCamera ? -1 : 1;
    video.style.transform = `scaleX(${mirror * state.zoomLevel}) scaleY(${state.zoomLevel})`;
  }
  if (canvas && state.settings.mockMode) {
    canvas.style.transform = `scale(${state.zoomLevel})`;
  }
}

function adjustZoom(delta) {
  const bridge = nativeBridge();
  if (bridge?.isAccessibilityEnabled?.()) {
    const ok = delta > 0 ? bridge.zoomIn() : bridge.zoomOut();
    if (ok) {
      state.zoomLevel = Math.max(0.75, Math.min(2.0, Number((state.zoomLevel + delta).toFixed(2))));
      updateZoomUI();
      triggerFeedback(delta > 0 ? 'next' : 'prev', state.settings);
      return;
    }
  }
  state.zoomLevel = Math.max(0.75, Math.min(2.0, Number((state.zoomLevel + delta).toFixed(2))));
  updateZoomUI();
  triggerFeedback(delta > 0 ? 'next' : 'prev', state.settings);
  if (bridge && !bridge.isAccessibilityEnabled?.()) {
    showNotice('Zoom applied here. Tap "Enable Phone Control" to zoom other apps too.', 4500);
  }
}

function updateVolumeBadge() {
  const badge = $('volume-badge');
  if (!badge) return;
  const bridge = nativeBridge();
  if (bridge?.getVolumePercent) {
    const pct = bridge.getVolumePercent();
    if (pct >= 0) state.appVolume = pct;
  }
  badge.textContent = `Vol ${state.appVolume}%`;
}

function setNativeVolume(mode) {
  const bridge = nativeBridge();
  if (bridge) {
    let pct = -1;
    if (mode === 'on' && bridge.volumeOn) pct = bridge.volumeOn();
    else if (mode === 'up' && bridge.volumeUp) pct = bridge.volumeUp();
    else if (mode === 'down' && bridge.volumeDown) pct = bridge.volumeDown();
    else if (mode === 'mute' && bridge.volumeMuteToggle) pct = bridge.volumeMuteToggle();
    if (pct >= 0) state.appVolume = pct;
  } else {
    if (mode === 'on') state.appVolume = Math.max(60, state.appVolume || 60);
    else if (mode === 'up') state.appVolume = Math.min(100, state.appVolume + 15);
    else if (mode === 'down') state.appVolume = Math.max(0, state.appVolume - 15);
    else if (mode === 'mute') state.appVolume = state.appVolume > 0 ? 0 : 60;
    showNotice(`Volume set to ${state.appVolume}%.`, 3000);
  }
  updateVolumeBadge();
  triggerFeedback(mode === 'mute' ? 'pause' : 'confirm', state.settings);
}

function captureScreenshot() {
  const bridge = nativeBridge();
  if (bridge?.takeScreenshot) {
    const ok = bridge.takeScreenshot();
    if (!ok) {
      showNotice('Enable WavePilot in Accessibility settings to take screenshots.', 5000);
    } else {
      triggerFeedback('approve', state.settings);
    }
    return;
  }
  captureCanvasSnapshot('Screen preview saved');
}

function capturePhotoShot() {
  const bridge = nativeBridge();
  if (bridge?.openCameraForShot && !state.cameraRunning) {
    const ok = bridge.openCameraForShot();
    if (ok) {
      triggerFeedback('approve', state.settings);
      return;
    }
  }
  captureCanvasSnapshot('Shot captured from preview canvas');
}

function captureCanvasSnapshot(labelText) {
  try {
    const video = $('camera-video');
    const overlay = $('overlay-canvas');
    const snap = document.createElement('canvas');
    snap.width = 640;
    snap.height = 480;
    const ctx = snap.getContext('2d');
    ctx.fillStyle = '#0B0E11';
    ctx.fillRect(0, 0, snap.width, snap.height);
    if (state.cameraRunning && video && video.readyState >= 2) {
      ctx.save();
      if (state.settings.mirrorCamera) {
        ctx.translate(snap.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(video, 0, 0, snap.width, snap.height);
      ctx.restore();
    }
    if (overlay && overlay.width > 0 && overlay.height > 0) {
      ctx.drawImage(overlay, 0, 0, snap.width, snap.height);
    } else {
      ctx.fillStyle = '#F4F6F8';
      ctx.font = 'bold 28px sans-serif';
      ctx.fillText('WavePilot Shot', 36, 80);
      ctx.fillStyle = '#14B8A6';
      ctx.font = '18px sans-serif';
      ctx.fillText(new Date().toLocaleString(), 36, 118);
    }
    const dataUrl = snap.toDataURL('image/png');
    $('shot-preview-img').src = dataUrl;
    $('shot-download-link').href = dataUrl;
    $('shot-preview-label').textContent = `${labelText} · ${new Date().toLocaleTimeString()}`;
    $('shot-preview-wrap').classList.remove('hidden');
    triggerFeedback('approve', state.settings);
  } catch {
    showNotice('Could not capture snapshot.');
  }
}

function launchAppByName(name) {
  const clean = String(name || '').trim();
  if (!clean) return false;
  const bridge = nativeBridge();
  if (bridge?.openApp) {
    const launched = bridge.openApp(clean);
    if (launched) {
      showNotice(`Opening ${launched}…`, 3000);
      triggerFeedback('confirm', state.settings);
      return true;
    }
    showNotice(`App "${clean}" not found on this phone.`, 4500);
    triggerFeedback('error', state.settings);
    return false;
  }
  showNotice(`Opening "${clean}" works in the installed phone app.`, 4000);
  triggerFeedback('confirm', state.settings);
  return true;
}

function syncNativeCapabilitiesUI() {
  const bridge = nativeBridge();
  const btn = $('btn-accessibility-setup');
  if (btn) {
    if (bridge?.isAccessibilityEnabled) {
      const enabled = bridge.isAccessibilityEnabled();
      btn.classList.remove('hidden');
      btn.textContent = enabled ? 'OS Control On' : 'Enable OS Control';
      btn.classList.toggle('active-toggle', !enabled);
    } else {
      btn.classList.add('hidden');
    }
  }
  if (bridge?.getInstalledAppsJson) {
    try {
      const apps = JSON.parse(bridge.getInstalledAppsJson());
      const dl = $('installed-apps-datalist');
      if (dl && Array.isArray(apps) && apps.length) {
        const labels = [...new Set(apps.map((a) => a.label).filter(Boolean))].sort();
        dl.innerHTML = labels.map((l) => `<option value="${escapeHtml(l)}"></option>`).join('');
      }
    } catch {
      // Keep default app suggestions
    }
  }
  updateVolumeBadge();
  updateZoomUI();
}

function dispatchTrigger({ gestureId, label, actionId, source, confidence = 0.9, payload = null }) {
  if (state.isPausedAll) return;
  // When locked, only lock_toggle & calibrate are permitted so accidental gestures are ignored
  if (state.isLocked && actionId !== 'lock_toggle' && actionId !== 'calibrate') {
    showCommandFeedback({
      title: `Locked — ignored "${label}"`,
      sub: 'Use Closed Fist or Unlock to resume actions',
      source,
      icon: '🔒'
    });
    return;
  }
  const handlers = getActionHandlers();
  if (actionId === 'open_app' && payload) {
    handlers.open_app = () => launchAppByName(payload);
  }
  const executed = executeMappedAction(actionId, handlers);
  const actionText = actionId === 'open_app' ? `Open ${payload || 'App'}` : getActionLabel(actionId);
  showCommandFeedback({
    title: `${label} → ${executed ? actionText : 'Unmapped'}`,
    sub: `Confidence ${Math.round(confidence * 100)}% · Cooldown ${state.settings.cooldownMs}ms`,
    source,
    icon: actionId === 'open_app' ? '↗' : getActionIcon(actionId)
  });

  if (gestureId) {
    state.lastHighlightGesture = gestureId;
    highlightRefCard(gestureId);
    $('hud-gesture').textContent = label;
    $('hud-confidence').textContent = `${Math.round(confidence * 100)}%`;
  }
}

function highlightRefCard(gestureId) {
  document.querySelectorAll('.ref-item').forEach((el) => {
    el.classList.toggle('active', el.dataset.gesture === gestureId);
  });
  clearTimeout(highlightRefCard._t);
  highlightRefCard._t = setTimeout(() => {
    document.querySelectorAll('.ref-item.active').forEach((el) => el.classList.remove('active'));
  }, 650);
}

/* =========================================================================
 * Voice Callbacks
 * ========================================================================= */
function handleVoiceCommand({ action, phrase, payload, confidence, source }) {
  dispatchTrigger({
    label: `"${phrase}"`,
    actionId: action,
    payload: payload || null,
    source: source === 'online-speech' ? 'Voice · Online' : 'Voice · Offline',
    confidence
  });
}

function handleTranscript(text, { isFinal, source }) {
  const el = $('live-transcript');
  el.textContent = isFinal ? text : `${text} …`;
  const tag = $('voice-engine-tag');
  tag.textContent = source === 'online-speech' ? 'Online Voice' : 'Offline Voice';
  tag.classList.toggle('offline', source !== 'online-speech');
}

function handleVoiceEngineChange(mode, { voskPresent } = {}) {
  const tag = $('voice-engine-tag');
  if (mode === 'online-speech') {
    tag.textContent = 'Online Speech';
    tag.classList.remove('offline');
    $('live-transcript').textContent = 'Listening online…';
  } else if (mode === 'offline-vosk') {
    tag.textContent = 'Offline Voice';
    tag.classList.add('offline');
    $('live-transcript').textContent = 'Listening offline…';
  } else if (mode === 'offline-acoustic') {
    tag.textContent = 'Offline Voice';
    tag.classList.add('offline');
    $('live-transcript').textContent = 'Listening offline…';
  } else {
    tag.textContent = effectiveOnline() ? 'Auto · Online' : 'Auto · Offline';
    tag.classList.toggle('offline', !effectiveOnline());
    $('live-transcript').textContent = 'Listening paused';
  }
}

function handleMicLevel(level) {
  const bar = $('mic-meter-bar');
  if (bar) {
    bar.style.width = `${Math.min(100, Math.round(level * 260))}%`;
  }
}

/* =========================================================================
 * Camera & Loop (with Battery-Saver FPS Throttling)
 * ========================================================================= */
async function startCamera() {
  if (state.isPausedAll) toggleEmergencyPause();
  state.settings.mockMode = false;
  saveSettings();
  $('mock-pad').classList.add('hidden');
  $('btn-mock-toggle').classList.remove('active-toggle');
  $('btn-mock-toggle').textContent = 'Demo Mode';

  if (!navigator.mediaDevices?.getUserMedia) {
    showNotice('Camera is unavailable here. Switching to Demo Mode.');
    startMockMode();
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false
    });
    const video = $('camera-video');
    video.srcObject = stream;
    video.classList.toggle('mirrored', state.settings.mirrorCamera);
    await video.play();

    state.cameraStream = stream;
    state.cameraRunning = true;
    $('camera-empty').classList.add('hidden');
    $('camera-hud').classList.remove('hidden');
    $('btn-camera-toggle').textContent = 'Stop Camera';
    $('btn-camera-toggle').classList.add('active-toggle');

    // Attempt loading local MediaPipe models (.task + WASM)
    let noticeParts = [];
    if (state.settings.handEnabled) {
      const hRes = await handTracker.init({ minConfidence: state.settings.confidenceThreshold });
      $('hand-model-status').textContent = hRes.ok
        ? 'Ready — running on your device.'
        : hRes.error;
      if (!hRes.ok) noticeParts.push('Hand tracking');
    }
    if (state.settings.headEnabled) {
      const fRes = await headTracker.init({ minConfidence: state.settings.confidenceThreshold });
      $('head-model-status').textContent = fRes.ok
        ? 'Ready — running on your device.'
        : fRes.error;
      if (!fRes.ok) noticeParts.push('Head tracking');
    }
    if (noticeParts.length) {
      showNotice(`${noticeParts.join(' & ')} pack not installed yet. Try Demo Mode in the meantime.`, 7000);
    } else {
      showNotice('');
    }

    startLoop();
  } catch (err) {
    showNotice('Camera unavailable. You can still use Demo Mode.');
  }
}

function stopCamera() {
  state.cameraRunning = false;
  if (state.cameraStream) {
    state.cameraStream.getTracks().forEach((t) => t.stop());
    state.cameraStream = null;
  }
  const video = $('camera-video');
  if (video) video.srcObject = null;
  $('btn-camera-toggle').textContent = 'Start Camera';
  $('btn-camera-toggle').classList.remove('active-toggle');
  if (!state.settings.mockMode) {
    stopLoop();
    $('camera-empty').classList.remove('hidden');
    $('camera-hud').classList.add('hidden');
    $('sensor-fps-badge').textContent = '0 FPS';
  }
}

function startMockMode() {
  if (state.isPausedAll) toggleEmergencyPause();
  stopCamera();
  state.settings.mockMode = true;
  saveSettings();
  $('camera-empty').classList.add('hidden');
  $('camera-hud').classList.remove('hidden');
  $('mock-pad').classList.remove('hidden');
  $('btn-mock-toggle').textContent = 'Exit Demo';
  $('btn-mock-toggle').classList.add('active-toggle');
  $('hud-gesture').textContent = 'Demo Ready';
  $('hud-confidence').textContent = 'DEMO';
  showNotice('Demo Mode active — try gestures, head movements, and voice commands.', 5000);
  startLoop();
}

function stopMockMode() {
  state.settings.mockMode = false;
  saveSettings();
  $('mock-pad').classList.add('hidden');
  $('btn-mock-toggle').textContent = 'Demo Mode';
  $('btn-mock-toggle').classList.remove('active-toggle');
  if (!state.cameraRunning) {
    stopLoop();
    $('camera-empty').classList.remove('hidden');
    $('camera-hud').classList.add('hidden');
    $('sensor-fps-badge').textContent = '0 FPS';
  }
}

function startLoop() {
  stopLoop();
  state.lastFrameAt = 0;
  const tick = (now) => {
    if (state.isPausedAll || (!state.cameraRunning && !state.settings.mockMode)) return;
    state.rafId = requestAnimationFrame(tick);

    const minDelta = 1000 / Math.max(1, state.settings.fpsTarget || 15);
    if (now - state.lastFrameAt < minDelta) return;
    const frameDelta = now - (state.lastFrameAt || now);
    state.lastFrameAt = now;

    if (frameDelta > 0) {
      state.fpsWindow.push(1000 / frameDelta);
      if (state.fpsWindow.length > 10) state.fpsWindow.shift();
      const fps = Math.round(state.fpsWindow.reduce((a, b) => a + b, 0) / state.fpsWindow.length);
      $('sensor-fps-badge').textContent = `${fps} FPS`;
    }

    renderVisionFrame(now);
  };
  state.rafId = requestAnimationFrame(tick);
}

function stopLoop() {
  if (state.rafId !== null) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
}

function renderVisionFrame(nowMs) {
  const canvas = $('overlay-canvas');
  const video = $('camera-video');
  const stage = canvas.parentElement;
  const w = Math.max(320, Math.round(stage.clientWidth || 320));
  const h = Math.max(240, Math.round(stage.clientHeight || 240));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  if (state.settings.mockMode) {
    const tSec = nowMs / 1000;
    const activeHand = nowMs < state.mockGestureUntil ? state.mockHandGesture : 'open_palm';
    const activeHead = nowMs < state.mockGestureUntil ? state.mockHeadGesture : 'neutral';
    // Subtle dark vignette backdrop for synthetic preview
    ctx.fillStyle = '#0B0E11';
    ctx.fillRect(0, 0, w, h);
    const lm = generateSyntheticHand(activeHand, tSec);
    if (state.settings.showSkeleton && state.settings.handEnabled) {
      drawHandSkeleton(ctx, lm, w, h, { mirrored: false, activeGesture: nowMs < state.mockGestureUntil ? activeHand : null });
    }
    const pose = generateSyntheticPose(activeHead, tSec);
    state.currentPose = pose;
    if (state.settings.headEnabled) {
      drawHeadOverlay(ctx, pose, w, h, state.settings.deadZoneDeg);
    }
    updatePoseUI(pose);
    return;
  }

  // Real local MediaPipe Vision tracking
  if (state.settings.handEnabled && handTracker.ready) {
    const handRes = handTracker.detect(video, nowMs, {
      confidenceThreshold: state.settings.confidenceThreshold,
      cooldownMs: state.settings.cooldownMs,
      mirrored: state.settings.mirrorCamera
    });
    if (state.settings.showSkeleton && handRes.landmarks) {
      drawHandSkeleton(ctx, handRes.landmarks, w, h, {
        mirrored: state.settings.mirrorCamera,
        activeGesture: handRes.gesture
      });
    }
    if (handRes.gesture) {
      const meta = HAND_GESTURES.find((g) => g.id === handRes.gesture);
      dispatchTrigger({
        gestureId: handRes.gesture,
        label: meta ? meta.label : handRes.gesture,
        actionId: state.handMappings[handRes.gesture] || 'none',
        source: 'Hand · Local',
        confidence: handRes.confidence
      });
    }
  }

  if (state.settings.headEnabled && headTracker.ready) {
    const headRes = headTracker.detect(video, nowMs, {
      calibration: state.settings.calibration,
      deadZoneDeg: state.settings.deadZoneDeg,
      sensitivity: state.settings.headSensitivity,
      cooldownMs: state.settings.cooldownMs,
      mirrored: state.settings.mirrorCamera
    });
    state.currentPose = headRes.pose;
    drawHeadOverlay(ctx, headRes.pose, w, h, state.settings.deadZoneDeg);
    updatePoseUI(headRes.pose);
    if (headRes.gesture) {
      const meta = HEAD_GESTURES.find((g) => g.id === headRes.gesture);
      dispatchTrigger({
        gestureId: headRes.gesture,
        label: meta ? meta.label : headRes.gesture,
        actionId: state.headMappings[headRes.gesture] || 'none',
        source: 'Head · Local',
        confidence: headRes.confidence
      });
    }
  }
}

function updatePoseUI(pose) {
  $('readout-pitch').textContent = `${pose.pitch.toFixed(1)}°`;
  $('readout-yaw').textContent = `${pose.yaw.toFixed(1)}°`;
  $('readout-roll').textContent = `${pose.roll.toFixed(1)}°`;
  if (state.activeTab === 'sensors') {
    drawPoseGauge($('pose-gauge'), pose, state.settings.deadZoneDeg);
  }
}

function calibrateHeadPose() {
  if (headTracker.ready) {
    state.settings.calibration = headTracker.getCalibrationOffset();
  } else {
    state.settings.calibration = {
      pitch: Number(state.currentPose.pitch.toFixed(1)),
      yaw: Number(state.currentPose.yaw.toFixed(1)),
      roll: Number(state.currentPose.roll.toFixed(1)),
      calibratedAt: new Date().toISOString()
    };
  }
  saveSettings();
  updateCalibrationLabel();
  triggerFeedback('calibrate', state.settings);
  showCommandFeedback({
    title: 'Head Pose Calibrated',
    sub: `Zero offset: pitch ${state.settings.calibration.pitch}°, yaw ${state.settings.calibration.yaw}°`,
    source: 'Calibration',
    icon: '◎'
  });
}

function updateCalibrationLabel() {
  const c = state.settings.calibration;
  $('calibration-time').textContent = c?.calibratedAt
    ? `Calibrated (pitch ${c.pitch}°, yaw ${c.yaw}°)`
    : 'Not calibrated yet';
}

/* =========================================================================
 * Emergency Pause All Sensors
 * ========================================================================= */
function toggleEmergencyPause() {
  state.isPausedAll = !state.isPausedAll;
  const btn = $('btn-emergency-pause');
  btn.classList.toggle('paused', state.isPausedAll);
  btn.setAttribute('aria-pressed', String(state.isPausedAll));
  btn.textContent = state.isPausedAll ? 'Resume' : 'Pause All';

  if (state.isPausedAll) {
    stopCamera();
    stopLoop();
    state.fpsWindow = [];
    $('sensor-fps-badge').textContent = '0 FPS';
    voiceEngine.stop();
    stopSpeaking();
    $('btn-voice-toggle').textContent = 'Start Voice';
    $('btn-voice-toggle').classList.remove('active-toggle');
    triggerFeedback('pause', state.settings);
    showCommandFeedback({
      title: 'All Sensors Paused',
      sub: 'Camera, microphone, and gesture loop halted safely.',
      source: 'Safety',
      icon: '⏸',
      pulse: false
    });
  } else {
    triggerFeedback('confirm', state.settings);
    if (state.settings.mockMode) startMockMode();
    if (state.settings.voiceEnabled) {
      voiceEngine.start();
      $('btn-voice-toggle').textContent = 'Stop Voice';
      $('btn-voice-toggle').classList.add('active-toggle');
    }
    showCommandFeedback({
      title: 'Sensors Resumed',
      sub: 'Ready for hands-free control.',
      source: 'System',
      icon: '▶'
    });
  }
}

/* =========================================================================
 * Interactive Demo Decks (Cards, Media, Notes)
 * ========================================================================= */
function switchDeck(deckName) {
  state.activeDeck = deckName;
  document.querySelectorAll('.deck-tab').forEach((btn) => {
    const active = btn.dataset.deck === deckName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.deck-view').forEach((el) => {
    el.classList.toggle('active', el.id === `deck-${deckName}`);
  });
}

function renderCard(flash = false) {
  const card = DEMO_DECK_CARDS[state.cardIndex];
  $('card-category').textContent = card.category;
  $('card-title').textContent = card.title;
  $('card-body').textContent = card.body;
  $('card-meta').textContent = `Card ${state.cardIndex + 1} of ${DEMO_DECK_CARDS.length}`;
  $('card-approved-badge').classList.toggle('hidden', !state.approvedCards.has(card.id));

  const dots = $('card-dots');
  dots.innerHTML = DEMO_DECK_CARDS.map(
    (_, idx) => `<span class="reader-dot${idx === state.cardIndex ? ' active' : ''}"></span>`
  ).join('');

  if (flash) {
    const el = $('active-card');
    el.classList.add('flash');
    clearTimeout(renderCard._t);
    renderCard._t = setTimeout(() => el.classList.remove('flash'), 260);
  }
}

function startMediaSynth(freq) {
  stopMediaSynth();
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    mediaAudioCtx = mediaAudioCtx || new Ctx();
    if (mediaAudioCtx.state === 'suspended') mediaAudioCtx.resume().catch(() => {});
    mediaOsc = mediaAudioCtx.createOscillator();
    mediaGain = mediaAudioCtx.createGain();
    mediaOsc.type = 'sine';
    mediaOsc.frequency.value = freq;
    mediaGain.gain.value = 0.025;
    mediaOsc.connect(mediaGain);
    mediaGain.connect(mediaAudioCtx.destination);
    mediaOsc.start();
  } catch {
    // Ignore audio context errors
  }
}

function stopMediaSynth() {
  if (mediaOsc) {
    try { mediaOsc.stop(); } catch {}
    mediaOsc = null;
  }
}

function toggleMediaPlayback() {
  state.mediaPlaying = !state.mediaPlaying;
  const track = DEMO_TRACKS[state.trackIndex];
  if (state.mediaPlaying) {
    startMediaSynth(track.freq);
    state.mediaTimer = setInterval(() => {
      state.mediaElapsedSec += 1;
      if (state.mediaElapsedSec >= track.durationSec) {
        state.trackIndex = (state.trackIndex + 1) % DEMO_TRACKS.length;
        state.mediaElapsedSec = 0;
        startMediaSynth(DEMO_TRACKS[state.trackIndex].freq);
      }
      renderMedia();
    }, 1000);
  } else {
    clearInterval(state.mediaTimer);
    stopMediaSynth();
  }
  renderMedia();
}

function renderMedia() {
  const track = DEMO_TRACKS[state.trackIndex];
  $('media-title').textContent = track.title;
  $('media-artist').textContent = track.artist;
  $('media-duration').textContent = formatTime(track.durationSec);
  $('media-elapsed').textContent = formatTime(state.mediaElapsedSec);
  const pct = Math.min(100, (state.mediaElapsedSec / track.durationSec) * 100);
  $('media-progress-bar').style.width = `${pct}%`;
  $('btn-media-toggle').textContent = state.mediaPlaying ? 'Pause' : 'Play';
}

function renderNotes() {
  const ul = $('notes-list');
  if (!state.notes.length) {
    ul.innerHTML = '<li class="muted small">No notes yet. Add one above.</li>';
    return;
  }
  ul.innerHTML = state.notes
    .map(
      (n) => `
      <li class="note-item${n.approved ? ' approved' : ''}">
        <span class="note-text">${escapeHtml(n.text)}</span>
        <button type="button" class="chip-btn" data-approve-note="${escapeAttr(n.id)}">${n.approved ? 'Approved' : 'Approve'}</button>
        <button type="button" class="chip-btn" data-del-note="${escapeAttr(n.id)}">Del</button>
      </li>`
    )
    .join('');

  ul.querySelectorAll('[data-approve-note]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = state.notes.find((x) => x.id === btn.dataset.approveNote);
      if (!target) return;
      target.approved = !target.approved;
      saveNote(target);
      renderNotes();
      triggerFeedback('approve', state.settings);
    });
  });
  ul.querySelectorAll('[data-del-note]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.delNote;
      state.notes = state.notes.filter((x) => x.id !== id);
      await deleteNote(id);
      renderNotes();
      refreshOfflineStatus();
    });
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) {
  return String(s).replace(/[^a-zA-Z0-9_-]/g, '');
}

/* =========================================================================
 * UI Rendering & Navigation
 * ========================================================================= */
function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll('.tab-view').forEach((v) => v.classList.toggle('active', v.id === `view-${tabName}`));
  document.querySelectorAll('.nav-btn').forEach((b) => {
    const active = b.dataset.tab === tabName;
    b.classList.toggle('active', active);
    if (active) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  if (tabName === 'sensors') {
    drawPoseGauge($('pose-gauge'), state.currentPose, state.settings.deadZoneDeg);
  }
  if (tabName === 'offline') {
    refreshOfflineStatus();
  }
}

function renderActionOptions(selected) {
  return AVAILABLE_ACTIONS.map(
    (a) => `<option value="${a.id}"${a.id === selected ? ' selected' : ''}>${a.label}</option>`
  ).join('');
}

function renderMappings() {
  const handEl = $('hand-mapping-list');
  handEl.innerHTML = HAND_GESTURES.map(
    (g) => `
    <div class="mapping-row">
      <div class="m-label">${g.label}<small>${g.hint}</small></div>
      <select data-hand-map="${g.id}">${renderActionOptions(state.handMappings[g.id] || 'none')}</select>
    </div>`
  ).join('');
  handEl.querySelectorAll('select').forEach((sel) => {
    sel.addEventListener('change', () => {
      state.handMappings[sel.dataset.handMap] = sel.value;
      kvSet('handMappings', state.handMappings);
      renderRefGrid();
    });
  });

  const headEl = $('head-mapping-list');
  headEl.innerHTML = HEAD_GESTURES.map(
    (g) => `
    <div class="mapping-row">
      <div class="m-label">${g.label}<small>${g.hint}</small></div>
      <select data-head-map="${g.id}">${renderActionOptions(state.headMappings[g.id] || 'none')}</select>
    </div>`
  ).join('');
  headEl.querySelectorAll('select').forEach((sel) => {
    sel.addEventListener('change', () => {
      state.headMappings[sel.dataset.headMap] = sel.value;
      kvSet('headMappings', state.headMappings);
    });
  });

  const voiceEl = $('voice-mapping-list');
  voiceEl.innerHTML = state.voiceMappings
    .map(
      (m) => `
      <div class="mapping-row">
        <div class="m-label">"${escapeHtml(m.phrase)}"<small>${getActionLabel(m.action)}</small></div>
        <button type="button" class="chip-btn" data-del-voice="${escapeAttr(m.id)}">Remove</button>
      </div>`
    )
    .join('');
  voiceEl.querySelectorAll('[data-del-voice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.voiceMappings = state.voiceMappings.filter((m) => m.id !== btn.dataset.delVoice);
      kvSet('voiceMappings', state.voiceMappings);
      voiceEngine.configure({ mappings: state.voiceMappings });
      renderMappings();
    });
  });

  $('new-phrase-action').innerHTML = renderActionOptions('next_item');
  $('train-action-select').innerHTML = renderActionOptions('next_item');
}

function renderRefGrid() {
  $('hand-ref-grid').innerHTML = HAND_GESTURES.map(
    (g) => `
    <div class="ref-item" data-gesture="${g.id}">
      <strong>${g.label}</strong>
      <span>${getActionLabel(state.handMappings[g.id])}</span>
    </div>`
  ).join('');
}

function renderSimButtons() {
  $('sim-hand-buttons').innerHTML = HAND_GESTURES.map(
    (g) => `<button type="button" class="sim-btn" data-sim-hand="${g.id}">${g.label}</button>`
  ).join('');
  $('sim-hand-buttons').querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.simHand;
      const meta = HAND_GESTURES.find((g) => g.id === id);
      state.mockHandGesture = id;
      state.mockGestureUntil = performance.now() + 1400;
      dispatchTrigger({
        gestureId: id,
        label: meta.label,
        actionId: state.handMappings[id] || 'none',
        source: 'Demo · Hand',
        confidence: 0.94
      });
    });
  });

  $('sim-head-buttons').innerHTML = HEAD_GESTURES.map(
    (g) => `<button type="button" class="sim-btn" data-sim-head="${g.id}">${g.label}</button>`
  ).join('');
  $('sim-head-buttons').querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.simHead;
      const meta = HEAD_GESTURES.find((g) => g.id === id);
      state.mockHeadGesture = id;
      state.mockGestureUntil = performance.now() + 1400;
      dispatchTrigger({
        gestureId: id,
        label: meta.label,
        actionId: state.headMappings[id] || 'none',
        source: 'Demo · Head',
        confidence: 0.91
      });
    });
  });
}

function renderVoiceProfiles() {
  const ul = $('voice-profile-list');
  if (!state.voiceProfiles.length) {
    ul.innerHTML = '<li class="muted tiny">No custom offline voice samples trained yet.</li>';
    return;
  }
  ul.innerHTML = state.voiceProfiles
    .map(
      (p) => `
      <li class="note-item">
        <span class="note-text"><strong>"${escapeHtml(p.label)}"</strong> → ${getActionLabel(p.action)}</span>
        <button type="button" class="chip-btn" data-del-profile="${escapeAttr(p.id)}">Del</button>
      </li>`
    )
    .join('');
  ul.querySelectorAll('[data-del-profile]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.delProfile;
      state.voiceProfiles = state.voiceProfiles.filter((x) => x.id !== id);
      await deleteVoiceProfile(id);
      voiceEngine.configure({ profiles: state.voiceProfiles });
      renderVoiceProfiles();
    });
  });
}

function syncNetworkBadge() {
  const online = effectiveOnline();
  const badge = $('btn-network-badge');
  badge.classList.toggle('online', online);
  badge.classList.toggle('offline', !online);
  $('network-badge-label').textContent = state.settings.simulateOffline
    ? 'Offline (Sim)'
    : online
      ? 'Online'
      : 'Offline';

  voiceEngine.configure({
    isOnline: online,
    preferredMode: state.settings.voiceMode,
    mappings: state.voiceMappings,
    profiles: state.voiceProfiles,
    cooldownMs: state.settings.cooldownMs
  });
  handleVoiceEngineChange(voiceEngine.activeMode, { voskPresent: voiceEngine.voskPresent });
}

function syncSettingsControls() {
  document.body.classList.toggle('high-contrast', Boolean(state.settings.highContrast));
  $('toggle-hand-enabled').checked = state.settings.handEnabled;
  $('toggle-head-enabled').checked = state.settings.headEnabled;
  $('toggle-voice-enabled').checked = state.settings.voiceEnabled;
  $('toggle-skeleton').checked = state.settings.showSkeleton;
  $('toggle-mirror').checked = state.settings.mirrorCamera;
  $('toggle-audio-cues').checked = state.settings.audioCues;
  $('toggle-haptics').checked = state.settings.haptics;
  $('toggle-high-contrast').checked = state.settings.highContrast;

  $('slider-confidence').value = Math.round(state.settings.confidenceThreshold * 100);
  $('val-confidence').textContent = `${Math.round(state.settings.confidenceThreshold * 100)}%`;

  $('slider-cooldown').value = state.settings.cooldownMs;
  $('val-cooldown').textContent = `${state.settings.cooldownMs} ms`;

  $('slider-deadzone').value = state.settings.deadZoneDeg;
  $('val-deadzone').textContent = `${state.settings.deadZoneDeg}°`;

  $('slider-head-sens').value = state.settings.headSensitivity;
  $('val-head-sens').textContent = `${Number(state.settings.headSensitivity).toFixed(1)}×`;

  document.querySelectorAll('[data-voice-mode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.voiceMode === state.settings.voiceMode);
  });
  document.querySelectorAll('[data-fps]').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.fps) === Number(state.settings.fpsTarget));
  });

  updateCalibrationLabel();
}

/* =========================================================================
 * Service Worker & Offline Diagnostics
 * ========================================================================= */
async function registerServiceWorker() {
  if (window.WavePilotNative && typeof window.WavePilotNative.isNativeAndroid === 'function') {
    $('sw-status-pill').textContent = 'Installed';
    $('sw-status-pill').classList.add('teal');
    $('install-hint').textContent = 'WavePilot is installed on your phone and ready to use offline.';
    return;
  }
  if (!('serviceWorker' in navigator)) {
    $('sw-status-pill').textContent = 'Unsupported';
    return;
  }
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    state.swRegistration = reg;
    $('sw-status-pill').textContent = reg.active ? 'Active' : 'Installing';
    $('sw-status-pill').classList.add('teal');
    reg.addEventListener('updatefound', () => {
      $('sw-status-pill').textContent = 'Updating';
    });
  } catch (err) {
    $('sw-status-pill').textContent = 'Error';
    console.warn('SW registration failed:', err);
  }
}

function sendSwMessage(msg) {
  return new Promise((resolve) => {
    const ctrl = navigator.serviceWorker?.controller || state.swRegistration?.active;
    if (!ctrl) return resolve(null);
    const ch = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 2500);
    ch.port1.onmessage = (e) => {
      clearTimeout(timer);
      resolve(e.data);
    };
    ctrl.postMessage(msg, [ch.port2]);
  });
}

async function refreshOfflineStatus() {
  const swInfo = await sendSwMessage({ type: 'CACHE_STATUS' });
  if (swInfo) {
    $('sw-status-pill').textContent = 'Ready Offline';
    $('sw-status-pill').classList.add('teal');
    $('stat-shell-count').textContent = String(swInfo.shellCount);
    $('stat-model-count').textContent = String(swInfo.modelCount);
  } else {
    $('stat-shell-count').textContent = '—';
    $('stat-model-count').textContent = '—';
  }

  const storage = await getStorageSummary();
  $('stat-notes-count').textContent = String(storage.notesCount);
  $('stat-storage-used').textContent = formatBytes(storage.usageBytes);

  // Check local model manifest from server (fallback to known local asset list when offline/static)
  const listEl = $('model-manifest-list');
  const friendlyLabels = {
    '/assets/vendor/vision_bundle.mjs': 'Core Tracking Engine',
    '/assets/models/wasm/vision_wasm_internal.js': 'Performance Support',
    '/assets/models/wasm/vision_wasm_internal.wasm': 'Fast Processing Pack',
    '/assets/models/hand_landmarker.task': 'Hand Gesture Tracking',
    '/assets/models/face_landmarker.task': 'Head Movement Tracking',
    '/assets/models/voice/vosk-model-small-en-us-0.15.zip': 'Enhanced Offline Voice'
  };
  const expectedFiles = Object.entries(friendlyLabels).map(([path, label]) => ({ path, label }));
  const cachedUrls = new Set(swInfo?.modelUrls || []);
  const renderRows = (files) => {
    listEl.innerHTML = files
      .map((f) => {
        const isCached = cachedUrls.has(f.path);
        const statusText = f.present || isCached ? 'Ready' : 'Not Installed';
        const cls = f.present || isCached ? 'teal' : 'amber';
        return `
        <li class="manifest-item">
          <div>
            <strong>${escapeHtml(friendlyLabels[f.path] || f.label)}</strong>
          </div>
          <span class="mono-pill ${cls}">${statusText}</span>
        </li>`;
      })
      .join('');
  };

  if (window.WavePilotNative && typeof window.WavePilotNative.getModelStatusJson === 'function') {
    try {
      const nativeData = JSON.parse(window.WavePilotNative.getModelStatusJson());
      if (nativeData?.files?.length) {
        renderRows(nativeData.files);
        $('stat-shell-count').textContent = 'Bundled';
        $('stat-model-count').textContent = String(nativeData.files.filter((f) => f.present).length);
        return;
      }
    } catch {
      // Fallback to fetch
    }
  }

  try {
    const res = await fetch('/api/model-manifest', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data?.files?.length) {
      renderRows(data.files);
      return;
    }
    renderRows(expectedFiles);
  } catch {
    renderRows(expectedFiles);
  }
}

/* =========================================================================
 * Event Wiring
 * ========================================================================= */
function bindEvents() {
  // Navigation
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.querySelectorAll('.deck-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchDeck(btn.dataset.deck));
  });

  // Online / Offline events + simulated toggle
  window.addEventListener('online', syncNetworkBadge);
  window.addEventListener('offline', syncNetworkBadge);
  $('btn-network-badge').addEventListener('click', () => {
    state.settings.simulateOffline = !state.settings.simulateOffline;
    saveSettings();
    syncNetworkBadge();
    showCommandFeedback({
      title: effectiveOnline() ? 'Switched to Online Mode' : 'Switched to Offline Mode',
      sub: effectiveOnline()
        ? 'Voice switched to online mode.'
        : 'Voice switched to offline mode.',
      source: 'Network',
      icon: effectiveOnline() ? '●' : '◐'
    });
  });

  // Emergency Pause
  $('btn-emergency-pause').addEventListener('click', toggleEmergencyPause);

  // Camera & Preview
  $('btn-toggle-preview').addEventListener('click', () => {
    state.settings.cameraPreview = !state.settings.cameraPreview;
    $('camera-stage-wrap').classList.toggle('hidden', !state.settings.cameraPreview);
    $('btn-toggle-preview').textContent = state.settings.cameraPreview ? 'Hide' : 'Show';
    saveSettings();
  });
  $('btn-start-camera').addEventListener('click', startCamera);
  $('btn-start-mock').addEventListener('click', startMockMode);
  $('btn-camera-toggle').addEventListener('click', () => (state.cameraRunning ? stopCamera() : startCamera()));
  $('btn-mock-toggle').addEventListener('click', () => (state.settings.mockMode ? stopMockMode() : startMockMode()));
  $('btn-quick-calibrate').addEventListener('click', calibrateHeadPose);
  $('btn-calibrate-head').addEventListener('click', calibrateHeadPose);

  // Voice toggle
  $('btn-voice-toggle').addEventListener('click', async () => {
    state.settings.voiceEnabled = !state.settings.voiceEnabled;
    $('toggle-voice-enabled').checked = state.settings.voiceEnabled;
    saveSettings();
    if (state.settings.voiceEnabled) {
      if (state.isPausedAll) toggleEmergencyPause();
      voiceEngine.configure({
        mappings: state.voiceMappings,
        profiles: state.voiceProfiles,
        preferredMode: state.settings.voiceMode,
        isOnline: effectiveOnline(),
        cooldownMs: state.settings.cooldownMs
      });
      await voiceEngine.start();
      $('btn-voice-toggle').textContent = 'Stop Voice';
      $('btn-voice-toggle').classList.add('active-toggle');
    } else {
      voiceEngine.stop();
      $('btn-voice-toggle').textContent = 'Start Voice';
      $('btn-voice-toggle').classList.remove('active-toggle');
    }
  });

  // Simulated Voice form
  $('sim-voice-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('sim-voice-input');
    const phrase = input.value.trim();
    if (!phrase) return;
    handleTranscript(phrase, { isFinal: true, source: effectiveOnline() ? 'online-speech' : 'offline-acoustic' });
    const matched = voiceEngine.matchPhrase(phrase, effectiveOnline() ? 'online-speech' : 'offline-acoustic');
    if (!matched) {
      showCommandFeedback({
        title: `No mapping for "${phrase}"`,
        sub: 'Try "zoom in", "volume on", "screenshot", "take shot", or "open youtube".',
        source: 'Demo · Voice',
        icon: '?'
      });
    }
    input.value = '';
  });

  // Quick System Controls (Zoom, Volume, Screenshot, Photo Shot, Open App, Accessibility)
  $('btn-zoom-in').addEventListener('click', () => dispatchTrigger({
    label: 'Zoom In',
    actionId: 'zoom_in',
    source: nativeBridge()?.isAccessibilityEnabled?.() ? 'OS · Zoom' : 'App · Zoom',
    confidence: 1
  }));
  $('btn-zoom-out').addEventListener('click', () => dispatchTrigger({
    label: 'Zoom Out',
    actionId: 'zoom_out',
    source: nativeBridge()?.isAccessibilityEnabled?.() ? 'OS · Zoom' : 'App · Zoom',
    confidence: 1
  }));
  $('btn-volume-on').addEventListener('click', () => dispatchTrigger({
    label: 'Volume On',
    actionId: 'volume_on',
    source: nativeBridge() ? 'OS · Audio' : 'App · Audio',
    confidence: 1
  }));
  $('btn-volume-up').addEventListener('click', () => dispatchTrigger({
    label: 'Volume Up',
    actionId: 'volume_up',
    source: nativeBridge() ? 'OS · Audio' : 'App · Audio',
    confidence: 1
  }));
  $('btn-volume-down').addEventListener('click', () => dispatchTrigger({
    label: 'Volume Down',
    actionId: 'volume_down',
    source: nativeBridge() ? 'OS · Audio' : 'App · Audio',
    confidence: 1
  }));
  $('btn-volume-mute').addEventListener('click', () => dispatchTrigger({
    label: 'Mute Toggle',
    actionId: 'volume_mute',
    source: nativeBridge() ? 'OS · Audio' : 'App · Audio',
    confidence: 1
  }));
  $('btn-take-screenshot').addEventListener('click', () => dispatchTrigger({
    label: 'Take Screenshot',
    actionId: 'take_screenshot',
    source: nativeBridge()?.isAccessibilityEnabled?.() ? 'OS · Capture' : 'App · Capture',
    confidence: 1
  }));
  $('btn-take-photo').addEventListener('click', () => dispatchTrigger({
    label: 'Take Shot',
    actionId: 'take_photo',
    source: nativeBridge() ? 'OS · Camera' : 'App · Camera',
    confidence: 1
  }));
  $('btn-close-shot').addEventListener('click', () => $('shot-preview-wrap').classList.add('hidden'));
  $('btn-accessibility-setup').addEventListener('click', () => {
    nativeBridge()?.openAccessibilitySettings?.();
  });
  $('open-app-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('open-app-input');
    const appName = input.value.trim();
    if (!appName) return;
    dispatchTrigger({
      label: `Open "${appName}"`,
      actionId: 'open_app',
      payload: appName,
      source: nativeBridge() ? 'OS · Launcher' : 'App · Launcher',
      confidence: 1
    });
    input.value = '';
  });
  document.querySelectorAll('[data-quick-app]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const appName = btn.dataset.quickApp;
      dispatchTrigger({
        label: `Open "${appName}"`,
        actionId: 'open_app',
        payload: appName,
        source: nativeBridge() ? 'OS · Launcher' : 'App · Launcher',
        confidence: 1
      });
    });
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) syncNativeCapabilitiesUI();
  });

  // Deck controls
  $('btn-card-prev').addEventListener('click', () => getActionHandlers().prev_item());
  $('btn-card-next').addEventListener('click', () => getActionHandlers().next_item());
  $('btn-card-approve').addEventListener('click', () => getActionHandlers().approve());
  $('btn-card-read').addEventListener('click', () => getActionHandlers().read_aloud());

  $('btn-media-prev').addEventListener('click', () => {
    state.trackIndex = (state.trackIndex - 1 + DEMO_TRACKS.length) % DEMO_TRACKS.length;
    state.mediaElapsedSec = 0;
    renderMedia();
  });
  $('btn-media-next').addEventListener('click', () => {
    state.trackIndex = (state.trackIndex + 1) % DEMO_TRACKS.length;
    state.mediaElapsedSec = 0;
    renderMedia();
  });
  $('btn-media-toggle').addEventListener('click', toggleMediaPlayback);

  $('note-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('note-input');
    const text = input.value.trim();
    if (!text) return;
    const note = { id: `note-${Date.now()}`, text, approved: false, createdAt: Date.now() };
    state.notes.unshift(note);
    await saveNote(note);
    input.value = '';
    renderNotes();
    triggerFeedback('confirm', state.settings);
  });

  $('btn-share-intent').addEventListener('click', async () => {
    const card = DEMO_DECK_CARDS[state.cardIndex];
    if (window.WavePilotNative && typeof window.WavePilotNative.share === 'function') {
      window.WavePilotNative.share(card.title, card.body);
      return;
    }
    if (navigator.share) {
      try {
        await navigator.share({ title: card.title, text: card.body });
      } catch {
        // User cancelled share
      }
    } else {
      showNotice('Sharing is not available on this device.');
    }
  });

  // Sensor toggles & sliders
  $('toggle-hand-enabled').addEventListener('change', (e) => {
    state.settings.handEnabled = e.target.checked;
    saveSettings();
  });
  $('toggle-head-enabled').addEventListener('change', (e) => {
    state.settings.headEnabled = e.target.checked;
    saveSettings();
  });
  $('toggle-voice-enabled').addEventListener('change', () => $('btn-voice-toggle').click());
  $('toggle-skeleton').addEventListener('change', (e) => {
    state.settings.showSkeleton = e.target.checked;
    saveSettings();
  });
  $('toggle-mirror').addEventListener('change', (e) => {
    state.settings.mirrorCamera = e.target.checked;
    $('camera-video').classList.toggle('mirrored', state.settings.mirrorCamera);
    saveSettings();
  });
  $('toggle-audio-cues').addEventListener('change', (e) => {
    state.settings.audioCues = e.target.checked;
    saveSettings();
  });
  $('toggle-haptics').addEventListener('change', (e) => {
    state.settings.haptics = e.target.checked;
    saveSettings();
  });
  $('toggle-high-contrast').addEventListener('change', (e) => {
    state.settings.highContrast = e.target.checked;
    document.body.classList.toggle('high-contrast', state.settings.highContrast);
    saveSettings();
  });

  $('slider-confidence').addEventListener('input', (e) => {
    state.settings.confidenceThreshold = Number(e.target.value) / 100;
    $('val-confidence').textContent = `${e.target.value}%`;
    saveSettings();
  });
  $('slider-cooldown').addEventListener('input', (e) => {
    state.settings.cooldownMs = Number(e.target.value);
    $('val-cooldown').textContent = `${e.target.value} ms`;
    voiceEngine.configure({ cooldownMs: state.settings.cooldownMs });
    saveSettings();
  });
  $('slider-deadzone').addEventListener('input', (e) => {
    state.settings.deadZoneDeg = Number(e.target.value);
    $('val-deadzone').textContent = `${e.target.value}°`;
    drawPoseGauge($('pose-gauge'), state.currentPose, state.settings.deadZoneDeg);
    saveSettings();
  });
  $('slider-head-sens').addEventListener('input', (e) => {
    state.settings.headSensitivity = Number(e.target.value);
    $('val-head-sens').textContent = `${Number(e.target.value).toFixed(1)}×`;
    saveSettings();
  });

  document.querySelectorAll('[data-voice-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.settings.voiceMode = btn.dataset.voiceMode;
      saveSettings();
      syncSettingsControls();
      syncNetworkBadge();
    });
  });
  document.querySelectorAll('[data-fps]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.settings.fpsTarget = Number(btn.dataset.fps);
      saveSettings();
      syncSettingsControls();
    });
  });

  // Train custom offline voice profile
  $('train-voice-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const label = $('train-label-input').value.trim();
    const action = $('train-action-select').value;
    if (!label) return;
    const status = $('train-status');
    const btn = $('btn-train-voice');
    btn.disabled = true;
    status.textContent = `Speak "${label}" now (recording 1.3s)…`;
    try {
      const vector = await voiceEngine.recordTrainingSample(1300);
      const profile = { id: `vp-${Date.now()}`, label, action, vector, createdAt: Date.now() };
      state.voiceProfiles.push(profile);
      await saveVoiceProfile(profile);
      voiceEngine.configure({ profiles: state.voiceProfiles });
      renderVoiceProfiles();
      $('train-label-input').value = '';
      status.textContent = `Saved offline voice template "${label}"!`;
      triggerFeedback('approve', state.settings);
    } catch (err) {
      status.textContent = err?.message || 'Recording failed.';
      triggerFeedback('error', state.settings);
    } finally {
      btn.disabled = false;
    }
  });

  // Mappings add / reset / export / import
  $('add-voice-mapping-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const phrase = $('new-phrase-input').value.trim().toLowerCase();
    const action = $('new-phrase-action').value;
    if (!phrase) return;
    state.voiceMappings.push({ id: `v-${Date.now()}`, phrase, action });
    kvSet('voiceMappings', state.voiceMappings);
    voiceEngine.configure({ mappings: state.voiceMappings });
    $('new-phrase-input').value = '';
    renderMappings();
  });

  $('btn-reset-mappings').addEventListener('click', () => {
    state.handMappings = { ...DEFAULT_HAND_MAPPINGS };
    state.headMappings = { ...DEFAULT_HEAD_MAPPINGS };
    state.voiceMappings = [...DEFAULT_VOICE_MAPPINGS];
    kvSet('handMappings', state.handMappings);
    kvSet('headMappings', state.headMappings);
    kvSet('voiceMappings', state.voiceMappings);
    voiceEngine.configure({ mappings: state.voiceMappings });
    renderMappings();
    renderRefGrid();
  });

  $('btn-export-config').addEventListener('click', async () => {
    const data = await exportAllData();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `wavepilot-config-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  $('input-import-config').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (parsed.settings) {
        state.settings = { ...DEFAULT_SETTINGS, ...parsed.settings };
        await kvSet('settings', state.settings);
      }
      if (parsed.handMappings) {
        state.handMappings = { ...DEFAULT_HAND_MAPPINGS, ...parsed.handMappings };
        await kvSet('handMappings', state.handMappings);
      }
      if (parsed.headMappings) {
        state.headMappings = { ...DEFAULT_HEAD_MAPPINGS, ...parsed.headMappings };
        await kvSet('headMappings', state.headMappings);
      }
      if (Array.isArray(parsed.voiceMappings)) {
        state.voiceMappings = parsed.voiceMappings;
        await kvSet('voiceMappings', state.voiceMappings);
      }
      syncSettingsControls();
      renderMappings();
      renderRefGrid();
      syncNetworkBadge();
      showNotice('Backup restored successfully.');
    } catch {
      showNotice('Could not read that backup file.');
    }
    e.target.value = '';
  });

  // Offline Setup controls
  $('btn-precache').addEventListener('click', async () => {
    const res = await sendSwMessage({ type: 'PRECACHE_ALL' });
    if (res?.ok) {
      const cachedModels = res.models.filter((m) => m.cached).length;
      showNotice('WavePilot is saved and ready to use offline.');
    } else {
      showNotice('Still preparing offline mode. Please refresh once and try again.');
    }
    refreshOfflineStatus();
  });
  $('btn-refresh-offline').addEventListener('click', refreshOfflineStatus);

  document.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copy);
        const orig = btn.textContent;
        btn.textContent = 'Copied';
        setTimeout(() => (btn.textContent = orig), 1400);
      } catch {
        // Clipboard unavailable
      }
    });
  });

  // Agentic AI Assistant wiring
  $('btn-agent-orb')?.addEventListener('click', toggleAgentVoice);
  $('agent-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('agent-input');
    const goal = input?.value?.trim();
    if (!goal) return;
    input.value = '';
    runAgentGoal(goal, { source: 'Assistant' });
  });
  document.querySelectorAll('[data-agent-prompt]').forEach((chip) => {
    chip.addEventListener('click', () => {
      runAgentGoal(chip.dataset.agentPrompt, { source: 'Assistant' });
    });
  });

  // PWA Install Prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    $('btn-install-pwa').classList.remove('hidden');
  });
  $('btn-install-pwa').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    $('btn-install-pwa').classList.add('hidden');
  });
}

/* =========================================================================
 * Agentic AI Assistant (Multi-Step Goal Planner + Native Voice)
 * ========================================================================= */
let agentListening = false;
let agentBrowserRec = null;

function setAgentStatus(pill, text, orbMode = '') {
  const pillEl = $('agent-state-pill');
  const textEl = $('agent-status-text');
  const orbEl = $('btn-agent-orb');
  if (pillEl) {
    pillEl.textContent = pill;
    pillEl.className = `mono-pill ${orbMode === 'listening' ? 'amber' : orbMode === 'thinking' ? 'amber' : 'teal'}`;
  }
  if (textEl && text) textEl.textContent = text;
  if (orbEl) {
    orbEl.classList.toggle('listening', orbMode === 'listening');
    orbEl.classList.toggle('thinking', orbMode === 'thinking');
  }
}

function appendAgentMessage(role, text, steps = null) {
  const feed = $('agent-feed');
  if (!feed) return null;
  const wrap = document.createElement('div');
  wrap.className = `agent-msg ${role}`;
  const body = document.createElement('div');
  body.className = 'agent-msg-text';
  body.textContent = text;
  wrap.appendChild(body);

  let listEl = null;
  if (Array.isArray(steps) && steps.length) {
    listEl = document.createElement('ul');
    listEl.className = 'agent-steps';
    wrap.appendChild(listEl);
    renderAgentSteps(listEl, steps);
  }

  feed.appendChild(wrap);
  feed.scrollTop = feed.scrollHeight;
  return { wrap, body, listEl };
}

function renderAgentSteps(listEl, steps) {
  if (!listEl) return;
  listEl.innerHTML = steps
    .map((s) => {
      const badge = s.status === 'done' ? '✓' : s.status === 'running' ? '…' : s.status === 'error' ? '!' : '○';
      const detail = s.detail ? ` — ${escapeHtml(s.detail)}` : '';
      return `<li class="agent-step ${s.status}"><span class="agent-step-icon">${badge}</span><span>${escapeHtml(s.label)}${detail}</span></li>`;
    })
    .join('');
}

async function executeAgentStep(step) {
  const handlers = getActionHandlers();
  switch (step.action) {
    case 'add_note': {
      const text = step.payload || '';
      if (!text) return { ok: false, message: 'Empty note' };
      const note = { id: `note-${Date.now()}-${Math.floor(Math.random() * 999)}`, text, approved: false, createdAt: Date.now() };
      state.notes.unshift(note);
      saveNote(note);
      renderNotes();
      switchDeck('notes');
      triggerFeedback('approve', state.settings);
      return { ok: true, message: 'Saved' };
    }
    case 'read_notes': {
      const all = state.notes.map((n) => n.text).join('. ');
      if (!all) return { ok: true, message: 'No notes yet' };
      speakText(all);
      switchDeck('notes');
      return { ok: true, message: `Reading ${state.notes.length} note${state.notes.length === 1 ? '' : 's'}` };
    }
    case 'show_notes':
      switchTab('controller');
      switchDeck('notes');
      return { ok: true, message: `${state.notes.length} saved` };
    case 'zoom_reset':
      state.zoomLevel = 1.0;
      updateZoomUI();
      triggerFeedback('confirm', state.settings);
      return { ok: true, message: '100%' };
    case 'zoom_in':
      adjustZoom(0.2);
      return { ok: true, message: `${Math.round(state.zoomLevel * 100)}%` };
    case 'zoom_out':
      adjustZoom(-0.2);
      return { ok: true, message: `${Math.round(state.zoomLevel * 100)}%` };
    case 'volume_on':
      setNativeVolume('on');
      return { ok: true, message: `${state.appVolume}%` };
    case 'volume_up':
      setNativeVolume('up');
      return { ok: true, message: `${state.appVolume}%` };
    case 'volume_down':
      setNativeVolume('down');
      return { ok: true, message: `${state.appVolume}%` };
    case 'volume_mute':
      setNativeVolume('mute');
      return { ok: true, message: `${state.appVolume}%` };
    case 'open_app': {
      const ok = launchAppByName(step.payload);
      return { ok, message: ok ? (nativeBridge()?.openApp ? 'Launched' : 'Ready in phone app') : 'Not found' };
    }
    case 'take_screenshot':
      captureScreenshot();
      return { ok: true, message: 'Done' };
    case 'take_photo':
      capturePhotoShot();
      return { ok: true, message: 'Done' };
    case 'media_play':
      switchDeck('media');
      if (!state.mediaPlaying) toggleMediaPlayback();
      return { ok: true, message: 'Playing' };
    case 'media_pause':
      if (state.mediaPlaying) toggleMediaPlayback();
      return { ok: true, message: 'Paused' };
    case 'dial_phone':
      if (nativeBridge()?.dialPhone) {
        nativeBridge().dialPhone(step.payload || '');
        return { ok: true, message: 'Opening dialer' };
      }
      return { ok: true, message: `Dial ${step.payload} in phone app` };
    case 'open_tab':
      switchTab(step.payload || 'controller');
      return { ok: true, message: 'Opened' };
    case 'pause_all':
      if (!state.isPausedAll) toggleEmergencyPause();
      return { ok: true, message: 'Paused' };
    case 'resume_all':
      if (state.isPausedAll) toggleEmergencyPause();
      return { ok: true, message: 'Active' };
    case 'set_offline':
      state.settings.simulateOffline = Boolean(step.payload);
      saveSettings();
      syncNetworkBadge();
      return { ok: true, message: step.payload ? 'Offline' : 'Online' };
    case 'start_demo':
      startMockMode();
      return { ok: true, message: 'Demo started' };
    case 'toggle_contrast':
      state.settings.highContrast = !state.settings.highContrast;
      document.body.classList.toggle('high-contrast', state.settings.highContrast);
      $('toggle-high-contrast').checked = state.settings.highContrast;
      saveSettings();
      return { ok: true, message: state.settings.highContrast ? 'On' : 'Off' };
    case 'tell_time': {
      const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      return { ok: true, message: now };
    }
    case 'tell_date': {
      const today = new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
      return { ok: true, message: today };
    }
    case 'tell_battery': {
      const nativeBat = nativeBridge()?.getBatteryPercent?.();
      if (typeof nativeBat === 'number' && nativeBat >= 0) {
        return { ok: true, message: `${nativeBat}%` };
      }
      if (navigator.getBattery) {
        try {
          const b = await navigator.getBattery();
          return { ok: true, message: `${Math.round(b.level * 100)}%${b.charging ? ' (charging)' : ''}` };
        } catch {}
      }
      return { ok: true, message: 'Battery info unavailable here' };
    }
    case 'greet_status': {
      const mode = effectiveOnline() ? 'online' : 'offline';
      return { ok: true, message: `Ready (${mode}), volume ${state.appVolume}%, ${state.notes.length} notes` };
    }
    case 'show_help':
      return { ok: true, message: 'Try: open YouTube & volume up, zoom in & screenshot, remember buy milk, take a shot, or check battery.' };
    default:
      if (handlers[step.action]) {
        handlers[step.action]();
        return { ok: true, message: 'Done' };
      }
      return { ok: false, message: 'Not supported' };
  }
}

async function runAgentGoal(rawGoal, { source = 'Assistant', speakReply = true } = {}) {
  const goal = String(rawGoal || '').trim();
  if (!goal) return;

  appendAgentMessage('user', goal);
  setAgentStatus('Planning', `Working on “${goal}”…`, 'thinking');

  const plan = planGoal(goal);
  if (!plan.understood) {
    const fallback = 'I didn’t catch an action in that yet. Try “open YouTube and volume up”, “zoom in”, “take a shot”, or “remember buy milk”.';
    appendAgentMessage('bot', fallback);
    setAgentStatus('Ready', 'Tap the mic or type another request.', '');
    if (speakReply) speakText(fallback);
    return;
  }

  const botMsg = appendAgentMessage(
    'bot',
    plan.steps.length > 1 ? `Got it — running ${plan.steps.length} steps:` : `Sure, ${plan.steps[0].label.toLowerCase()}.`,
    plan.steps
  );

  const results = await executePlan(plan, executeAgentStep, {
    onStepUpdate: () => renderAgentSteps(botMsg?.listEl, plan.steps)
  });

  const doneCount = results.filter((r) => r.ok).length;
  const infoReply = plan.steps.length === 1 && results[0]?.message && ['tell_time', 'tell_date', 'tell_battery', 'greet_status', 'show_help'].includes(plan.steps[0].action)
    ? results[0].message
    : doneCount === plan.steps.length
      ? (plan.steps.length > 1 ? `All ${doneCount} steps completed.` : `Done — ${plan.steps[0].label.toLowerCase()}.`)
      : `Finished ${doneCount} of ${plan.steps.length} steps.`;

  if (botMsg?.body) botMsg.body.textContent = infoReply;
  setAgentStatus('Ready', infoReply, '');
  showCommandFeedback({
    title: `${plan.steps[0].label}${plan.steps.length > 1 ? ` (+${plan.steps.length - 1} more)` : ''}`,
    sub: infoReply,
    source,
    icon: plan.steps[0].icon || '✓'
  });
  $('live-transcript').textContent = goal;
  if (speakReply && !['read_aloud', 'read_notes'].includes(plan.steps[0].action)) {
    speakText(infoReply);
  }
}

function stopAgentVoice() {
  agentListening = false;
  if (nativeBridge()?.stopNativeSpeech) {
    try { nativeBridge().stopNativeSpeech(); } catch {}
  }
  if (agentBrowserRec) {
    try { agentBrowserRec.stop(); } catch {}
    agentBrowserRec = null;
  }
  setAgentStatus('Ready', 'Tap the mic or type a command.', '');
}

function toggleAgentVoice() {
  if (agentListening) {
    stopAgentVoice();
    return;
  }
  if (state.isPausedAll) toggleEmergencyPause();

  // 1. Prefer real native Android SpeechRecognizer inside the phone app
  if (nativeBridge()?.hasNativeSpeech?.()) {
    agentListening = true;
    setAgentStatus('Listening', 'Listening… speak your command now.', 'listening');
    triggerFeedback('confirm', state.settings);
    nativeBridge().startNativeSpeech(!effectiveOnline());
    return;
  }

  // 2. Browser SpeechRecognition fallback
  const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (Ctor) {
    try {
      const rec = new Ctor();
      rec.continuous = false;
      rec.interimResults = true;
      rec.lang = navigator.language || 'en-US';
      agentListening = true;
      agentBrowserRec = rec;
      setAgentStatus('Listening', 'Listening… speak your command now.', 'listening');

      rec.onresult = (event) => {
        const res = event.results[event.results.length - 1];
        const transcript = (res?.[0]?.transcript || '').trim();
        if (transcript) {
          $('live-transcript').textContent = transcript;
          $('agent-status-text').textContent = `Heard: “${transcript}”`;
        }
        if (res?.isFinal && transcript) {
          agentListening = false;
          agentBrowserRec = null;
          runAgentGoal(transcript, { source: 'Voice' });
        }
      };
      rec.onerror = () => {
        stopAgentVoice();
        $('agent-status-text').textContent = 'Couldn’t hear that — tap mic or type below.';
      };
      rec.onend = () => {
        if (agentListening) {
          agentListening = false;
          agentBrowserRec = null;
          setAgentStatus('Ready', 'Tap the mic or type a command.', '');
        }
      };
      rec.start();
      return;
    } catch {}
  }

  // 3. Friendly fallback when no speech input exists on this device
  setAgentStatus('Type Ready', 'Voice input isn’t available here — type a command or tap a chip below.', '');
  $('agent-input')?.focus();
}

// Native Android SpeechRecognizer callback
window.__wavepilotNativeSpeech = (payload) => {
  if (!payload) return;
  if (payload.text) {
    $('live-transcript').textContent = payload.text;
    $('agent-status-text').textContent = `Heard: “${payload.text}”`;
  }
  if (payload.isFinal && payload.text) {
    agentListening = false;
    runAgentGoal(payload.text, { source: effectiveOnline() ? 'Voice · Online' : 'Voice · Offline' });
    return;
  }
  if (payload.error) {
    agentListening = false;
    const msg = payload.error === 'mic-permission'
      ? 'Please allow microphone access to speak commands.'
      : payload.error === 'no-match'
        ? 'Didn’t catch that — tap the mic and try again.'
        : 'Voice stopped — tap the mic or type a command.';
    setAgentStatus('Ready', msg, '');
  } else if (payload.listening) {
    setAgentStatus('Listening', 'Listening… speak your command now.', 'listening');
  }
};

/* =========================================================================
 * Bootstrap (Instant Non-Blocking Interactive Paint)
 * ========================================================================= */
function init() {
  // 1. Wire ALL UI events and paint immediately — never block behind async storage!
  $('camera-stage-wrap').classList.toggle('hidden', !state.settings.cameraPreview);
  $('btn-toggle-preview').textContent = state.settings.cameraPreview ? 'Hide' : 'Show';

  bindEvents();
  syncSettingsControls();
  renderSimButtons();
  renderMappings();
  renderRefGrid();
  renderVoiceProfiles();
  renderCard();
  renderMedia();
  renderNotes();
  syncNetworkBadge();
  syncNativeCapabilitiesUI();

  const hash = location.hash.replace('#', '');
  if (['controller', 'sensors', 'mappings', 'offline'].includes(hash)) {
    switchTab(hash);
  }

  // 2. Hydrate saved preferences & notes safely in the background
  Promise.allSettled([
    kvGet('settings', null),
    kvGet('handMappings', null),
    kvGet('headMappings', null),
    kvGet('voiceMappings', null),
    getAllNotes(),
    getAllVoiceProfiles()
  ]).then((results) => {
    const val = (i) => (results[i].status === 'fulfilled' ? results[i].value : null);
    const savedSettings = val(0);
    const savedHand = val(1);
    const savedHead = val(2);
    const savedVoice = val(3);
    const savedNotes = val(4);
    const savedProfiles = val(5);

    if (savedSettings) state.settings = { ...DEFAULT_SETTINGS, ...savedSettings };
    if (savedHand) state.handMappings = { ...DEFAULT_HAND_MAPPINGS, ...savedHand };
    if (savedHead) state.headMappings = { ...DEFAULT_HEAD_MAPPINGS, ...savedHead };
    if (Array.isArray(savedVoice) && savedVoice.length) state.voiceMappings = savedVoice;
    if (Array.isArray(savedNotes) && savedNotes.length) state.notes = savedNotes;
    else {
      state.notes = [...DEFAULT_NOTES];
      saveNote(DEFAULT_NOTES[0]);
    }
    state.voiceProfiles = savedProfiles || [];

    $('camera-stage-wrap').classList.toggle('hidden', !state.settings.cameraPreview);
    $('btn-toggle-preview').textContent = state.settings.cameraPreview ? 'Hide' : 'Show';
    syncSettingsControls();
    renderMappings();
    renderRefGrid();
    renderVoiceProfiles();
    renderNotes();
    syncNetworkBadge();
    syncNativeCapabilitiesUI();
  });

  // 3. Register offline support in the background
  registerServiceWorker().then(() => refreshOfflineStatus());
}

init();
