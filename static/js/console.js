/**
 * console.js — PS5 Console OS, Built-in Free-For-All Homebrew Arcade,
 * PS5 Web Audio Soundscape, Particle Backdrop, IndexedDB Library,
 * @thenick775/mgba-wasm@2.6.0 Adapter, & Unified Input Fusion.
 */

import { GbaNetClient, renderQRToCanvas } from "/static/js/net.js";
import { PS5SoundEngine } from "/static/js/ps5_audio.js";
import { getGameIconSvg } from "/static/js/artwork.js";
import { FirebaseVaultClient, base64ToUint8, resizeCoverToWebP } from "/static/js/vault.js";
import mGBA from "/static/core/mgba.js";

export const GBA_KEY = {
  A: 0x001,
  B: 0x002,
  SELECT: 0x004,
  START: 0x008,
  RIGHT: 0x010,
  LEFT: 0x020,
  UP: 0x040,
  DOWN: 0x080,
  R: 0x100,
  L: 0x200,
};

const KEY_TO_MGBA_NAME = [
  [GBA_KEY.A, "a"],
  [GBA_KEY.B, "b"],
  [GBA_KEY.SELECT, "select"],
  [GBA_KEY.START, "start"],
  [GBA_KEY.RIGHT, "right"],
  [GBA_KEY.LEFT, "left"],
  [GBA_KEY.UP, "up"],
  [GBA_KEY.DOWN, "down"],
  [GBA_KEY.R, "r"],
  [GBA_KEY.L, "l"],
];

// Original, legal, free-for-all GBA homebrew games built into static/homebrew/
const FREE_HOMEBREW_CATALOG = [
  {
    id: "__hb_neon_breaker__",
    kind: "homebrew",
    filename: "neon_breaker.gba",
    url: "/static/homebrew/neon_breaker.gba",
    name: "Neon Breaker",
    headerTitle: "FREE ARCADE",
    shortCode: "NB",
    description: "60 FPS Neon Brick Breaker with GBA chiptune SFX. Left/Right to steer, A to launch, B to dash.",
    hue: 196,
    size: 32768,
  },
  {
    id: "__hb_star_runner__",
    kind: "homebrew",
    filename: "star_runner.gba",
    url: "/static/homebrew/star_runner.gba",
    name: "Star Runner",
    headerTitle: "FREE ARCADE",
    shortCode: "SR",
    description: "60 FPS Space Meteor Dodger. D-Pad to pilot, hold A for thruster boost, Start to reset.",
    hue: 268,
    size: 32768,
  },
  {
    id: "__hb_pad_tester__",
    kind: "homebrew",
    filename: "pad_tester.gba",
    url: "/static/homebrew/pad_tester.gba",
    name: "DualSense Pad Test",
    headerTitle: "DIAGNOSTIC",
    shortCode: "PT",
    description: "Interactive hardware button & chiptune verifier for Phone DualSense, Keyboard, and Gamepads.",
    hue: 326,
    size: 32768,
  },
];

function uint8ToBase64(bytes) {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

// ============================================================================
// 1. INDEXEDDB LIBRARY, PLAYTIME & SAVE-STATE THUMBNAIL STORE
// ============================================================================

class ConsoleDB {
  constructor() {
    this.db = null;
  }

  async open() {
    if (this.db) return this.db;
    this.db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("gba_console_db", 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("roms")) {
          db.createObjectStore("roms", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("saves")) {
          db.createObjectStore("saves", { keyPath: "romId" });
        }
        if (!db.objectStoreNames.contains("states")) {
          db.createObjectStore("states", { keyPath: "romId" });
        }
        if (!db.objectStoreNames.contains("playtime")) {
          db.createObjectStore("playtime", { keyPath: "romId" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.db;
  }

  _tx(storeName, mode = "readonly") {
    return this.db.transaction(storeName, mode).objectStore(storeName);
  }

  _req(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async listRoms() {
    await this.open();
    const all = await this._req(this._tx("roms").getAll());
    return all
      .filter((r) => !String(r.id || "").startsWith("vault_cache__"))
      .sort((a, b) => (b.lastPlayedAt || b.addedAt) - (a.lastPlayedAt || a.addedAt));
  }

  async getRom(id) {
    await this.open();
    return this._req(this._tx("roms").get(id));
  }

  async putRom(record) {
    await this.open();
    await this._req(this._tx("roms", "readwrite").put(record));
  }

  async deleteRom(romId) {
    await this.open();
    await this._req(this._tx("roms", "readwrite").delete(romId));
    await this._req(this._tx("saves", "readwrite").delete(romId));
    await this._req(this._tx("states", "readwrite").delete(romId));
    await this._req(this._tx("playtime", "readwrite").delete(romId));
  }

  async getStateMeta(romId) {
    await this.open();
    return this._req(this._tx("states").get(romId));
  }

  async putStateMeta(romId, slot, thumbnailDataUrl) {
    await this.open();
    await this._req(
      this._tx("states", "readwrite").put({
        romId,
        slot,
        thumbnail: thumbnailDataUrl,
        savedAt: Date.now(),
      })
    );
  }

  async getPlaytimeMs(romId) {
    await this.open();
    const rec = await this._req(this._tx("playtime").get(romId));
    return rec?.totalMs || 0;
  }

  async addPlaytimeMs(romId, deltaMs) {
    await this.open();
    const cur = await this.getPlaytimeMs(romId);
    await this._req(
      this._tx("playtime", "readwrite").put({
        romId,
        totalMs: cur + Math.max(0, deltaMs),
      })
    );
  }
}

// ============================================================================
// 2. WEBGPU / WEBGL2 / 2D DISPLAY RENDERER & OFFICIAL mGBA-WASM ADAPTER
// ============================================================================

const WGSL_DISPLAY_SHADER = /* wgsl */ `
struct Uniforms {
  filterMode: f32,
  _pad: f32,
  outW: f32,
  outH: f32,
};

@group(0) @binding(0) var texSampler: sampler;
@group(0) @binding(1) var frameTex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> u: Uniforms;

struct VSOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};

@vertex
fn vsMain(@builtin(vertex_index) vid: u32) -> VSOut {
  var positions = array<vec2f, 3>(
    vec2f(-1.0, -1.0),
    vec2f( 3.0, -1.0),
    vec2f(-1.0,  3.0)
  );
  var uvs = array<vec2f, 3>(
    vec2f(0.0, 1.0),
    vec2f(2.0, 1.0),
    vec2f(0.0, -1.0)
  );
  var out: VSOut;
  out.pos = vec4f(positions[vid], 0.0, 1.0);
  out.uv = uvs[vid];
  return out;
}

@fragment
fn fsMain(@location(0) uv: vec2f) -> @location(0) vec4f {
  let clamped = clamp(uv, vec2f(0.0), vec2f(1.0));
  var col = textureSample(frameTex, texSampler, clamped).rgb;
  if (u.filterMode > 0.5 && u.filterMode < 1.5) {
    // Subtle LCD subpixel grid
    let cell = fract(clamped * vec2f(240.0, 160.0));
    let gx = smoothstep(0.0, 0.12, cell.x) * (1.0 - smoothstep(0.88, 1.0, cell.x));
    let gy = smoothstep(0.0, 0.12, cell.y) * (1.0 - smoothstep(0.88, 1.0, cell.y));
    col = col * (0.82 + 0.18 * gx * gy);
  } else if (u.filterMode >= 1.5) {
    // Subtle CRT scanlines
    let scan = 0.84 + 0.16 * sin(clamped.y * 160.0 * 6.2831853);
    col = col * scan;
  }
  return vec4f(col, 1.0);
}
`;

const GLSL_VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  vUv = vec2((gl_VertexID == 1) ? 2.0 : 0.0, (gl_VertexID == 2) ? -1.0 : 1.0);
  gl_Position = vec4(pos, 0.0, 1.0);
}`;

const GLSL_FS = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uTex;
uniform float uFilterMode;
out vec4 fragColor;
void main() {
  vec2 uv = clamp(vUv, 0.0, 1.0);
  vec3 col = texture(uTex, uv).rgb;
  if (uFilterMode > 0.5 && uFilterMode < 1.5) {
    vec2 cell = fract(uv * vec2(240.0, 160.0));
    float gx = smoothstep(0.0, 0.12, cell.x) * (1.0 - smoothstep(0.88, 1.0, cell.x));
    float gy = smoothstep(0.0, 0.12, cell.y) * (1.0 - smoothstep(0.88, 1.0, cell.y));
    col *= (0.82 + 0.18 * gx * gy);
  } else if (uFilterMode >= 1.5) {
    float scan = 0.84 + 0.16 * sin(uv.y * 160.0 * 6.2831853);
    col *= scan;
  }
  fragColor = vec4(col, 1.0);
}`;

class DisplayRenderer {
  constructor(displayCanvas, lcdOverlayEl) {
    this.canvas = displayCanvas;
    this.lcdOverlayEl = lcdOverlayEl;
    this.backendName = "Canvas2D";
    this.gpu = null;
    this.gl = null;
    this.ctx2d = null;
    this.lastOutW = 0;
    this.lastOutH = 0;
    this.lastFilter = -1;
  }

  async init() {
    if (await this._initWebGPU()) {
      this.backendName = "WebGPU";
      return this.backendName;
    }
    if (this._initWebGL2()) {
      this.backendName = "WebGL2";
      return this.backendName;
    }
    this._initCanvas2D();
    this.backendName = "Canvas2D";
    return this.backendName;
  }

  async _initWebGPU() {
    if (!navigator.gpu) return false;
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
      if (!adapter) return false;
      const device = await adapter.requestDevice();
      const context = this.canvas.getContext("webgpu");
      if (!context) return false;

      const format = navigator.gpu.getPreferredCanvasFormat();
      context.configure({ device, format, alphaMode: "opaque" });

      const texture = device.createTexture({
        size: [240, 160],
        format: "rgba8unorm",
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const sampler = device.createSampler({ magFilter: "nearest", minFilter: "nearest" });
      const uniformBuf = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      const shader = device.createShaderModule({ code: WGSL_DISPLAY_SHADER });
      const pipeline = device.createRenderPipeline({
        layout: "auto",
        vertex: { module: shader, entryPoint: "vsMain" },
        fragment: { module: shader, entryPoint: "fsMain", targets: [{ format }] },
        primitive: { topology: "triangle-list" },
      });
      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: sampler },
          { binding: 1, resource: texture.createView() },
          { binding: 2, resource: { buffer: uniformBuf } },
        ],
      });

      device.lost.then(() => {
        this.gpu = null;
        if (this._initWebGL2()) this.backendName = "WebGL2";
        else {
          this._initCanvas2D();
          this.backendName = "Canvas2D";
        }
      });

      this.gpu = {
        device,
        context,
        texture,
        uniformBuf,
        uniformData: new Float32Array(4),
        pipeline,
        bindGroup,
      };
      return true;
    } catch {
      return false;
    }
  }

  _initWebGL2() {
    try {
      const gl = this.canvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        desynchronized: true,
        preserveDrawingBuffer: false,
      });
      if (!gl) return false;

      const compile = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) return null;
        return s;
      };
      const vs = compile(gl.VERTEX_SHADER, GLSL_VS);
      const fs = compile(gl.FRAGMENT_SHADER, GLSL_FS);
      if (!vs || !fs) return false;
      const prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;

      const vao = gl.createVertexArray();
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 240, 160, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

      this.gl = {
        gl,
        prog,
        vao,
        tex,
        uFilter: gl.getUniformLocation(prog, "uFilterMode"),
      };
      return true;
    } catch {
      return false;
    }
  }

  _initCanvas2D() {
    this.ctx2d = this.canvas.getContext("2d", { alpha: false, desynchronized: true });
    if (this.ctx2d) this.ctx2d.imageSmoothingEnabled = false;
  }

  _syncOutputSize(isGpuShader) {
    if (!isGpuShader) {
      if (this.canvas.width !== 240 || this.canvas.height !== 160) {
        this.canvas.width = 240;
        this.canvas.height = 160;
      }
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.min(1440, Math.max(240, Math.round(rect.width * dpr)));
    const h = Math.min(960, Math.max(160, Math.round(rect.height * dpr)));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  present(sourceCanvas, filterMode = 0) {
    if (this.gpu) {
      this._syncOutputSize(true);
      this.lcdOverlayEl?.classList.add("hidden");
      const { device, context, texture, uniformBuf, uniformData, pipeline, bindGroup } = this.gpu;
      try {
        device.queue.copyExternalImageToTexture(
          { source: sourceCanvas },
          { texture },
          { width: 240, height: 160 }
        );
        if (
          this.lastFilter !== filterMode ||
          this.lastOutW !== this.canvas.width ||
          this.lastOutH !== this.canvas.height
        ) {
          uniformData[0] = filterMode;
          uniformData[2] = this.canvas.width;
          uniformData[3] = this.canvas.height;
          device.queue.writeBuffer(uniformBuf, 0, uniformData);
          this.lastFilter = filterMode;
          this.lastOutW = this.canvas.width;
          this.lastOutH = this.canvas.height;
        }
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: context.getCurrentTexture().createView(),
              loadOp: "clear",
              clearValue: { r: 0, g: 0, b: 0, a: 1 },
              storeOp: "store",
            },
          ],
        });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.draw(3);
        pass.end();
        device.queue.submit([encoder.finish()]);
        return;
      } catch {
        this.gpu = null;
        if (this._initWebGL2()) this.backendName = "WebGL2";
        else {
          this._initCanvas2D();
          this.backendName = "Canvas2D";
        }
      }
    }

    if (this.gl) {
      this._syncOutputSize(true);
      this.lcdOverlayEl?.classList.add("hidden");
      const { gl, prog, vao, tex, uFilter } = this.gl;
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.useProgram(prog);
      gl.bindVertexArray(vao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
      gl.uniform1f(uFilter, filterMode);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return;
    }

    if (this.ctx2d) {
      this._syncOutputSize(false);
      this.ctx2d.imageSmoothingEnabled = false;
      this.ctx2d.drawImage(sourceCanvas, 0, 0, 240, 160);
      if (this.lcdOverlayEl) {
        this.lcdOverlayEl.classList.toggle("hidden", filterMode === 0);
        this.lcdOverlayEl.classList.toggle("is-scanlines", filterMode === 2);
      }
    }
  }
}

