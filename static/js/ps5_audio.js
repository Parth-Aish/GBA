/**
 * ps5_audio.js — Pure Web Audio API PS5-Inspired Spatial Soundscape & UI SFX.
 * Zero external audio files; generates impulse-response reverb, home ambience,
 * spatial carousel ticks, boot chime, launch whoosh, and trophy pings on-device.
 */

export class PS5SoundEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.reverbSend = null;
    this.muted = false;
    this.sfxEnabled = true;
    this.ambienceNodes = null;
    this.ambienceGain = null;
  }

  _ensureContext() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;

    const ctx = new AC();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 3;
    comp.connect(ctx.destination);

    const master = ctx.createGain();
    master.gain.value = this.muted || !this.sfxEnabled ? 0 : 0.72;
    master.connect(comp);

    // Synthesize airy 1.6s stereo hall impulse response
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * 1.6);
    const ir = ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const decay = Math.pow(1 - i / len, 2.6);
        data[i] = (Math.random() * 2 - 1) * decay * 0.45;
      }
    }
    const convolver = ctx.createConvolver();
    convolver.buffer = ir;
    const wet = ctx.createGain();
    wet.gain.value = 0.28;
    convolver.connect(wet);
    wet.connect(master);

    this.ctx = ctx;
    this.master = master;
    this.reverbSend = convolver;
    return ctx;
  }

  unlock() {
    return this._ensureContext();
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    this._syncMasterGain();
  }

  setSfxEnabled(enabled) {
    this.sfxEnabled = Boolean(enabled);
    this._syncMasterGain();
  }

  _syncMasterGain() {
    if (!this.ctx || !this.master) return;
    const target = this.muted || !this.sfxEnabled ? 0.0 : 0.72;
    this.master.gain.setTargetAtTime(target, this.ctx.currentTime, 0.04);
  }

  _tone({ freq, endFreq = null, type = "sine", dur = 0.2, gain = 0.14, delay = 0, pan = 0, attack = 0.008, wet = true }) {
    const ctx = this._ensureContext();
    if (!ctx || this.muted || !this.sfxEnabled) return;

    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
    }

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(gain, t0 + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    let outNode = env;
    if (ctx.createStereoPanner && pan !== 0) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, pan));
      env.connect(panner);
      outNode = panner;
    }

    osc.connect(env);
    outNode.connect(this.master);
    if (wet && this.reverbSend) outNode.connect(this.reverbSend);

    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }

  playStartup() {
    // Deep warm bass + shimmering PS5-inspired major-9th bell sweep
    this._tone({ freq: 65.41, endFreq: 130.81, type: "sine", dur: 1.4, gain: 0.22, attack: 0.08 });
    this._tone({ freq: 261.63, type: "triangle", dur: 1.6, gain: 0.09, delay: 0.04, attack: 0.05 });
    this._tone({ freq: 392.0, type: "sine", dur: 1.5, gain: 0.08, delay: 0.14, pan: -0.25, attack: 0.03 });
    this._tone({ freq: 587.33, type: "sine", dur: 1.4, gain: 0.075, delay: 0.24, pan: 0.25, attack: 0.02 });
    this._tone({ freq: 783.99, type: "sine", dur: 1.5, gain: 0.065, delay: 0.34, pan: -0.1, attack: 0.02 });
    this._tone({ freq: 1046.5, type: "sine", dur: 1.7, gain: 0.05, delay: 0.46, pan: 0.15, attack: 0.02 });
  }

  startAmbience() {
    const ctx = this._ensureContext();
    if (!ctx || this.ambienceNodes) return;

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 380;

    const ambGain = ctx.createGain();
    ambGain.gain.setValueAtTime(0.0001, ctx.currentTime);
    ambGain.gain.linearRampToValueAtTime(0.045, ctx.currentTime + 1.8);

    filter.connect(ambGain);
    ambGain.connect(this.master);
    if (this.reverbSend) ambGain.connect(this.reverbSend);

    // Subtle warm pad chord (C3, G3, D4, E4)
    const freqs = [130.81, 196.0, 293.66, 329.63];
    const oscs = freqs.map((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx === 0 ? "sine" : "triangle";
      osc.frequency.value = f;
      osc.detune.value = (idx - 1.5) * 4;
      osc.connect(filter);
      osc.start();
      return osc;
    });

    this.ambienceGain = ambGain;
    this.ambienceNodes = { oscs, filter };
  }

  stopAmbience() {
    if (!this.ctx || !this.ambienceNodes || !this.ambienceGain) return;
    const now = this.ctx.currentTime;
    const nodes = this.ambienceNodes;
    const g = this.ambienceGain;
    this.ambienceNodes = null;
    this.ambienceGain = null;

    g.gain.cancelScheduledValues(now);
    g.gain.setTargetAtTime(0.0001, now, 0.18);
    setTimeout(() => {
      nodes.oscs.forEach((o) => {
        try { o.stop(); o.disconnect(); } catch {}
      });
      try { nodes.filter.disconnect(); g.disconnect(); } catch {}
    }, 800);
  }

  playMove(direction = 0) {
    // Glassy tactile click with subtle left/right spatial pan
    const pan = direction < 0 ? -0.32 : direction > 0 ? 0.32 : 0;
    this._tone({ freq: 880, endFreq: 520, type: "sine", dur: 0.048, gain: 0.11, pan, attack: 0.002, wet: false });
    this._tone({ freq: 1420, endFreq: 980, type: "triangle", dur: 0.032, gain: 0.045, pan, attack: 0.002 });
  }

  playSelect() {
    this._tone({ freq: 660, endFreq: 990, type: "sine", dur: 0.14, gain: 0.12, attack: 0.004 });
    this._tone({ freq: 1320, type: "sine", dur: 0.22, gain: 0.06, delay: 0.04, attack: 0.004 });
  }

  playLaunch() {
    this.stopAmbience();
    this._tone({ freq: 110, endFreq: 55, type: "sine", dur: 0.45, gain: 0.22, attack: 0.01 });
    this._tone({ freq: 523.25, type: "sine", dur: 0.45, gain: 0.11, delay: 0.03, pan: -0.2 });
    this._tone({ freq: 783.99, type: "sine", dur: 0.55, gain: 0.1, delay: 0.09, pan: 0.2 });
    this._tone({ freq: 1046.5, type: "triangle", dur: 0.65, gain: 0.08, delay: 0.16 });
  }

  playMenuOpen() {
    this._tone({ freq: 380, endFreq: 760, type: "sine", dur: 0.16, gain: 0.11, attack: 0.006 });
    this._tone({ freq: 987.77, type: "sine", dur: 0.28, gain: 0.07, delay: 0.05 });
  }

  playMenuClose() {
    this._tone({ freq: 740, endFreq: 360, type: "sine", dur: 0.15, gain: 0.1, attack: 0.005 });
  }

  playTrophy() {
    this._tone({ freq: 1174.66, type: "sine", dur: 0.34, gain: 0.09, pan: -0.15 });
    this._tone({ freq: 1567.98, type: "sine", dur: 0.52, gain: 0.1, delay: 0.09, pan: 0.15 });
  }

  playSave() {
    this._tone({ freq: 783.99, type: "triangle", dur: 0.2, gain: 0.1 });
    this._tone({ freq: 1174.66, type: "sine", dur: 0.36, gain: 0.1, delay: 0.08 });
  }

  playBack() {
    this._tone({ freq: 340, endFreq: 210, type: "sine", dur: 0.13, gain: 0.1, attack: 0.004 });
  }
}
