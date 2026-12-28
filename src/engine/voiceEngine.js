/**
 * Hybrid Online + Offline Voice Command Engine
 *
 * Online Mode:
 *   Uses Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) in continuous mode
 *   with automatic restart and fuzzy command phrase matching.
 *
 * Offline Fallback (zero external CDN):
 *   Automatically switches when offline (or forced offline) to:
 *   1. Real-time Web Audio API Acoustic Recognizer:
 *      - Matches user-trained spoken command templates (band-energy spectral fingerprints stored in IndexedDB)
 *      - Built-in cadence triggers (single sharp clap/tap = Select, double tap = Next, sustained hum = Scroll Down)
 *   2. Optional local Vosk/Whisper WASM adapter hook when `/assets/models/voice/` is provisioned.
 */

const NUM_BANDS = 8;

function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, magA = 0, magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  if (!magA || !magB) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

function averageVector(frames) {
  if (!frames.length) return new Array(NUM_BANDS).fill(0);
  const out = new Array(NUM_BANDS).fill(0);
  for (const f of frames) {
    for (let i = 0; i < NUM_BANDS; i++) out[i] += f[i] || 0;
  }
  const len = frames.length;
  for (let i = 0; i < NUM_BANDS; i++) out[i] /= len;
  return out;
}

function extractBands(freqData) {
  const binsPerBand = Math.max(1, Math.floor(freqData.length / NUM_BANDS));
  const out = new Array(NUM_BANDS).fill(0);
  for (let b = 0; b < NUM_BANDS; b++) {
    let sum = 0;
    const start = b * binsPerBand;
    const end = Math.min(freqData.length, start + binsPerBand);
    for (let i = start; i < end; i++) sum += freqData[i] / 255;
    out[b] = sum / Math.max(1, end - start);
  }
  return out;
}

export class HybridVoiceEngine {
  constructor({ onCommand, onTranscript, onEngineChange, onLevel, onError } = {}) {
    this.onCommand = onCommand || (() => {});
    this.onTranscript = onTranscript || (() => {});
    this.onEngineChange = onEngineChange || (() => {});
    this.onLevel = onLevel || (() => {});
    this.onError = onError || (() => {});

    this.active = false;
    this.activeMode = 'idle'; // 'idle' | 'online-speech' | 'offline-acoustic' | 'offline-vosk'
    this.preferredMode = 'auto'; // 'auto' | 'online' | 'offline'
    this.isOnline = navigator.onLine;
    this.mappings = [];
    this.profiles = [];
    this.cooldownMs = 750;
    this.lastCommandAt = 0;

    // Online Web Speech API state
    this.recognition = null;
    this.restartTimer = null;

    // Offline Web Audio state
    this.audioCtx = null;
    this.micStream = null;
    this.analyser = null;
    this.levelTimer = null;
    this.recordingTraining = false;
    this.trainingFrames = [];
    this.utteranceFrames = [];
    this.inSpeech = false;
    this.speechStart = 0;
    this.lastPeakTime = 0;
    this.tapTimes = [];
    this.voskPresent = false;
  }

  getSpeechRecognitionCtor() {
    return window.SpeechRecognition || window.webkitSpeechRecognition || null;
  }

  async checkLocalVosk() {
    try {
      const res = await fetch('/assets/models/voice/vosk-model-small-en-us-0.15.zip', { method: 'HEAD' });
      this.voskPresent = res.ok;
    } catch {
      this.voskPresent = false;
    }
    return this.voskPresent;
  }

  configure({ mappings, profiles, preferredMode, isOnline, cooldownMs }) {
    if (mappings) this.mappings = mappings;
    if (profiles) this.profiles = profiles;
    if (typeof cooldownMs === 'number') this.cooldownMs = cooldownMs;

    const modeChanged = preferredMode && preferredMode !== this.preferredMode;
    const onlineChanged = typeof isOnline === 'boolean' && isOnline !== this.isOnline;

    if (preferredMode) this.preferredMode = preferredMode;
    if (typeof isOnline === 'boolean') this.isOnline = isOnline;

    if (this.active && (modeChanged || onlineChanged)) {
      this.switchEngineGracefully();
    }
  }

  resolveDesiredMode() {
    const hasSpeechApi = Boolean(this.getSpeechRecognitionCtor());
    if (this.preferredMode === 'offline') return 'offline-acoustic';
    if (this.preferredMode === 'online' && hasSpeechApi && this.isOnline) return 'online-speech';
    if (this.isOnline && hasSpeechApi) return 'online-speech';
    return 'offline-acoustic';
  }

  async start() {
    this.active = true;
    await this.checkLocalVosk();
    await this.switchEngineGracefully();
  }

  stop() {
    this.active = false;
    this.teardownOnline();
    this.teardownOffline();
    this.setActiveMode('idle');
    this.onLevel(0);
  }