class EmulatorAdapter {
  constructor(canvas, onFrameCallback) {
    this.canvas = canvas;
    this.onFrameCallback = onFrameCallback;
    this.mod = null;
    this.ready = false;
    this.activeRomPath = null;
    this.pushedMask = 0;
    this._syncTimer = null;
  }

  async init() {
    if (this.ready) return true;
    const mod = await mGBA({ canvas: this.canvas });
    await mod.FSInit();
    mod.toggleInput(false);
    mod.setCoreSettings({
      allowOpposingDirections: true,
      audioBufferSize: 512,
      rewindEnable: true,
      rewindBufferCapacity: 600,
      rewindBufferInterval: 1,
      autoSaveStateEnable: false,
      restoreAutoSaveStateOnLoad: false,
    });
    mod.addCoreCallbacks({
      videoFrameEndedCallback: () => {
        if (this.onFrameCallback) this.onFrameCallback();
      },
      saveDataUpdatedCallback: () => {
        clearTimeout(this._syncTimer);
        this._syncTimer = setTimeout(() => {
          this.mod?.FSSync().catch(() => { });
        }, 400);
      },
    });
    this.mod = mod;
    this.ready = true;
    return true;
  }

  sanitizeFilename(romId, originalName) {
    const safeBase = (originalName || "game")
      .replace(/[^a-zA-Z0-9._-]/g, "_")
      .replace(/\.(gba|bin)$/i, "");
    const shortHash = Array.from(romId).reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 0).toString(16);
    return `${safeBase}_${shortHash}.gba`;
  }

  async loadRom(romRecord) {
    await this.init();
    this.releaseAllKeys();

    let bytes;
    if (romRecord.bytes) {
      bytes = new Uint8Array(romRecord.bytes);
    } else if (romRecord.kind === "vault") {
      const cacheId = `vault_cache__${romRecord.gameId}`;
      const cached = await db.getRom(cacheId);
      if (cached?.bytes) {
        bytes = new Uint8Array(cached.bytes);
      } else {
        showToast(`Downloading "${romRecord.name}" from Vault...`, false);
        bytes = await vault.downloadGameRom(romRecord.gameId, romRecord.chunkCount, romRecord.sizeBytes);
        await db.putRom({
          id: cacheId,
          name: romRecord.name,
          coverDataUrl: romRecord.coverDataUrl || "",
          bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
          addedAt: Date.now(),
        });
      }
    } else if (romRecord.url) {
      const res = await fetch(romRecord.url);
      if (!res.ok) throw new Error(`Failed to fetch ${romRecord.url}`);
      bytes = new Uint8Array(await res.arrayBuffer());
    } else {
      throw new Error("No ROM bytes or URL provided.");
    }

    const paths = this.mod.filePaths();
    const safeName = this.sanitizeFilename(romRecord.id, romRecord.filename || `${romRecord.name}.gba`);
    const romPath = `${paths.gamePath}/${safeName}`;

    this.mod.FS.writeFile(romPath, bytes);
    if (romRecord.kind === "vault" && romRecord.saveBase64) {
      const savePath = `${paths.savePath}/${safeName.replace(/\.gba$/i, ".sav")}`;
      this.mod.FS.writeFile(savePath, base64ToUint8(romRecord.saveBase64));
    }
    const loaded = this.mod.loadGame(romPath);
    if (!loaded) {
      throw new Error("mGBA failed to load ROM.");
    }
    this.activeRomPath = romPath;
    await this.unlockAudio();
    return loaded;
  }

  getSaveBytes() {
    if (!this.mod) return null;
    try {
      return this.mod.getSave();
    } catch {
      return null;
    }
  }

  async unlockAudio() {
    if (!this.mod) return;
    try {
      const ac = this.mod.SDL2?.audioContext;
      if (ac && ac.state === "suspended") {
        await ac.resume();
      }
      this.mod.resumeAudio();
    } catch { }
  }

  setKeys(nextMask) {
    if (!this.mod || !this.ready) return;
    const masked = nextMask & 0x3ff;
    if (masked === this.pushedMask) return;
    const changed = masked ^ this.pushedMask;
    for (const [bit, name] of KEY_TO_MGBA_NAME) {
      if (changed & bit) {
        if (masked & bit) this.mod.buttonPress(name);
        else this.mod.buttonUnpress(name);
      }
    }
    this.pushedMask = masked;
  }

  releaseAllKeys() {
    if (!this.mod || !this.ready) return;
    for (const [bit, name] of KEY_TO_MGBA_NAME) {
      if (this.pushedMask & bit) {
        this.mod.buttonUnpress(name);
      }
    }
    this.pushedMask = 0;
  }

  pause() {
    if (!this.mod) return;
    this.releaseAllKeys();
    this.mod.pauseGame();
  }

  resume() {
    if (!this.mod) return;
    this.unlockAudio();
    this.mod.resumeGame();
  }

  setSpeed(multiplier) {
    if (!this.mod) return;
    this.mod.setFastForwardMultiplier(multiplier);
  }

  setMuted(muted) {
    if (!this.mod) return;
    this.mod.setVolume(muted ? 0.0 : 1.0);
    if (muted) this.mod.pauseAudio();
    else this.mod.resumeAudio();
  }

  setRewind(enabled) {
    if (!this.mod) return;
    this.mod.toggleRewind(Boolean(enabled));
  }

  captureThumbnailDataUrl() {
    if (!this.mod) return "";
    try {
      const name = "quick_thumb.png";
      const ok = this.mod.screenshot(name);
      if (ok) {
        const fullPath = `${this.mod.filePaths().screenshotsPath}/${name}`;
        const pngBytes = this.mod.FS.readFile(fullPath);
        return `data:image/png;base64,${uint8ToBase64(pngBytes)}`;
      }
    } catch { }
    try {
      return this.canvas.toDataURL("image/png");
    } catch {
      return "";
    }
  }

  async quickSave(slot = 0) {
    if (!this.mod) return false;
    const ok = this.mod.saveState(slot);
    if (ok) {
      await this.mod.FSSync();
    }
    return ok;
  }

  quickLoad(slot = 0) {
    if (!this.mod) return false;
    return this.mod.loadState(slot);
  }

  async quitToHome() {
    if (!this.mod) return;
    this.releaseAllKeys();
    this.mod.toggleRewind(false);
    this.mod.setFastForwardMultiplier(1);
    try {
      this.mod.quitGame();
    } catch { }
    await this.mod.FSSync();
    this.activeRomPath = null;
  }
}

