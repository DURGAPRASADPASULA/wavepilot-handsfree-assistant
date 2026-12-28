/**
 * Default configuration, actions, gesture metadata, and demo decks for WavePilot.
 * Everything runs locally and persists to IndexedDB + localStorage mirror.
 */

export const AVAILABLE_ACTIONS = [
  { id: 'none', label: 'No Action', icon: '—' },
  { id: 'scroll_up', label: 'Scroll Up', icon: '↑' },
  { id: 'scroll_down', label: 'Scroll Down', icon: '↓' },
  { id: 'next_item', label: 'Next Card / Track', icon: '→' },
  { id: 'prev_item', label: 'Previous Card / Track', icon: '←' },
  { id: 'select', label: 'Select / Confirm', icon: '◉' },
  { id: 'pause_toggle', label: 'Pause / Resume', icon: '⏯' },
  { id: 'lock_toggle', label: 'Toggle Control Lock', icon: '🔒' },
  { id: 'approve', label: 'Approve / Bookmark', icon: '✓' },
  { id: 'dismiss_back', label: 'Dismiss / Back', icon: '↩' },
  { id: 'read_aloud', label: 'Read Aloud', icon: '🔊' },
  { id: 'calibrate', label: 'Calibrate Head Pose', icon: '◎' },
  { id: 'zoom_in', label: 'Zoom In', icon: '+' },
  { id: 'zoom_out', label: 'Zoom Out', icon: '−' },
  { id: 'volume_on', label: 'Volume On / Unmute', icon: '♪' },
  { id: 'volume_up', label: 'Volume Up', icon: '▲' },
  { id: 'volume_down', label: 'Volume Down', icon: '▼' },
  { id: 'volume_mute', label: 'Mute Toggle', icon: '🔇' },
  { id: 'take_screenshot', label: 'Take Screenshot', icon: '▣' },
  { id: 'take_photo', label: 'Take Photo Shot', icon: '◉' },
  { id: 'open_camera', label: 'Open Camera App', icon: '📷' },
  { id: 'global_home', label: 'System Home', icon: '⌂' }
];

export const HAND_GESTURES = [
  { id: 'open_palm', label: 'Open Palm', hint: '5 fingers extended', defaultAction: 'pause_toggle' },
  { id: 'closed_fist', label: 'Closed Fist', hint: 'All fingers curled', defaultAction: 'lock_toggle' },
  { id: 'swipe_left', label: 'Swipe Left', hint: 'Swift horizontal left', defaultAction: 'prev_item' },
  { id: 'swipe_right', label: 'Swipe Right', hint: 'Swift horizontal right', defaultAction: 'next_item' },
  { id: 'pinch', label: 'Pinch', hint: 'Thumb + index touch', defaultAction: 'select' },
  { id: 'thumbs_up', label: 'Thumbs Up', hint: 'Thumb extended upward', defaultAction: 'approve' }
];

export const HEAD_GESTURES = [
  { id: 'nod', label: 'Head Nod', hint: 'Pitch down & return', defaultAction: 'select' },
  { id: 'shake_left', label: 'Shake Left', hint: 'Yaw left past zone', defaultAction: 'dismiss_back' },
  { id: 'shake_right', label: 'Shake Right', hint: 'Yaw right past zone', defaultAction: 'next_item' },
  { id: 'tilt_up', label: 'Tilt Up', hint: 'Hold look upward', defaultAction: 'scroll_up' },
  { id: 'tilt_down', label: 'Tilt Down', hint: 'Hold look downward', defaultAction: 'scroll_down' }
];