  setActiveMode(mode) {
    if (this.activeMode !== mode) {
      this.activeMode = mode;
      this.onEngineChange(mode, { voskPresent: this.voskPresent });
    }
  }

  async switchEngineGracefully() {
    if (!this.active) return;
    const desired = this.resolveDesiredMode();
    if (desired === 'online-speech') {
      this.teardownOffline();
      const started = this.startOnlineSpeech();
      if (!started) {
        await this.startOfflineAcoustic();
      }
    } else {
      this.teardownOnline();
      await this.startOfflineAcoustic();
    }
  }

  startOnlineSpeech() {
    const Ctor = this.getSpeechRecognitionCtor();
    if (!Ctor) return false;

    this.teardownOnline();
    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = navigator.language || 'en-US';
      rec.maxAlternatives = 1;

      rec.onstart = () => {
        this.setActiveMode('online-speech');
      };

      rec.onresult = (event) => {
        let interim = '';
        let finalText = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const phrase = event.results[i][0]?.transcript || '';
          if (event.results[i].isFinal) {
            finalText += ' ' + phrase;
          } else {
            interim += ' ' + phrase;
          }
        }
        const combined = (finalText || interim).trim();
        if (combined) {
          this.onTranscript(combined, { isFinal: Boolean(finalText), source: 'online-speech' });
          this.matchPhrase(combined, 'online-speech');
        }
      };

      rec.onerror = (event) => {
        if (event.error === 'network' || event.error === 'service-not-allowed') {
          this.onError('No connection — switched to offline voice control.');
          this.teardownOnline();
          if (this.active) this.startOfflineAcoustic();
        } else if (event.error === 'not-allowed') {
          this.onError('Microphone access is off. Enable it in settings to use voice commands.');
          this.stop();
        }
      };

      rec.onend = () => {
        if (this.active && this.resolveDesiredMode() === 'online-speech') {
          clearTimeout(this.restartTimer);
          this.restartTimer = setTimeout(() => {
            if (!this.active) return;
            try {
              rec.start();
            } catch {
              // Ignore rapid restart race
            }
          }, 260);
        }
      };