// ============================================================================
// 3. PS5 CONSOLE OS CONTROLLER + PARTICLES
// ============================================================================

const db = new ConsoleDB();
const net = new GbaNetClient("host");
const sfx = new PS5SoundEngine();
const vault = new FirebaseVaultClient();

const el = {
  ambientBg: document.getElementById("ambient-bg"),
  particlesCanvas: document.getElementById("ps5-particles"),
  sysTabs: Array.from(document.querySelectorAll(".sys-tab")),
  vaultBtn: document.getElementById("vault-btn"),
  sfxToggleBtn: document.getElementById("sfx-toggle-btn"),
  coreBadge: document.getElementById("core-badge"),
  inputBadge: document.getElementById("input-badge"),
  netBadge: document.getElementById("net-badge"),
  sysClock: document.getElementById("sys-clock"),
  pairingBadge: document.getElementById("pairing-badge"),
  pairingQr: document.getElementById("pairing-qr"),
  pairingCode: document.getElementById("pairing-code"),
  pairingUrl: document.getElementById("pairing-url"),
  dashboard: document.getElementById("dashboard"),
  carousel: document.getElementById("game-carousel"),
  heroTag: document.getElementById("hero-tag"),
  heroPlaytime: document.getElementById("hero-playtime"),
  heroTitle: document.getElementById("hero-title"),
  heroSubtitle: document.getElementById("hero-subtitle"),
  heroPrimaryBtn: document.getElementById("hero-primary-btn"),
  heroSecondaryBtn: document.getElementById("hero-secondary-btn"),
  heroStateCard: document.getElementById("hero-state-card"),
  heroStateThumb: document.getElementById("hero-state-thumb"),
  heroStateTime: document.getElementById("hero-state-time"),
  romFileInput: document.getElementById("rom-file-input"),
  gameStage: document.getElementById("game-stage"),
  emuCanvas: document.getElementById("gba-emu-canvas"),
  canvas: document.getElementById("gba-canvas"),
  lcdOverlay: document.getElementById("lcd-overlay"),
  hudFps: document.getElementById("hud-fps"),
  hudSpeed: document.getElementById("hud-speed"),
  hudTransport: document.getElementById("hud-transport"),
  hudMenuBtn: document.getElementById("hud-menu-btn"),
  controlCenter: document.getElementById("control-center"),
  ccGameName: document.getElementById("cc-game-name"),
  ccSavePreview: document.getElementById("cc-save-preview"),
  ccSaveThumb: document.getElementById("cc-save-thumb"),
  ccSaveTime: document.getElementById("cc-save-time"),
  ccSubLoad: document.getElementById("cc-sub-load"),
  ccSubRewind: document.getElementById("cc-sub-rewind"),
  ccSubSpeed: document.getElementById("cc-sub-speed"),
  ccSubFilter: document.getElementById("cc-sub-filter"),
  ccSubFps: document.getElementById("cc-sub-fps"),
  ccSubMute: document.getElementById("cc-sub-mute"),
  ccIconVault: document.getElementById("cc-icon-vault"),
  ccSubVault: document.getElementById("cc-sub-vault"),
  ccCards: Array.from(document.querySelectorAll("#cc-actions .cc-card")),
  vaultPinModal: document.getElementById("vault-pin-modal"),
  vaultPinDigits: Array.from(document.querySelectorAll("#vault-pin-row .pin-digit")),
  vaultPinKeys: Array.from(document.querySelectorAll("#vault-pin-keypad .pin-key")),
  vaultPinError: document.getElementById("vault-pin-error"),
  vaultPinCancel: document.getElementById("vault-pin-cancel"),
  vaultPinSubmit: document.getElementById("vault-pin-submit"),
  vaultModal: document.getElementById("vault-modal"),
  vaultUidLabel: document.getElementById("vault-uid-label"),
  vaultSyncBtn: document.getElementById("vault-sync-btn"),
  vaultLockBtn: document.getElementById("vault-lock-btn"),
  vaultTitleInput: document.getElementById("vault-title-input"),
  vaultRomLabel: document.getElementById("vault-rom-label"),
  vaultRomInput: document.getElementById("vault-rom-input"),
  vaultCoverLabel: document.getElementById("vault-cover-label"),
  vaultCoverInput: document.getElementById("vault-cover-input"),
  vaultProgressWrap: document.getElementById("vault-upload-progress-wrap"),
  vaultProgressBar: document.getElementById("vault-upload-progress-bar"),
  vaultUploadStatus: document.getElementById("vault-upload-status"),
  vaultCloseBtn: document.getElementById("vault-close-btn"),
  vaultUploadBtn: document.getElementById("vault-upload-btn"),
  toastStack: document.getElementById("toast-stack"),
};

const FILTER_MODES = ["Pixel Crisp", "Subtle LCD Grid", "CRT Scanlines"];
const FPS_MODES = ["Detailed", "Compact", "Hidden"];

const state = {
  booted: false,
  screen: "home", // "home" | "playing" | "menu"
  activeTab: "all", // "all" | "homebrew" | "user"
  homeZone: "carousel", // "topbar" | "carousel" | "hero"
  topbarIdx: 0,
  heroBtnIdx: 0,
  pinFocusIdx: 0,
  vaultModalIdx: 0,
  roms: [],
  vaultGames: [],
  selectedIndex: 0,
  ccIndex: 0,
  activeRom: null,
  sessionStartTs: 0,
  speed: 1,
  rewinding: false,
  filterIdx: 0,
  fpsModeIdx: 0, // 0: Detailed (FPS + ms + GPU), 1: Compact (FPS), 2: Hidden
  muted: false,
  sfxOn: true,
  keyboardMask: 0,
  phoneMask: 0,
  gamepadMask: 0,
  prevMergedMask: 0,
  prevMenuHome: false,
  fpsFrames: 0,
  fpsLastTs: performance.now(),
  lastVideoFrameTs: performance.now(),
  emaFrameMs: 16.67,
};

const renderer = new DisplayRenderer(el.canvas, el.lcdOverlay);

const emu = new EmulatorAdapter(el.emuCanvas, () => {
  const now = performance.now();
  const dt = now - state.lastVideoFrameTs;
  state.lastVideoFrameTs = now;
  if (dt > 1 && dt < 200) {
    state.emaFrameMs = state.emaFrameMs * 0.85 + dt * 0.15;
  }
  state.fpsFrames++;
  if (state.screen === "playing") {
    renderer.present(el.emuCanvas, state.filterIdx);
  }
});

// ============================================================================
// 4. PS5 STARDUST PARTICLES & BOOT SPLASH
// ============================================================================

const pCtx = el.particlesCanvas?.getContext("2d");
const particles = Array.from({ length: 42 }, (_, i) => ({
  x: Math.random(),
  y: Math.random(),
  r: 0.8 + Math.random() * 2.1,
  vx: (Math.random() - 0.5) * 0.00018,
  vy: -0.00008 - Math.random() * 0.00022,
  alpha: 0.15 + Math.random() * 0.45,
  gold: i % 3 === 0,
}));

function resizeParticlesCanvas() {
  if (!el.particlesCanvas) return;
  el.particlesCanvas.width = window.innerWidth;
  el.particlesCanvas.height = window.innerHeight;
}
resizeParticlesCanvas();
window.addEventListener("resize", resizeParticlesCanvas);