export const DEFAULT_VOICE_MAPPINGS = [
  { id: 'v-scroll-down', phrase: 'scroll down', action: 'scroll_down' },
  { id: 'v-scroll-up', phrase: 'scroll up', action: 'scroll_up' },
  { id: 'v-next', phrase: 'next', action: 'next_item' },
  { id: 'v-prev', phrase: 'previous', action: 'prev_item' },
  { id: 'v-back', phrase: 'go back', action: 'dismiss_back' },
  { id: 'v-select', phrase: 'select', action: 'select' },
  { id: 'v-approve', phrase: 'approve', action: 'approve' },
  { id: 'v-read', phrase: 'read aloud', action: 'read_aloud' },
  { id: 'v-calibrate', phrase: 'calibrate', action: 'calibrate' },
  { id: 'v-pause', phrase: 'pause', action: 'pause_toggle' },
  { id: 'v-resume', phrase: 'resume', action: 'pause_toggle' },
  { id: 'v-lock', phrase: 'lock', action: 'lock_toggle' },
  { id: 'v-zoom-in', phrase: 'zoom in', action: 'zoom_in' },
  { id: 'v-zoom-out', phrase: 'zoom out', action: 'zoom_out' },
  { id: 'v-vol-on', phrase: 'volume on', action: 'volume_on' },
  { id: 'v-sound-on', phrase: 'sound on', action: 'volume_on' },
  { id: 'v-unmute', phrase: 'unmute', action: 'volume_on' },
  { id: 'v-vol-up', phrase: 'volume up', action: 'volume_up' },
  { id: 'v-louder', phrase: 'louder', action: 'volume_up' },
  { id: 'v-vol-down', phrase: 'volume down', action: 'volume_down' },
  { id: 'v-quieter', phrase: 'quieter', action: 'volume_down' },
  { id: 'v-mute', phrase: 'mute', action: 'volume_mute' },
  { id: 'v-screenshot', phrase: 'take screenshot', action: 'take_screenshot' },
  { id: 'v-screenshot-short', phrase: 'screenshot', action: 'take_screenshot' },
  { id: 'v-take-shot', phrase: 'take shot', action: 'take_photo' },
  { id: 'v-take-photo', phrase: 'take photo', action: 'take_photo' },
  { id: 'v-snap', phrase: 'snap photo', action: 'take_photo' },
  { id: 'v-open-camera', phrase: 'open camera', action: 'open_camera' },
  { id: 'v-home', phrase: 'go home', action: 'global_home' }
];

export const DEFAULT_SETTINGS = {
  handEnabled: true,
  headEnabled: true,
  voiceEnabled: false,
  voiceMode: 'auto', // 'auto' | 'offline' | 'online'
  cameraPreview: true,
  showSkeleton: true,
  mirrorCamera: true,
  confidenceThreshold: 0.65,
  cooldownMs: 750,
  deadZoneDeg: 8,
  headSensitivity: 1.0,
  fpsTarget: 15, // 30 | 15 | 8 (battery saver)
  audioCues: true,
  haptics: true,
  highContrast: false,
  simulateOffline: false,
  mockMode: false,
  calibration: {
    pitch: 0,
    yaw: 0,
    roll: 0,
    calibratedAt: null
  }
};

export const DEFAULT_HAND_MAPPINGS = Object.fromEntries(
  HAND_GESTURES.map((g) => [g.id, g.defaultAction])
);

export const DEFAULT_HEAD_MAPPINGS = Object.fromEntries(
  HEAD_GESTURES.map((g) => [g.id, g.defaultAction])
);

export const DEMO_DECK_CARDS = [
  {
    id: 'card-1',
    category: 'Kitchen Mode',
    title: 'Step 1 · Heat the Skillet',
    meta: 'Card 1 of 5 · 3 min',
    body: 'Warm a cast-iron pan over medium heat with one tablespoon of olive oil. Keep your phone on the stand—swipe right with your hand or say "next" to advance without messy fingers.'
  },
  {
    id: 'card-2',
    category: 'Kitchen Mode',
    title: 'Step 2 · Sear Aromatics',
    meta: 'Card 2 of 5 · 4 min',
    body: 'Add sliced garlic, crushed red pepper, and thyme sprigs. Tilt your head down gently to scroll the ingredient checklist below, or nod once to mark this step complete.'
  },
  {
    id: 'card-3',
    category: 'Reading Mode',
    title: 'Offline-First Privacy Guarantee',
    meta: 'Card 3 of 5 · On-Device',
    body: 'All camera frames stay strictly inside your browser memory. Zero video streams or microphone recordings are sent to external servers in offline mode.'
  },
  {
    id: 'card-4',
    category: 'Accessibility',
    title: 'Calibrating Neutral Posture',
    meta: 'Card 4 of 5 · Ergonomics',
    body: 'Sit naturally looking at the center of the screen, then tap Calibrate or say "calibrate". Raise the dead-zone slider if subtle head movement triggers accidental scrolling.'
  },
  {
    id: 'card-5',
    category: 'Safety',
    title: 'Emergency Kill-Switch',
    meta: 'Card 5 of 5 · Controls',
    body: 'The red Pause All button in the top bar stops the camera stream, microphone, and gesture loop immediately. Make a closed fist anytime to lock accidental triggers.'
  }
];

export const DEMO_TRACKS = [
  { id: 't1', title: 'Ambient Focus Pulse', artist: 'Local Synth Demo', durationSec: 184, freq: 220 },
  { id: 't2', title: 'Rainy Studio Tape', artist: 'Acoustic Loop', durationSec: 216, freq: 261.63 },
  { id: 't3', title: 'Midnight Transit', artist: 'Lo-Fi Engine', durationSec: 198, freq: 293.66 }
];

export const DEFAULT_NOTES = [
  {
    id: 'note-welcome',
    text: 'Try saying "read aloud", pinching to select, or giving a thumbs up to approve this note.',
    approved: false,
    createdAt: Date.now() - 3600_000
  }
];