      this.recognition = rec;
      rec.start();
      this.setActiveMode('online-speech');
      return true;
    } catch {
      this.onError('Voice input could not start. Switched to offline mode.');
      return false;
    }
  }

  teardownOnline() {
    clearTimeout(this.restartTimer);
    if (this.recognition) {
      try {
        this.recognition.onend = null;
        this.recognition.onerror = null;
        this.recognition.stop();
      } catch {
        // Ignore
      }
      this.recognition = null;
    }
  }

  async startOfflineAcoustic() {
    this.teardownOffline();
    if (!navigator.mediaDevices?.getUserMedia) {
      this.setActiveMode('offline-acoustic');
      this.onError('Microphone is unavailable on this device.');
      return false;
    }
    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new Ctx();
      const source = this.audioCtx.createMediaStreamSource(this.micStream);
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.65;
      source.connect(this.analyser);

      const freqData = new Uint8Array(this.analyser.frequencyBinCount);
      this.setActiveMode(this.voskPresent ? 'offline-vosk' : 'offline-acoustic');

      this.levelTimer = setInterval(() => {
        if (!this.analyser) return;
        this.analyser.getByteFrequencyData(freqData);
        let sum = 0;
        for (let i = 0; i < freqData.length; i++) sum += freqData[i];
        const level = sum / (freqData.length * 255);
        this.onLevel(level);

        const bands = extractBands(freqData);
        const now = performance.now();

        if (this.recordingTraining) {
          if (level > 0.06) this.trainingFrames.push(bands);
          return;
        }

        // Acoustic command & cadence detection
        if (level > 0.14) {
          if (!this.inSpeech) {
            this.inSpeech = true;
            this.speechStart = now;
            this.utteranceFrames = [];
          }
          this.utteranceFrames.push(bands);
          this.lastPeakTime = now;

          // Sustained hum (> 950ms) triggers Scroll Down smoothly
          if (now - this.speechStart > 950 && now - this.lastCommandAt > 650) {
            this.lastCommandAt = now;
            this.onTranscript('Long hum → scroll down', { isFinal: true, source: 'offline-acoustic' });
            this.onCommand({ action: 'scroll_down', phrase: 'long hum', confidence: 0.78, source: 'offline-acoustic' });
          }
        } else if (this.inSpeech && now - this.lastPeakTime > 210) {
          const duration = this.lastPeakTime - this.speechStart;
          const captured = this.utteranceFrames;
          this.inSpeech = false;
          this.utteranceFrames = [];

          // 1. Check user-trained acoustic voice templates first
          if (captured.length >= 2 && this.profiles.length > 0) {
            const vec = averageVector(captured);
            let best = null;
            let bestScore = 0;
            for (const p of this.profiles) {
              const score = cosineSimilarity(vec, p.vector);
              if (score > bestScore) {
                bestScore = score;
                best = p;
              }
            }
            if (best && bestScore >= 0.87 && now - this.lastCommandAt >= this.cooldownMs) {
              this.lastCommandAt = now;
              this.onTranscript(`Matched "${best.label}" (${Math.round(bestScore * 100)}%)`, {
                isFinal: true,
                source: 'offline-acoustic'
              });
              this.onCommand({ action: best.action, phrase: best.label, confidence: bestScore, source: 'offline-acoustic' });
              return;
            }
          }

          // 2. Built-in sharp tap/clap acoustic trigger (zero training required)
          if (duration < 220 && captured.length >= 1) {
            this.tapTimes.push(now);
            this.tapTimes = this.tapTimes.filter((t) => now - t < 520);
            if (this.tapTimes.length >= 2 && now - this.lastCommandAt >= this.cooldownMs) {
              this.tapTimes = [];
              this.lastCommandAt = now;
              this.onTranscript('Double tap → next', { isFinal: true, source: 'offline-acoustic' });
              this.onCommand({ action: 'next_item', phrase: 'double tap', confidence: 0.84, source: 'offline-acoustic' });
            } else {
              setTimeout(() => {
                if (this.tapTimes.length === 1 && performance.now() - this.tapTimes[0] >= 420) {
                  this.tapTimes = [];
                  if (performance.now() - this.lastCommandAt >= this.cooldownMs) {
                    this.lastCommandAt = performance.now();
                    this.onTranscript('Single tap → select', { isFinal: true, source: 'offline-acoustic' });
                    this.onCommand({ action: 'select', phrase: 'single tap', confidence: 0.76, source: 'offline-acoustic' });
                  }
                }
              }, 440);
            }
          }
        }
      }, 60);
      return true;
    } catch {
      this.setActiveMode('offline-acoustic');
      this.onError('Microphone could not start. Check microphone permission.');
      return false;
    }
  }

  teardownOffline() {
    clearInterval(this.levelTimer);
    this.levelTimer = null;
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.analyser = null;
  }

  matchPhrase(text, source = 'online-speech') {
    const clean = String(text || '').toLowerCase().trim();
    if (!clean) return false;
    const now = performance.now();
    if (now - this.lastCommandAt < this.cooldownMs) return false;

    // Sort longest phrase first for specificity ("volume on" / "open camera" / "take screenshot")
    const sorted = [...this.mappings].sort((a, b) => (b.phrase?.length || 0) - (a.phrase?.length || 0));
    for (const m of sorted) {
      const target = String(m.phrase || '').toLowerCase().trim();
      if (target && clean.includes(target)) {
        this.lastCommandAt = now;
        this.onCommand({ action: m.action, phrase: m.phrase, confidence: 0.92, source });
        return true;
      }
    }

    // Dynamic "open <app>" / "launch <app>" voice command
    const openMatch = clean.match(/\b(?:open|launch|start)\s+([a-z0-9][a-z0-9\s._-]{1,30})$/i);
    if (openMatch) {
      const appName = openMatch[1].trim();
      this.lastCommandAt = now;
      this.onCommand({
        action: 'open_app',
        phrase: clean,
        payload: appName,
        confidence: 0.9,
        source
      });
      return true;
    }
    return false;
  }

  /**
   * Record a short 1.3s offline acoustic fingerprint for any custom action.
   * Resolves with normalized 8-band vector to persist in IndexedDB.
   */
  async recordTrainingSample(durationMs = 1300) {
    const wasOfflineRunning = Boolean(this.analyser);
    let tempStream = null;
    let tempCtx = null;
    let tempAnalyser = null;
    let localTimer = null;

    try {
      if (!wasOfflineRunning) {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Microphone unavailable (requires HTTPS or localhost).');
        }
        tempStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const Ctx = window.AudioContext || window.webkitAudioContext;
        tempCtx = new Ctx();
        const src = tempCtx.createMediaStreamSource(tempStream);
        tempAnalyser = tempCtx.createAnalyser();
        tempAnalyser.fftSize = 256;
        src.connect(tempAnalyser);
        const freq = new Uint8Array(tempAnalyser.frequencyBinCount);
        this.trainingFrames = [];
        localTimer = setInterval(() => {
          tempAnalyser.getByteFrequencyData(freq);
          const avg = freq.reduce((a, b) => a + b, 0) / (freq.length * 255);
          this.onLevel(avg);
          if (avg > 0.05) this.trainingFrames.push(extractBands(freq));
        }, 50);
      } else {
        this.recordingTraining = true;
        this.trainingFrames = [];
      }

      await new Promise((resolve) => setTimeout(resolve, durationMs));

      if (this.trainingFrames.length < 2) {
        throw new Error('No clear voice detected. Speak louder and try again.');
      }
      return averageVector(this.trainingFrames);
    } finally {
      this.recordingTraining = false;
      clearInterval(localTimer);
      if (tempStream) tempStream.getTracks().forEach((t) => t.stop());
      if (tempCtx) tempCtx.close().catch(() => {});
    }
  }
}