function renderParticles() {
  if (!pCtx || state.screen === "playing") return;
  const w = el.particlesCanvas.width;
  const h = el.particlesCanvas.height;
  pCtx.clearRect(0, 0, w, h);

  for (const p of particles) {
    p.x += p.vx;
    p.y += p.vy;
    if (p.y < -0.02) p.y = 1.02;
    if (p.x < -0.02) p.x = 1.02;
    if (p.x > 1.02) p.x = -0.02;

    pCtx.beginPath();
    pCtx.arc(p.x * w, p.y * h, p.r, 0, Math.PI * 2);
    pCtx.fillStyle = p.gold
      ? `rgba(251, 191, 36, ${p.alpha})`
      : `rgba(125, 211, 252, ${p.alpha})`;
    pCtx.fill();
  }
}

async function wakeConsole(playStartupChime = true) {
  if (state.booted) return;
  const ok = await sfx.unlock();
  await emu.unlockAudio();
  if (!ok) return;
  state.booted = true;
  if (el.sfxToggleBtn) {
    el.sfxToggleBtn.textContent = state.sfxOn ? "SFX: On" : "SFX: Off";
  }
  if (playStartupChime && state.sfxOn) {
    sfx.playStartup();
    if (state.screen === "home") sfx.startAmbience();
  }
}

el.sfxToggleBtn?.addEventListener("click", async () => {
  if (!state.booted) {
    await wakeConsole(true);
    return;
  }
  state.sfxOn = !state.sfxOn;
  sfx.setSfxEnabled(state.sfxOn);
  el.sfxToggleBtn.textContent = state.sfxOn ? "SFX: On" : "SFX: Off";
  if (state.sfxOn) {
    sfx.playSelect();
    if (state.screen === "home") sfx.startAmbience();
  } else {
    sfx.stopAmbience();
  }
});

function showToast(message, playSound = true) {
  const node = document.createElement("div");
  node.className = "toast";
  node.innerHTML = `<span class="toast-dot"></span><span class="toast-text"></span>`;
  node.querySelector(".toast-text").textContent = message;
  el.toastStack.appendChild(node);
  if (playSound && state.booted) sfx.playTrophy();
  setTimeout(() => node.remove(), 3400);
}

function hashHue(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % 360;
}

function parseRomTitle(bytes, filename) {
  let headerTitle = "";
  if (bytes.byteLength >= 0xac) {
    for (let i = 0xa0; i < 0xac; i++) {
      const ch = bytes[i];
      if (ch >= 0x20 && ch <= 0x7e) headerTitle += String.fromCharCode(ch);
    }
    headerTitle = headerTitle.trim();
  }
  const cleanName = filename.replace(/\.(gba|bin)$/i, "");
  return {
    name: cleanName,
    headerTitle: headerTitle || cleanName.slice(0, 12).toUpperCase(),
  };
}

function formatBytes(n) {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(n / 1024)} KB`;
}

function formatPlaytime(ms) {
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "New";
  if (mins < 60) return `${mins}m played`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m played`;
}

// ============================================================================
// 5. DASHBOARD, TABS & CAROUSEL RENDERING
// ============================================================================

function getCarouselItems() {
  const addTile = { kind: "add", id: "__add__", name: "Add ROM", headerTitle: "IMPORT", shortCode: "+", size: 0, hue: 202 };
  const userRoms = state.roms.map((r) => ({ kind: "rom", ...r }));
  const vaultItems = state.vaultGames.map((g) => ({
    kind: "vault",
    id: `vault__${g.gameId}`,
    gameId: g.gameId,
    name: g.title,
    filename: `${g.title}.gba`,
    headerTitle: "FIREBASE VAULT",
    coverDataUrl: g.coverDataUrl || "",
    chunkCount: g.chunkCount,
    sizeBytes: g.sizeBytes,
    size: g.sizeBytes,
    saveBase64: g.saveBase64 || "",
    hue: hashHue(g.title),
  }));
  if (state.activeTab === "homebrew") {
    return [...FREE_HOMEBREW_CATALOG];
  }
  if (state.activeTab === "user") {
    return [addTile, ...vaultItems, ...userRoms];
  }
  return [addTile, ...vaultItems, ...FREE_HOMEBREW_CATALOG, ...userRoms];
}

function switchTab(tabName) {
  if (state.activeTab === tabName) return;
  state.activeTab = tabName;
  el.sysTabs.forEach((t) => t.classList.toggle("is-active", t.dataset.tab === tabName));
  state.selectedIndex = tabName === "all" ? 1 : 0;
  sfx.playMove(1);
  renderDashboard();
}

el.sysTabs.forEach((btn) => {
  btn.addEventListener("click", () => {
    wakeConsole();
    switchTab(btn.dataset.tab);
  });
});

