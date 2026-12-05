/**
 * ps5_audio.js — Pure Web Audio API PS5 Soundscape Engine.
 * Tuned to emulate PlayStation 5's warm spatial atmosphere, rounded marimba/glass
 * navigation ticks, crystalline confirm chimes, and sub-bass launch swells.
 */

export class PS5SoundEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.reverbSend = null;
    this.muted = false;
    this.sfxEnabled = true;
    this.unlocked = false;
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
    comp.threshold.value = -16;
    comp.ratio.value = 3;
    comp.connect(ctx.destination);

    const master = ctx.createGain();
    master.gain.value = this.muted || !this.sfxEnabled ? 0 : 0.78;
    master.connect(comp);

    // Warm PS5-like hall reverb (2.1s smooth exponential tail, gentle low-pass)
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * 2.1);
    const ir = ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const decay = Math.pow(1 - i / len, 2.9);
        const white = (Math.random() * 2 - 1) * decay;
        lp = lp * 0.65 + white * 0.35;
        data[i] = lp * 0.5;
      }
    }
    const convolver = ctx.createConvolver();
    convolver.buffer = ir;

    const wet = ctx.createGain();
    wet.gain.value = 0.34;
    convolver.connect(wet);
    wet.connect(master);

    this.ctx = ctx;
    this.master = master;
    this.reverbSend = convolver;
    return ctx;
  }

  async unlock() {
    const ctx = this._ensureContext();
    if (!ctx) return false;
    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {
        return false;
      }
    }
    this.unlocked = ctx.state === "running";
    return this.unlocked;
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
    const target = this.muted || !this.sfxEnabled ? 0.0 : 0.78;
    this.master.gain.setTargetAtTime(target, this.ctx.currentTime, 0.04);
  }

  _tone({ freq, endFreq = null, type = "sine", dur = 0.2, gain = 0.14, delay = 0, pan = 0, attack = 0.006, lpHz = 0, wet = true }) {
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

    let chain = osc;
    if (lpHz > 0) {
      const filt = ctx.createBiquadFilter();
      filt.type = "lowpass";
      filt.frequency.setValueAtTime(lpHz, t0);
      chain.connect(filt);
      chain = filt;
    }
    chain.connect(env);

    let outNode = env;
    if (ctx.createStereoPanner && pan !== 0) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, pan));
      env.connect(panner);
      outNode = panner;
    }

    outNode.connect(this.master);
    if (wet && this.reverbSend) outNode.connect(this.reverbSend);

    osc.start(t0);
    osc.stop(t0 + dur + 0.04);
  }

  playStartup() {
    // PS5 login chime: warm D-major-9th deep swell + delicate crystal harmonic shimmer
    this._tone({ freq: 73.42, endFreq: 146.83, type: "sine", dur: 1.9, gain: 0.22, attack: 0.12 });
    this._tone({ freq: 293.66, type: "sine", dur: 2.0, gain: 0.08, delay: 0.06, attack: 0.08, lpHz: 900 });
    this._tone({ freq: 440.0, type: "sine", dur: 1.8, gain: 0.07, delay: 0.16, pan: -0.22, attack: 0.04 });
    this._tone({ freq: 659.25, type: "sine", dur: 1.7, gain: 0.065, delay: 0.28, pan: 0.22, attack: 0.03 });
    this._tone({ freq: 739.99, type: "sine", dur: 1.8, gain: 0.055, delay: 0.4, pan: -0.1, attack: 0.03 });
    this._tone({ freq: 1174.66, type: "sine", dur: 1.9, gain: 0.04, delay: 0.54, pan: 0.14, attack: 0.03 });
  }

  startAmbience() {
    const ctx = this._ensureContext();
    if (!ctx || this.ambienceNodes) return;

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 320;
    filter.Q.value = 0.7;

    // Slow breathing LFO modulating filter cutoff like PS5 home ambience
    const lfo = ctx.createOscillator();
    lfo.type = "sine";
    lfo.frequency.value = 0.09;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 95;
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);
    lfo.start();

    const ambGain = ctx.createGain();
    ambGain.gain.setValueAtTime(0.0001, ctx.currentTime);
    ambGain.gain.linearRampToValueAtTime(0.052, ctx.currentTime + 2.2);

    filter.connect(ambGain);
    ambGain.connect(this.master);
    if (this.reverbSend) ambGain.connect(this.reverbSend);

    // Serene Dmaj9 chord (D3, A3, E4, F#4)
    const freqs = [146.83, 220.0, 329.63, 369.99];
    const oscs = freqs.map((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx < 2 ? "sine" : "triangle";
      osc.frequency.value = f;
      osc.detune.value = (idx - 1.5) * 3.5;
      osc.connect(filter);
      osc.start();
      return osc;
    });

    this.ambienceGain = ambGain;
    this.ambienceNodes = { oscs, filter, lfo, lfoGain };
  }

  stopAmbience() {
    if (!this.ctx || !this.ambienceNodes || !this.ambienceGain) return;
    const now = this.ctx.currentTime;
    const nodes = this.ambienceNodes;
    const g = this.ambienceGain;
    this.ambienceNodes = null;
    this.ambienceGain = null;

    g.gain.cancelScheduledValues(now);
    g.gain.setTargetAtTime(0.0001, now, 0.2);
    setTimeout(() => {
      nodes.oscs.forEach((o) => {
        try { o.stop(); o.disconnect(); } catch {}
      });
      try {
        nodes.lfo.stop();
        nodes.lfo.disconnect();
        nodes.lfoGain.disconnect();
        nodes.filter.disconnect();
        g.disconnect();
      } catch {}
    }, 900);
  }

  playMove(direction = 0) {
    // Authentic PS5 soft rounded wood/glass marimba tick (very short, zero harshness)
    const pan = direction < 0 ? -0.28 : direction > 0 ? 0.28 : 0;
    this._tone({ freq: 540, endFreq: 270, type: "sine", dur: 0.026, gain: 0.13, pan, attack: 0.0015, lpHz: 1100, wet: false });
    this._tone({ freq: 1180, endFreq: 760, type: "sine", dur: 0.018, gain: 0.035, pan, attack: 0.001, wet: true });
  }

  playSelect() {
    // PS5 gentle confirm bell
    this._tone({ freq: 659.25, type: "sine", dur: 0.18, gain: 0.1, attack: 0.004, lpHz: 2400 });
    this._tone({ freq: 987.77, type: "sine", dur: 0.28, gain: 0.065, delay: 0.03, attack: 0.004 });
  }

  playLaunch() {
    // Deep PS5 launch swell + resonant harmonic chord
    this.stopAmbience();
    this._tone({ freq: 98, endFreq: 42, type: "sine", dur: 0.55, gain: 0.24, attack: 0.012 });
    this._tone({ freq: 440, type: "sine", dur: 0.5, gain: 0.1, delay: 0.03, pan: -0.2 });
    this._tone({ freq: 659.25, type: "sine", dur: 0.65, gain: 0.09, delay: 0.09, pan: 0.2 });
    this._tone({ freq: 1174.66, type: "sine", dur: 0.85, gain: 0.06, delay: 0.16 });
  }

  playMenuOpen() {
    // PS button Control Center breath sweep
    this._tone({ freq: 329.63, endFreq: 659.25, type: "sine", dur: 0.18, gain: 0.1, attack: 0.008, lpHz: 1600 });
    this._tone({ freq: 880, type: "sine", dur: 0.34, gain: 0.06, delay: 0.05 });
  }

  playMenuClose() {
    this._tone({ freq: 659.25, endFreq: 329.63, type: "sine", dur: 0.15, gain: 0.09, attack: 0.005, lpHz: 1500 });
  }

  playTrophy() {
    // PS5 Trophy / Notification crystal chime
    this._tone({ freq: 987.77, type: "sine", dur: 0.38, gain: 0.085, pan: -0.15 });
    this._tone({ freq: 1479.98, type: "sine", dur: 0.58, gain: 0.09, delay: 0.09, pan: 0.15 });
  }

  playSave() {
    this._tone({ freq: 739.99, type: "sine", dur: 0.24, gain: 0.09 });
    this._tone({ freq: 1174.66, type: "sine", dur: 0.42, gain: 0.09, delay: 0.07 });
  }

  playBack() {
    // Soft PS5 back thud
    this._tone({ freq: 293.66, endFreq: 196.0, type: "sine", dur: 0.11, gain: 0.1, attack: 0.003, lpHz: 900 });
  }
}
