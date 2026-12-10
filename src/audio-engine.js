import { t } from './i18n.js';

/**
 * Provides 128-band stereo audio visualization frames ([L0..L63, R0..R63], 0.0-1.0)
 * from Off, synthetic Demo Wave, or Microphone (Web Audio API).
 */
export class AudioEngine {
  constructor(onFrame) {
    this.onFrame = onFrame;
    this.mode = 'off'; // 'off' | 'demo' | 'mic'
    this.deviceId = '';
    this.timerId = null;
    this.phase = 0;
    this.paused = false;

    this.audioCtx = null;
    this.micStream = null;
    this.analyserL = null;
    this.analyserR = null;
    this.freqBufL = null;
    this.freqBufR = null;
    this.smoothed = new Array(128).fill(0);
    this.zeroArray = new Array(128).fill(0);
  }

  async setMode(mode, deviceId = undefined) {
    const next = ['off', 'demo', 'mic'].includes(mode) ? mode : 'off';
    const nextDev = typeof deviceId === 'string' ? deviceId : this.deviceId;
    if (next === this.mode && (next !== 'mic' || (this.micStream && nextDev === this.deviceId))) {
      return { ok: true };
    }

    this._stopLoop();
    this._releaseMic();
    this.mode = next;
    this.deviceId = nextDev;

    if (next === 'off') {
      this.onFrame(this.zeroArray);
      return { ok: true };
    }

    if (next === 'demo') {
      this._startDemoLoop();
      return { ok: true };
    }

    if (next === 'mic') {
      try {
        await this._initMic(this.deviceId);
        this._startMicLoop();
        return { ok: true };
      } catch (err) {
        this.mode = 'off';
        this.onFrame(this.zeroArray);
        return { ok: false, error: err?.message || t('audioNoAccess') };
      }
    }

    return { ok: true };
  }

  async listInputs() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      return devs
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || t('audioInputFallback', { num: idx + 1 })
        }));
    } catch (_) {
      return [];
    }
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
    if (this.paused) {
      this.onFrame(this.zeroArray);
    }
  }

  _startDemoLoop() {
    this.timerId = setInterval(() => {
      if (this.paused || document.visibilityState === 'hidden') return;
      this.phase += 0.14;
      const out = new Array(128);
      for (let i = 0; i < 64; i++) {
        const norm = i / 63;
        const bass = Math.exp(-norm * 3.5) * (0.45 + 0.35 * Math.sin(this.phase * 1.4));
        const mid = Math.exp(-Math.pow((norm - 0.38) * 3.8, 2)) * (0.35 + 0.28 * Math.cos(this.phase * 1.9 + i * 0.15));
        const high = Math.exp(-Math.pow((norm - 0.78) * 5.0, 2)) * (0.22 + 0.2 * Math.sin(this.phase * 2.7 + i * 0.3));
        const waveL = Math.max(0, Math.min(1, bass + mid + high + 0.08 * Math.sin(this.phase + i * 0.28)));
        const waveR = Math.max(0, Math.min(1, bass * 0.96 + mid * 1.04 + high + 0.08 * Math.cos(this.phase * 1.08 + i * 0.26)));
        out[i] = Number(waveL.toFixed(4));
        out[64 + i] = Number(waveR.toFixed(4));
      }
      this.onFrame(out);
    }, 33);
  }

  async _initMic(deviceId = '') {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(t('audioNoGetUserMedia'));
    }
    const audioConstraint = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false
    };
    if (deviceId) {
      audioConstraint.deviceId = { exact: deviceId };
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const src = ctx.createMediaStreamSource(stream);
    const splitter = ctx.createChannelSplitter(2);
    const analyserL = ctx.createAnalyser();
    const analyserR = ctx.createAnalyser();
    analyserL.fftSize = 2048;
    analyserR.fftSize = 2048;
    analyserL.smoothingTimeConstant = 0.65;
    analyserR.smoothingTimeConstant = 0.65;

    src.connect(splitter);
    splitter.connect(analyserL, 0);
    // Mono mics only have channel 0; fall back gracefully
    try {
      splitter.connect(analyserR, 1);
    } catch (_) {
      splitter.connect(analyserR, 0);
    }

    this.micStream = stream;
    this.audioCtx = ctx;
    this.analyserL = analyserL;
    this.analyserR = analyserR;
    this.freqBufL = new Uint8Array(analyserL.frequencyBinCount);
    this.freqBufR = new Uint8Array(analyserR.frequencyBinCount);
  }

  _startMicLoop() {
    const sampleRate = this.audioCtx?.sampleRate || 48000;
    const binCount = this.freqBufL.length;
    const nyquist = sampleRate / 2;

    this.timerId = setInterval(() => {
      if (this.paused || document.visibilityState === 'hidden') return;
      this.analyserL.getByteFrequencyData(this.freqBufL);
      this.analyserR.getByteFrequencyData(this.freqBufR);

      for (let band = 0; band < 64; band++) {
        const fMin = 24 * Math.pow(18000 / 24, band / 64);
        const fMax = 24 * Math.pow(18000 / 24, (band + 1) / 64);
        const idx0 = Math.max(0, Math.floor((fMin / nyquist) * binCount));
        const idx1 = Math.min(binCount - 1, Math.max(idx0, Math.ceil((fMax / nyquist) * binCount)));

        let sumL = 0;
        let sumR = 0;
        const n = idx1 - idx0 + 1;
        for (let k = idx0; k <= idx1; k++) {
          sumL += this.freqBufL[k];
          sumR += this.freqBufR[k];
        }
        const rawL = Math.min(1, (sumL / n / 255) * 1.45);
        const rawR = Math.min(1, (sumR / n / 255) * 1.45);

        this.smoothed[band] = this.smoothed[band] * 0.45 + rawL * 0.55;
        this.smoothed[64 + band] = this.smoothed[64 + band] * 0.45 + rawR * 0.55;
      }

      this.onFrame(this.smoothed.slice());
    }, 33);
  }

  _stopLoop() {
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  _releaseMic() {
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        try { track.stop(); } catch (_) {}
      }
      this.micStream = null;
    }
    if (this.audioCtx) {
      try { this.audioCtx.close(); } catch (_) {}
      this.audioCtx = null;
    }
    this.analyserL = null;
    this.analyserR = null;
  }

  destroy() {
    this._stopLoop();
    this._releaseMic();
  }
}