async function renderDashboard() {
  const items = getCarouselItems();
  if (state.selectedIndex >= items.length) state.selectedIndex = Math.max(0, items.length - 1);

  el.carousel.innerHTML = "";
  items.forEach((item, idx) => {
    const tile = document.createElement("button");
    tile.type = "button";
    tile.className = "game-tile" + (idx === state.selectedIndex ? " is-active" : "");
    tile.style.setProperty("--tile-hue", String(item.hue ?? 210));
    const badgeClass =
      item.kind === "homebrew"
        ? "tile-badge tile-badge-free"
        : item.kind === "vault"
          ? "tile-badge tile-badge-vault"
          : "tile-badge";
    const badgeText =
      item.kind === "add" ? "NEW" : item.kind === "homebrew" ? "FREE" : item.kind === "vault" ? "VAULT" : "ROM";

    if (item.coverDataUrl) {
      tile.innerHTML = `
        <img class="tile-cover-img" alt="" />
        <span class="tile-cover-scrim" aria-hidden="true"></span>
        <span class="${badgeClass}">${badgeText}</span>
        <span class="tile-name"></span>
      `;
      tile.querySelector(".tile-cover-img").src = item.coverDataUrl;
    } else {
      tile.innerHTML = `
        <span class="${badgeClass}">${badgeText}</span>
        <span class="tile-icon-box">${getGameIconSvg(item)}</span>
        <span class="tile-name"></span>
      `;
    }
    tile.querySelector(".tile-name").textContent = item.name;
    tile.addEventListener("click", () => {
      wakeConsole(true);
      if (state.selectedIndex !== idx) {
        const dir = idx > state.selectedIndex ? 1 : -1;
        state.selectedIndex = idx;
        sfx.playMove(dir);
        renderDashboard();
      } else {
        activateSelectedTile();
      }
    });
    el.carousel.appendChild(tile);
  });

  // Smoothly scroll carousel track to keep active tile comfortably framed
  const activeTile = el.carousel.children[state.selectedIndex];
  if (activeTile) {
    const offset = Math.max(0, activeTile.offsetLeft - 140);
    el.carousel.style.transform = `translateX(-${offset}px)`;
  }

  const active = items[state.selectedIndex];
  const hueA = active.hue ?? 205;
  const hueB = (hueA + 52) % 360;
  el.ambientBg.style.setProperty("--hue-a", String(hueA));
  el.ambientBg.style.setProperty("--hue-b", String(hueB));

  if (active.kind === "add") {
    el.heroTag.textContent = "BRING YOUR OWN ROM";
    el.heroPlaytime.classList.add("hidden");
    el.heroTitle.textContent = "Add a GBA ROM";
    el.heroSubtitle.textContent =
      "Select a .gba file from your computer, drag & drop onto this window, or beam one directly from your phone.";
    el.heroPrimaryBtn.querySelector("span").textContent = "Select .gba File";
    el.heroSecondaryBtn.classList.add("hidden");
    el.heroStateCard.classList.add("hidden");
    return;
  }

  if (active.kind === "homebrew") {
    el.heroTag.textContent = `FREE TO PLAY · ${active.headerTitle} · ${formatBytes(active.size)}`;
    el.heroTitle.textContent = active.name;
    el.heroSubtitle.textContent = active.description;
    el.heroPrimaryBtn.querySelector("span").textContent = "Play Now";
    el.heroSecondaryBtn.classList.add("hidden");
  } else if (active.kind === "vault") {
    el.heroTag.textContent = `FIREBASE VAULT · ${formatBytes(active.size)} · ${active.saveBase64 ? "CLOUD .SAV READY" : "NEW SAVE"}`;
    el.heroTitle.textContent = active.name;
    el.heroSubtitle.textContent = "Encrypted behind your PIN & Anonymous Auth. Cached in IndexedDB with cloud .sav sync.";
    el.heroPrimaryBtn.querySelector("span").textContent = "Play from Vault";
    el.heroSecondaryBtn.querySelector("span").textContent = "Delete from Vault";
    el.heroSecondaryBtn.classList.remove("hidden");
  } else {
    el.heroTag.textContent = `GBA CARTRIDGE · ${active.headerTitle} · ${formatBytes(active.size)}`;
    el.heroTitle.textContent = active.name;
    el.heroSubtitle.textContent = "Stored locally in browser IndexedDB. Press Enter, A, or click Play to boot.";
    el.heroPrimaryBtn.querySelector("span").textContent = "Play Game";
    el.heroSecondaryBtn.querySelector("span").textContent = "Remove ROM";
    el.heroSecondaryBtn.classList.remove("hidden");
  }

  const activeId = active.id;
  const [ms, st] = await Promise.all([db.getPlaytimeMs(activeId), db.getStateMeta(activeId)]);
  if (getCarouselItems()[state.selectedIndex]?.id !== activeId) return;
  el.heroPlaytime.textContent = formatPlaytime(ms);
  el.heroPlaytime.classList.remove("hidden");
  if (st && st.thumbnail) {
    el.heroStateCard.classList.remove("hidden");
    el.heroStateThumb.src = st.thumbnail;
    el.heroStateTime.textContent = new Date(st.savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } else {
    el.heroStateCard.classList.add("hidden");
  }
}

async function refreshLibrary(selectId = null) {
  state.roms = await db.listRoms();
  if (selectId) {
    const items = getCarouselItems();
    const idx = items.findIndex((x) => x.id === selectId);
    if (idx >= 0) state.selectedIndex = idx;
  } else if (state.selectedIndex === 0 && state.activeTab === "all") {
    state.selectedIndex = 1; // Focus NEON BREAKER by default
  }
  await renderDashboard();
}

async function importRomBytes(filename, uint8Bytes, { autoLaunch = false } = {}) {
  const id = `${filename.toLowerCase()}__${uint8Bytes.byteLength}`;
  const { name, headerTitle } = parseRomTitle(uint8Bytes, filename);
  const record = {
    id,
    filename,
    name,
    headerTitle,
    size: uint8Bytes.byteLength,
    bytes: uint8Bytes.buffer.slice(uint8Bytes.byteOffset, uint8Bytes.byteOffset + uint8Bytes.byteLength),
    hue: hashHue(name),
    addedAt: Date.now(),
    lastPlayedAt: Date.now(),
  };
  await db.putRom(record);
  await refreshLibrary(id);
  showToast(`Added "${name}" to library`);
  if (autoLaunch) {
    await launchRom(record);
  }
  return record;
}

async function activateSelectedTile() {
  const items = getCarouselItems();
  const active = items[state.selectedIndex];
  if (!active) return;
  if (active.kind === "add") {
    sfx.playSelect();
    el.romFileInput.click();
    return;
  }
  await launchRom(active);
}

async function launchRom(romRecord) {
  wakeConsole();
  sfx.playLaunch();
  el.dashboard.classList.add("hidden");
  el.gameStage.classList.remove("hidden");
  el.controlCenter.classList.add("hidden");
  try {
    state.speed = 1;
    state.rewinding = false;
    await emu.loadRom(romRecord);
    emu.setSpeed(1);
    emu.setRewind(false);
    emu.setMuted(state.muted);

    if (romRecord.kind === "rom") {
      romRecord.lastPlayedAt = Date.now();
      await db.putRom(romRecord);
    }

    state.activeRom = romRecord;
    state.sessionStartTs = performance.now();
    state.screen = "playing";
    state.fpsFrames = 0;
    state.fpsLastTs = performance.now();

    el.ccGameName.textContent = romRecord.name;
    updateControlCenterUI();
    await refreshControlCenterSaveBadge();
  } catch (err) {
    console.error("Failed to launch ROM:", err);
    el.gameStage.classList.add("hidden");
    el.dashboard.classList.remove("hidden");
    sfx.playBack();
    sfx.startAmbience();
    showToast("Failed to boot ROM", false);
  }
}

async function refreshControlCenterSaveBadge() {
  if (!state.activeRom) return;
  const st = await db.getStateMeta(state.activeRom.id);
  if (st) {
    el.ccSavePreview.classList.remove("hidden");
    if (st.thumbnail) el.ccSaveThumb.src = st.thumbnail;
    el.ccSaveTime.textContent = new Date(st.savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    el.ccSubLoad.textContent = "Ready";
  } else {
    el.ccSavePreview.classList.add("hidden");
    el.ccSubLoad.textContent = "No state";
  }
}

// ============================================================================
// 6. PS5 CONTROL CENTER OVERLAY
// ============================================================================

async function openControlCenter() {
  if (state.screen !== "playing") return;
  state.screen = "menu";
  state.ccIndex = 0;
  sfx.playMenuOpen();
  emu.pause();
  syncActiveVaultSave();
  await refreshControlCenterSaveBadge();
  updateControlCenterUI();
  el.controlCenter.classList.remove("hidden");
}

function resumeFromMenu() {
  if (state.screen !== "menu") return;
  sfx.playMenuClose();
  state.screen = "playing";
  el.controlCenter.classList.add("hidden");
  emu.resume();
}

function updateControlCenterUI() {
  el.ccCards.forEach((c, idx) => c.classList.toggle("is-selected", idx === state.ccIndex));
  if (el.ccSubRewind) el.ccSubRewind.textContent = state.rewinding ? "Rewinding" : "Off";
  el.ccSubSpeed.textContent = `${state.speed}x`;
  el.hudSpeed.textContent = state.rewinding ? "REWIND" : `${state.speed}x`;

  const filterName = FILTER_MODES[state.filterIdx];
  el.ccSubFilter.textContent = filterName;
  if (renderer.backendName === "Canvas2D") {
    el.lcdOverlay.classList.toggle("hidden", state.filterIdx === 0);
    el.lcdOverlay.classList.toggle("is-scanlines", state.filterIdx === 2);
  } else {
    el.lcdOverlay.classList.add("hidden");
  }
  if (state.screen === "menu" || state.screen === "playing") {
    renderer.present(el.emuCanvas, state.filterIdx);
  }

  if (el.ccSubFps) el.ccSubFps.textContent = FPS_MODES[state.fpsModeIdx];
  if (el.hudFps) {
    el.hudFps.classList.toggle("hidden", state.fpsModeIdx === 2);
  }

  el.ccSubMute.textContent = state.muted ? "Muted" : "Unmuted";
  const unlocked = vault.isUnlocked();
  if (el.ccIconVault) el.ccIconVault.textContent = unlocked ? "🔓" : "🔒";
  if (el.ccSubVault) el.ccSubVault.textContent = unlocked ? "Open Vault" : "Locked";
  applyControllerFocusRing();
}

async function executeControlAction(action) {
  switch (action) {
    case "resume":
      resumeFromMenu();
      break;
    case "quicksave": {
      if (!state.activeRom) break;
      const thumb = emu.captureThumbnailDataUrl();
      const ok = await emu.quickSave(0);
      if (ok) {
        await db.putStateMeta(state.activeRom.id, 0, thumb);
        await refreshControlCenterSaveBadge();
        sfx.playSave();
        showToast("Quick Save stored in IndexedDB", false);
      } else {
        sfx.playBack();
        showToast("Quick Save failed", false);
      }
      break;
    }
    case "quickload": {
      if (!state.activeRom) break;
      const ok = emu.quickLoad(0);
      if (ok) {
        sfx.playSelect();
        showToast("Quick State loaded", false);
        resumeFromMenu();
      } else {
        sfx.playBack();
        showToast("No saved state in slot 0", false);
      }
      break;
    }
    case "rewind":
      state.rewinding = !state.rewinding;
      emu.setRewind(state.rewinding);
      sfx.playSelect();
      updateControlCenterUI();
      if (state.rewinding) {
        showToast("Rewind active (press Esc/Home to stop)", false);
        resumeFromMenu();
      }
      break;
    case "speed":
      state.speed = state.speed === 1 ? 2 : state.speed === 2 ? 4 : 1;
      emu.setSpeed(state.speed);
      sfx.playMove(1);
      updateControlCenterUI();
      break;
    case "filter":
      state.filterIdx = (state.filterIdx + 1) % FILTER_MODES.length;
      sfx.playMove(1);
      updateControlCenterUI();
      break;
    case "fps":
      state.fpsModeIdx = (state.fpsModeIdx + 1) % FPS_MODES.length;
      sfx.playMove(1);
      updateControlCenterUI();
      break;
    case "mute":
      state.muted = !state.muted;
      emu.setMuted(state.muted);
      sfx.setMuted(state.muted);
      updateControlCenterUI();
      break;
    case "vault":
      openVaultUi();
      break;
    case "home":
      if (state.activeRom && state.sessionStartTs > 0) {
        await db.addPlaytimeMs(state.activeRom.id, performance.now() - state.sessionStartTs);
      }
      await syncActiveVaultSave();
      await emu.quitToHome();
      sfx.playMenuClose();
      sfx.startAmbience();
      state.speed = 1;
      state.rewinding = false;
      state.activeRom = null;
      state.screen = "home";
      el.controlCenter.classList.add("hidden");
      el.gameStage.classList.add("hidden");
      el.dashboard.classList.remove("hidden");
      await refreshLibrary();
      break;
  }
}

el.ccCards.forEach((card, idx) => {
  card.addEventListener("click", () => {
    state.ccIndex = idx;
    updateControlCenterUI();
    executeControlAction(card.dataset.action);
  });
});

// ============================================================================
// 7. UNIFIED INPUT (KEYBOARD + USB/BT GAMEPAD + PHONE CONTROLLER)
// ============================================================================

const KEY_MAP = {
  ArrowUp: GBA_KEY.UP,
  KeyW: GBA_KEY.UP,
  ArrowDown: GBA_KEY.DOWN,
  KeyS: GBA_KEY.DOWN,
  ArrowLeft: GBA_KEY.LEFT,
  KeyA: GBA_KEY.LEFT,
  ArrowRight: GBA_KEY.RIGHT,
  KeyD: GBA_KEY.RIGHT,
  KeyZ: GBA_KEY.A,
  KeyJ: GBA_KEY.A,
  KeyX: GBA_KEY.B,
  KeyK: GBA_KEY.B,
  Enter: GBA_KEY.START,
  ShiftRight: GBA_KEY.SELECT,
  ShiftLeft: GBA_KEY.SELECT,
  KeyQ: GBA_KEY.L,
  KeyE: GBA_KEY.R,
};

window.addEventListener("keydown", (ev) => {
  wakeConsole(false);
  emu.unlockAudio();

  const modalOpen =
    (el.vaultPinModal && !el.vaultPinModal.classList.contains("hidden")) ||
    (el.vaultModal && !el.vaultModal.classList.contains("hidden"));

  if (ev.code === "Escape") {
    ev.preventDefault();
    if (modalOpen) {
      closeVaultModals();
      return;
    }
    if (state.screen === "playing") openControlCenter();
    else if (state.screen === "menu") resumeFromMenu();
    return;
  }

  if (modalOpen || (ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "TEXTAREA"))) {
    return;
  }

  if (state.screen !== "playing" && (ev.code === "Enter" || ev.code === "Space")) {
    ev.preventDefault();
    if (state.screen === "home") activateSelectedTile();
    else if (state.screen === "menu") executeControlAction(el.ccCards[state.ccIndex]?.dataset.action);
    return;
  }

  if (state.screen === "home" && (ev.code === "Delete" || ev.code === "Backspace")) {
    const active = getCarouselItems()[state.selectedIndex];
    if (active && active.kind === "rom") {
      sfx.playBack();
      db.deleteRom(active.id).then(() => refreshLibrary());
    }
    return;
  }

  const bit = KEY_MAP[ev.code];
  if (bit) {
    if (state.screen === "playing") ev.preventDefault();
    state.keyboardMask |= bit;
  }
});

window.addEventListener("keyup", (ev) => {
  const bit = KEY_MAP[ev.code];
  if (bit) state.keyboardMask &= ~bit;
});

window.addEventListener("pointerdown", () => {
  wakeConsole();
});

function pollGamepad() {
  if (!navigator.getGamepads) return { mask: 0, home: false };
  const pads = navigator.getGamepads();
  let mask = 0;
  let home = false;
  for (const pad of pads) {
    if (!pad || !pad.connected) continue;
    const b = pad.buttons;
    if (b[0]?.pressed) mask |= GBA_KEY.A;
    if (b[1]?.pressed || b[2]?.pressed) mask |= GBA_KEY.B;
    if (b[8]?.pressed) mask |= GBA_KEY.SELECT;
    if (b[9]?.pressed) mask |= GBA_KEY.START;
    if (b[4]?.pressed) mask |= GBA_KEY.L;
    if (b[5]?.pressed) mask |= GBA_KEY.R;
    if (b[12]?.pressed || pad.axes[1] < -0.45) mask |= GBA_KEY.UP;
    if (b[13]?.pressed || pad.axes[1] > 0.45) mask |= GBA_KEY.DOWN;
    if (b[14]?.pressed || pad.axes[0] < -0.45) mask |= GBA_KEY.LEFT;
    if (b[15]?.pressed || pad.axes[0] > 0.45) mask |= GBA_KEY.RIGHT;
    if (b[16]?.pressed) home = true;
    el.inputBadge.textContent = "Gamepad";
    break;
  }
  return { mask, home };
}

const TAB_ORDER = ["all", "homebrew", "user"];

function getTopbarButtons() {
  return [...el.sysTabs, el.vaultBtn, el.sfxToggleBtn].filter(Boolean);
}

function getHeroButtons() {
  return [el.heroPrimaryBtn, el.heroSecondaryBtn].filter(
    (b) => b && !b.classList.contains("hidden")
  );
}

function getPinModalTargets() {
  return [...el.vaultPinKeys, el.vaultPinCancel, el.vaultPinSubmit].filter(Boolean);
}

function getVaultModalTargets() {
  return [
    el.vaultSyncBtn,
    el.vaultLockBtn,
    el.vaultRomInput?.closest("label"),
    el.vaultCoverInput?.closest("label"),
    el.vaultCloseBtn,
    el.vaultUploadBtn,
  ].filter(Boolean);
}

function applyControllerFocusRing() {
  document.querySelectorAll(".is-controller-focused").forEach((n) => {
    n.classList.remove("is-controller-focused");
  });

  if (el.vaultPinModal && !el.vaultPinModal.classList.contains("hidden")) {
    const targets = getPinModalTargets();
    if (targets.length > 0) {
      state.pinFocusIdx = ((state.pinFocusIdx % targets.length) + targets.length) % targets.length;
      targets[state.pinFocusIdx].classList.add("is-controller-focused");
    }
    return;
  }

  if (el.vaultModal && !el.vaultModal.classList.contains("hidden")) {
    const targets = getVaultModalTargets();
    if (targets.length > 0) {
      state.vaultModalIdx = ((state.vaultModalIdx % targets.length) + targets.length) % targets.length;
      targets[state.vaultModalIdx].classList.add("is-controller-focused");
    }
    return;
  }

  if (state.screen === "home") {
    if (state.homeZone === "topbar") {
      const top = getTopbarButtons();
      if (top.length > 0) {
        state.topbarIdx = ((state.topbarIdx % top.length) + top.length) % top.length;
        top[state.topbarIdx].classList.add("is-controller-focused");
      }
    } else if (state.homeZone === "hero") {
      const heroBtns = getHeroButtons();
      if (heroBtns.length > 0) {
        state.heroBtnIdx = ((state.heroBtnIdx % heroBtns.length) + heroBtns.length) % heroBtns.length;
        heroBtns[state.heroBtnIdx].classList.add("is-controller-focused");
      }
    }
  } else if (state.screen === "menu") {
    const card = el.ccCards[state.ccIndex];
    if (card) card.classList.add("is-controller-focused");
  }
}

function pressPinKey(key) {
  if (key === "ok") {
    submitVaultPin();
    return;
  }
  if (key === "del") {
    for (let i = el.vaultPinDigits.length - 1; i >= 0; i--) {
      if (el.vaultPinDigits[i].value) {
        el.vaultPinDigits[i].value = "";
        break;
      }
    }
    sfx.playBack();
    return;
  }
  if (/^\d$/.test(key)) {
    const emptyIdx = el.vaultPinDigits.findIndex((d) => !d.value);
    const targetIdx = emptyIdx >= 0 ? emptyIdx : el.vaultPinDigits.length - 1;
    el.vaultPinDigits[targetIdx].value = key;
    sfx.playMove(1);
    if (targetIdx === el.vaultPinDigits.length - 1) {
      submitVaultPin();
    }
  }
}

function handleMenuNavigationEdges(mask) {
  const rising = mask & ~state.prevMergedMask;
  state.prevMergedMask = mask;
  if (!rising) return;

  // 1. PIN Modal full phone / D-pad control
  if (el.vaultPinModal && !el.vaultPinModal.classList.contains("hidden")) {
    const targets = getPinModalTargets();
    const total = targets.length;
    if (rising & GBA_KEY.LEFT) {
      state.pinFocusIdx = (state.pinFocusIdx - 1 + total) % total;
      sfx.playMove(-1);
    } else if (rising & GBA_KEY.RIGHT) {
      state.pinFocusIdx = (state.pinFocusIdx + 1) % total;
      sfx.playMove(1);
    } else if (rising & GBA_KEY.UP) {
      state.pinFocusIdx = (state.pinFocusIdx - 3 + total) % total;
      sfx.playMove(-1);
    } else if (rising & GBA_KEY.DOWN) {
      state.pinFocusIdx = (state.pinFocusIdx + 3) % total;
      sfx.playMove(1);
    } else if (rising & GBA_KEY.A) {
      targets[state.pinFocusIdx]?.click();
    } else if (rising & GBA_KEY.B) {
      const hasDigits = el.vaultPinDigits.some((d) => d.value);
      if (hasDigits) pressPinKey("del");
      else closeVaultModals();
    }
    applyControllerFocusRing();
    return;
  }

  // 2. Vault Manager Modal full phone / D-pad control
  if (el.vaultModal && !el.vaultModal.classList.contains("hidden")) {
    const targets = getVaultModalTargets();
    const total = targets.length;
    if (rising & (GBA_KEY.LEFT | GBA_KEY.UP)) {
      state.vaultModalIdx = (state.vaultModalIdx - 1 + total) % total;
      sfx.playMove(-1);
    } else if (rising & (GBA_KEY.RIGHT | GBA_KEY.DOWN)) {
      state.vaultModalIdx = (state.vaultModalIdx + 1) % total;
      sfx.playMove(1);
    } else if (rising & GBA_KEY.A) {
      targets[state.vaultModalIdx]?.click();
    } else if (rising & GBA_KEY.B) {
      closeVaultModals();
      sfx.playBack();
    }
    applyControllerFocusRing();
    return;
  }

  // 3. Home Dashboard 3-zone navigation (topbar <-> carousel <-> hero)
  if (state.screen === "home") {
    if (rising & GBA_KEY.L) {
      const idx = (TAB_ORDER.indexOf(state.activeTab) - 1 + TAB_ORDER.length) % TAB_ORDER.length;
      switchTab(TAB_ORDER[idx]);
      applyControllerFocusRing();
      return;
    }
    if (rising & GBA_KEY.R) {
      const idx = (TAB_ORDER.indexOf(state.activeTab) + 1) % TAB_ORDER.length;
      switchTab(TAB_ORDER[idx]);
      applyControllerFocusRing();
      return;
    }
    if (rising & GBA_KEY.SELECT) {
      openVaultUi();
      return;
    }
    if (rising & GBA_KEY.START) {
      activateSelectedTile();
      return;
    }

    if (state.homeZone === "topbar") {
      const top = getTopbarButtons();
      if (rising & GBA_KEY.LEFT) {
        state.topbarIdx = (state.topbarIdx - 1 + top.length) % top.length;
        sfx.playMove(-1);
      } else if (rising & GBA_KEY.RIGHT) {
        state.topbarIdx = (state.topbarIdx + 1) % top.length;
        sfx.playMove(1);
      } else if (rising & GBA_KEY.DOWN) {
        state.homeZone = "carousel";
        sfx.playMove(0);
      } else if (rising & GBA_KEY.A) {
        top[state.topbarIdx]?.click();
      }
      applyControllerFocusRing();
      return;
    }

    if (state.homeZone === "hero") {
      const heroBtns = getHeroButtons();
      if (rising & GBA_KEY.LEFT) {
        state.heroBtnIdx = (state.heroBtnIdx - 1 + heroBtns.length) % heroBtns.length;
        sfx.playMove(-1);
      } else if (rising & GBA_KEY.RIGHT) {
        state.heroBtnIdx = (state.heroBtnIdx + 1) % heroBtns.length;
        sfx.playMove(1);
      } else if (rising & (GBA_KEY.UP | GBA_KEY.B)) {
        state.homeZone = "carousel";
        sfx.playMove(0);
      } else if (rising & GBA_KEY.A) {
        heroBtns[state.heroBtnIdx]?.click();
      }
      applyControllerFocusRing();
      return;
    }

    // Default zone: "carousel"
    const items = getCarouselItems();
    if (rising & GBA_KEY.LEFT) {
      state.selectedIndex = (state.selectedIndex - 1 + items.length) % items.length;
      sfx.playMove(-1);
      renderDashboard();
    } else if (rising & GBA_KEY.RIGHT) {
      state.selectedIndex = (state.selectedIndex + 1) % items.length;
      sfx.playMove(1);
      renderDashboard();
    } else if (rising & GBA_KEY.UP) {
      state.homeZone = "topbar";
      sfx.playMove(0);
    } else if (rising & GBA_KEY.DOWN) {
      state.homeZone = "hero";
      state.heroBtnIdx = 0;
      sfx.playMove(0);
    } else if (rising & GBA_KEY.A) {
      activateSelectedTile();
    }
    applyControllerFocusRing();
  } else if (state.screen === "menu") {
    const total = el.ccCards.length;
    if (rising & (GBA_KEY.LEFT | GBA_KEY.UP)) {
      state.ccIndex = (state.ccIndex - 1 + total) % total;
      sfx.playMove(-1);
      updateControlCenterUI();
    } else if (rising & (GBA_KEY.RIGHT | GBA_KEY.DOWN)) {
      state.ccIndex = (state.ccIndex + 1) % total;
      sfx.playMove(1);
      updateControlCenterUI();
    } else if (rising & GBA_KEY.A) {
      executeControlAction(el.ccCards[state.ccIndex]?.dataset.action);
    } else if (rising & GBA_KEY.B) {
      resumeFromMenu();
    }
  }
}

// ============================================================================
// 8. MAIN LOOP (PARTICLES + INPUT FUSION + FPS / FRAME-TIME TELEMETRY)
// ============================================================================

function tick(now) {
  renderParticles();

  const gp = pollGamepad();
  state.gamepadMask = gp.mask;
  if (gp.home && !state.prevMenuHome) {
    if (state.screen === "playing") openControlCenter();
    else if (state.screen === "menu") resumeFromMenu();
  }
  state.prevMenuHome = gp.home;

  const merged = state.keyboardMask | state.phoneMask | state.gamepadMask;

  if (state.screen === "playing") {
    emu.setKeys(merged);
    if (now - state.fpsLastTs >= 500) {
      const elapsedSec = (now - state.fpsLastTs) / 1000;
      const fps = Math.round(state.fpsFrames / Math.max(0.1, elapsedSec));
      if (state.fpsModeIdx === 0) {
        el.hudFps.textContent = `${fps} FPS · ${state.emaFrameMs.toFixed(1)}ms · ${renderer.backendName}`;
      } else if (state.fpsModeIdx === 1) {
        el.hudFps.textContent = `${fps} FPS`;
      }
      state.fpsFrames = 0;
      state.fpsLastTs = now;
    }
  } else {
    handleMenuNavigationEdges(merged);
  }

  requestAnimationFrame(tick);
}

// ============================================================================
// 9. NETWORKING & FILE EVENTS
// ============================================================================

net.addEventListener("room_created", async (ev) => {
  const code = ev.detail.code;
  el.pairingCode.textContent = code;
  el.netBadge.textContent = `Room ${code}`;
  el.netBadge.classList.remove("pill-muted");

  let joinUrl = `${location.origin}/pad?room=${code}`;
  try {
    const res = await fetch(`/api/join-info?room=${encodeURIComponent(code)}`);
    if (res.ok) {
      const data = await res.json();
      if (data?.join_url) joinUrl = data.join_url;
    }
  } catch { }

  if (el.pairingUrl) el.pairingUrl.textContent = joinUrl;
  renderQRToCanvas(el.pairingQr, joinUrl, { pixelSize: 156, margin: 4 });
});

net.addEventListener("peer_joined", () => {
  el.pairingBadge.classList.add("is-connected");
  el.inputBadge.textContent = "Phone Connected";
  el.inputBadge.classList.add("pill-live");
  showToast("DualSense Phone Controller Paired");
});

net.addEventListener("peer_left", () => {
  state.phoneMask = 0;
  el.pairingBadge.classList.remove("is-connected");
  el.inputBadge.textContent = "Keyboard";
  el.inputBadge.classList.remove("pill-live");
  el.hudTransport.textContent = "Local";
  showToast("Phone disconnected", false);
});

net.addEventListener("transport", (ev) => {
  const t = ev.detail.transport;
  const label = t === "webrtc" ? "WebRTC P2P" : t === "websocket" ? "WS Signaling" : "Offline";
  el.netBadge.textContent = net.roomCode ? `${label} · ${net.roomCode}` : label;
  el.hudTransport.textContent = t === "webrtc" ? "WebRTC" : t === "websocket" ? "WS Fallback" : "Local";
});

net.addEventListener("input", (ev) => {
  const nextMask = ev.detail.keys & 0x3ff;
  if (nextMask === state.phoneMask) return;
  state.phoneMask = nextMask;
  const merged = state.keyboardMask | state.phoneMask | state.gamepadMask;
  if (state.screen === "playing") {
    emu.setKeys(merged);
  } else {
    handleMenuNavigationEdges(merged);
  }
});

net.addEventListener("control", (ev) => {
  if (ev.detail.action === "home") {
    if (state.screen === "playing") openControlCenter();
    else if (state.screen === "menu") resumeFromMenu();
  }
});

net.addEventListener("rom_progress", (ev) => {
  if (ev.detail.progress === 0) {
    showToast(`Receiving "${ev.detail.name}" from phone...`, false);
  }
});

net.addEventListener("rom_received", async (ev) => {
  await importRomBytes(ev.detail.name, ev.detail.bytes, { autoLaunch: true });
});

el.heroPrimaryBtn.addEventListener("click", activateSelectedTile);
el.heroSecondaryBtn.addEventListener("click", async () => {
  const active = getCarouselItems()[state.selectedIndex];
  if (!active) return;
  if (active.kind === "rom") {
    sfx.playBack();
    await db.deleteRom(active.id);
    await refreshLibrary();
    showToast(`Removed "${active.name}"`, false);
  } else if (active.kind === "vault") {
    sfx.playBack();
    try {
      await vault.deleteGame(active.gameId, active.chunkCount);
      await db.deleteRom(`vault_cache__${active.gameId}`);
      await syncVaultGames();
      showToast(`Deleted "${active.name}" from Vault`, false);
    } catch (err) {
      showToast(err.message || "Vault delete failed", false);
    }
  }
});

el.romFileInput.addEventListener("change", async (ev) => {
  const file = ev.target.files?.[0];
  if (!file) return;
  const bytes = new Uint8Array(await file.arrayBuffer());
  await importRomBytes(file.name, bytes);
  ev.target.value = "";
});

el.hudMenuBtn.addEventListener("click", () => {
  if (state.screen === "playing") openControlCenter();
});

el.hudFps?.addEventListener("click", () => {
  state.fpsModeIdx = (state.fpsModeIdx + 1) % FPS_MODES.length;
  updateControlCenterUI();
});

window.addEventListener("dragover", (ev) => {
  ev.preventDefault();
  el.dashboard.classList.add("drag-over");
});
window.addEventListener("dragleave", () => el.dashboard.classList.remove("drag-over"));
window.addEventListener("drop", async (ev) => {
  ev.preventDefault();
  el.dashboard.classList.remove("drag-over");
  const file = ev.dataTransfer?.files?.[0];
  if (file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    await importRomBytes(file.name, bytes);
  }
});

function updateClock() {
  el.sysClock.textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
updateClock();
setInterval(updateClock, 15000);

// ============================================================================
// 10. PERSONAL FIREBASE VAULT UI & CLOUD .SAV SYNC
// ============================================================================

let pendingVaultRomFile = null;
let pendingVaultCoverDataUrl = "";

function updateVaultBadge() {
  const unlocked = vault.isUnlocked();
  if (el.vaultBtn) {
    el.vaultBtn.textContent = unlocked ? "🔓 Vault" : "🔒 Vault";
    el.vaultBtn.classList.toggle("pill-live", unlocked);
  }
  if (el.ccIconVault) el.ccIconVault.textContent = unlocked ? "🔓" : "🔒";
  if (el.ccSubVault) el.ccSubVault.textContent = unlocked ? "Open Vault" : "Locked";
}

function closeVaultModals() {
  el.vaultPinModal?.classList.add("hidden");
  el.vaultModal?.classList.add("hidden");
  applyControllerFocusRing();
}

function openVaultUi() {
  if (vault.isUnlocked()) {
    el.vaultUidLabel.textContent = `Anonymous Auth · UID ${vault.getUid().slice(0, 10) || "active"}`;
    state.vaultModalIdx = 0;
    el.vaultModal?.classList.remove("hidden");
  } else {
    el.vaultPinError.textContent = "";
    el.vaultPinDigits.forEach((d) => (d.value = ""));
    state.pinFocusIdx = 0;
    el.vaultPinModal?.classList.remove("hidden");
    el.vaultPinDigits[0]?.focus();
  }
  applyControllerFocusRing();
}

async function syncVaultGames() {
  if (!vault.isUnlocked()) {
    state.vaultGames = [];
    updateVaultBadge();
    await renderDashboard();
    return;
  }
  try {
    state.vaultGames = await vault.listGames();
    // Cache cover icons locally in IndexedDB metadata
    for (const g of state.vaultGames) {
      const cacheId = `vault_cache__${g.gameId}`;
      const existing = await db.getRom(cacheId);
      if (existing && g.coverDataUrl && existing.coverDataUrl !== g.coverDataUrl) {
        existing.coverDataUrl = g.coverDataUrl;
        await db.putRom(existing);
      }
    }
    updateVaultBadge();
    await renderDashboard();
  } catch (err) {
    console.warn("Vault sync warning:", err);
    showToast(err.message || "Vault sync failed", false);
  }
}

async function syncActiveVaultSave() {
  if (!state.activeRom || state.activeRom.kind !== "vault" || !vault.isUnlocked()) return;
  const savBytes = emu.getSaveBytes();
  if (!savBytes || savBytes.byteLength === 0) return;
  try {
    await vault.updateGameSave(state.activeRom.gameId, savBytes);
    const { uint8ToBase64 } = await import("/static/js/vault.js");
    state.activeRom.saveBase64 = uint8ToBase64(savBytes);
    const entry = state.vaultGames.find((g) => g.gameId === state.activeRom.gameId);
    if (entry) entry.saveBase64 = state.activeRom.saveBase64;
  } catch (err) {
    console.warn("Vault save sync failed:", err);
  }
}

async function submitVaultPin() {
  const pin = el.vaultPinDigits.map((d) => d.value.trim()).join("");
  if (!/^\d{4}$/.test(pin)) {
    el.vaultPinError.textContent = "Enter all 4 digits.";
    return;
  }
  el.vaultPinError.textContent = "Unlocking...";
  try {
    await vault.unlockWithPin(pin);
    closeVaultModals();
    updateVaultBadge();
    await syncVaultGames();
    showToast("Personal Vault Unlocked");
    openVaultUi();
  } catch (err) {
    sfx.playBack();
    el.vaultPinError.textContent = err.message || "Invalid PIN.";
    el.vaultPinDigits.forEach((d) => (d.value = ""));
    el.vaultPinDigits[0]?.focus();
  }
}

el.vaultPinDigits.forEach((input, idx) => {
  input.addEventListener("input", () => {
    input.value = input.value.replace(/\D/g, "").slice(0, 1);
    if (input.value && idx < el.vaultPinDigits.length - 1) {
      el.vaultPinDigits[idx + 1].focus();
    } else if (input.value && idx === el.vaultPinDigits.length - 1) {
      submitVaultPin();
    }
  });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Backspace" && !input.value && idx > 0) {
      el.vaultPinDigits[idx - 1].focus();
    } else if (ev.key === "Enter") {
      submitVaultPin();
    }
  });
});

