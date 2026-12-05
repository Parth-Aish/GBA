/**
 * audio_worklet.js — Glitch-free AudioWorkletProcessor with internal stereo ring buffer.
 * Consumes interleaved Float32 stereo PCM frames posted from console.js.
 */

const RING_FRAMES = 16384; // ~371 ms at 44.1 kHz

class GbaAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ringL = new Float32Array(RING_FRAMES);
    this.ringR = new Float32Array(RING_FRAMES);
    this.readPtr = 0;
    this.writePtr = 0;
    this.count = 0;
    this.muted = false;
    this.lastL = 0;
    this.lastR = 0;

    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === "samples" && msg.buffer) {
        const interleaved = new Float32Array(msg.buffer);
        const frames = Math.floor(interleaved.length / 2);
        for (let i = 0; i < frames; i++) {
          if (this.count >= RING_FRAMES) {
            // Drop oldest frame on overflow to keep latency bounded
            this.readPtr = (this.readPtr + 1) % RING_FRAMES;
            this.count--;
          }
          this.ringL[this.writePtr] = interleaved[i * 2];
          this.ringR[this.writePtr] = interleaved[i * 2 + 1];
          this.writePtr = (this.writePtr + 1) % RING_FRAMES;
          this.count++;
        }
      } else if (msg.type === "clear") {
        this.readPtr = 0;
        this.writePtr = 0;
        this.count = 0;
        this.lastL = 0;
        this.lastR = 0;
      } else if (msg.type === "mute") {
        this.muted = Boolean(msg.muted);
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const chL = out[0];
    const chR = out[1] || out[0];
    const len = chL.length;

    if (this.muted) {
      // Drain buffer silently so latency doesn't build up while muted
      const drain = Math.min(len, this.count);
      this.readPtr = (this.readPtr + drain) % RING_FRAMES;
      this.count -= drain;
      chL.fill(0);
      if (chR !== chL) chR.fill(0);
      this.lastL = 0;
      this.lastR = 0;
      return true;
    }

    for (let i = 0; i < len; i++) {
      if (this.count > 0) {
        const l = this.ringL[this.readPtr];
        const r = this.ringR[this.readPtr];
        this.readPtr = (this.readPtr + 1) % RING_FRAMES;
        this.count--;
        this.lastL = l;
        this.lastR = r;
        chL[i] = l;
        if (chR !== chL) chR[i] = r;
      } else {
        // Gentle exponential decay on underrun prevents audible clicks
        this.lastL *= 0.92;
        this.lastR *= 0.92;
        chL[i] = this.lastL;
        if (chR !== chL) chR[i] = this.lastR;
      }
    }
    return true;
  }
}

registerProcessor("gba-audio-processor", GbaAudioProcessor);