el.vaultPinKeys.forEach((btn) => {
  btn.addEventListener("click", () => {
    pressPinKey(btn.dataset.pinKey);
  });
});

el.vaultBtn?.addEventListener("click", openVaultUi);
el.vaultPinCancel?.addEventListener("click", closeVaultModals);
el.vaultPinSubmit?.addEventListener("click", submitVaultPin);
el.vaultCloseBtn?.addEventListener("click", closeVaultModals);

el.vaultLockBtn?.addEventListener("click", async () => {
  vault.lock();
  state.vaultGames = [];
  closeVaultModals();
  updateVaultBadge();
  await renderDashboard();
  showToast("Vault Locked", false);
});

el.vaultSyncBtn?.addEventListener("click", async () => {
  await syncVaultGames();
  showToast(`Synced ${state.vaultGames.length} Vault game(s)`, false);
});

el.vaultRomInput?.addEventListener("change", (ev) => {
  const file = ev.target.files?.[0];
  if (!file) return;
  pendingVaultRomFile = file;
  el.vaultRomLabel.textContent = file.name;
  if (!el.vaultTitleInput.value.trim()) {
    el.vaultTitleInput.value = file.name.replace(/\.(gba|bin)$/i, "");
  }
});

el.vaultCoverInput?.addEventListener("change", async (ev) => {
  const file = ev.target.files?.[0];
  if (!file) return;
  try {
    pendingVaultCoverDataUrl = await resizeCoverToWebP(file, 300);
    el.vaultCoverLabel.textContent = `Ready: ${file.name}`;
  } catch {
    pendingVaultCoverDataUrl = "";
    el.vaultCoverLabel.textContent = "Cover resize failed";
  }
});

el.vaultUploadBtn?.addEventListener("click", async () => {
  if (!pendingVaultRomFile) {
    el.vaultUploadStatus.textContent = "Select a .gba file first.";
    return;
  }
  const title = el.vaultTitleInput.value.trim() || pendingVaultRomFile.name.replace(/\.(gba|bin)$/i, "");
  el.vaultUploadBtn.disabled = true;
  el.vaultProgressWrap.classList.remove("hidden");
  el.vaultProgressBar.style.width = "0%";
  el.vaultUploadStatus.textContent = `Uploading "${title}" chunks to Firestore...`;

  try {
    const romBytes = new Uint8Array(await pendingVaultRomFile.arrayBuffer());
    const uploaded = await vault.uploadGame({
      title,
      romBytes,
      coverDataUrl: pendingVaultCoverDataUrl,
      onProgress: (pct, done, total) => {
        el.vaultProgressBar.style.width = `${Math.round(pct * 100)}%`;
        el.vaultUploadStatus.textContent = `Uploading chunk ${done}/${total}...`;
      },
    });
    // Pre-cache locally in IndexedDB right away
    await db.putRom({
      id: `vault_cache__${uploaded.gameId}`,
      name: uploaded.title,
      coverDataUrl: uploaded.coverDataUrl,
      bytes: romBytes.buffer.slice(romBytes.byteOffset, romBytes.byteOffset + romBytes.byteLength),
      addedAt: Date.now(),
    });
    pendingVaultRomFile = null;
    pendingVaultCoverDataUrl = "";
    el.vaultTitleInput.value = "";
    el.vaultRomInput.value = "";
    el.vaultCoverInput.value = "";
    el.vaultRomLabel.textContent = "Choose .gba ROM";
    el.vaultCoverLabel.textContent = "Optional Cover (.png/.jpg)";
    el.vaultUploadStatus.textContent = `Uploaded "${uploaded.title}" (${uploaded.chunkCount} chunks)!`;
    await syncVaultGames();
    showToast(`Uploaded "${uploaded.title}" to Vault`);
  } catch (err) {
    el.vaultUploadStatus.textContent = err.message || "Upload failed.";
  } finally {
    el.vaultUploadBtn.disabled = false;
  }
});

// Boot Console OS & initialize WebGPU/WebGL2/2D Renderer + mGBA WASM runtime
(async () => {
  try {
    if (!window.crossOriginIsolated) {
      showToast("Warning: crossOriginIsolated is false (COOP/COEP required)", false);
    }
    const backend = await renderer.init();
    await emu.init();
    const ver = emu.mod?.version;
    el.coreBadge.textContent = ver ? `${ver.projectName} ${ver.projectVersion} · ${backend}` : `mGBA · ${backend}`;
    el.coreBadge.classList.add("pill-live");
  } catch (err) {
    console.error("mGBA init error:", err);
    el.coreBadge.textContent = "mGBA Error";
  }
  updateVaultBadge();
  await refreshLibrary();
  if (vault.isUnlocked()) {
    syncVaultGames();
  }
  net.connect();
  requestAnimationFrame(tick);
})();
