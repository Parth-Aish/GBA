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
// 2. OFFICIAL mGBA-WASM EMULATOR ADAPTER (DIRECT HARDWARE-ACCELERATED CANVAS)
// ============================================================================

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
    if (this.canvas) {
      this.canvas.width = 240;
      this.canvas.height = 160;
    }
    const mod = await mGBA({ canvas: this.canvas });
    await mod.FSInit();
    mod.toggleInput(false);
    mod.setCoreSettings({
      allowOpposingDirections: true,
      frameSkip: 0,
      baseFpsTarget: 60,
      audioSampleRate: 44100,
      audioBufferSize: 1024,
      videoSync: false,
      audioSync: false,
      threadedVideo: false,
      timestepSync: true,
      rewindEnable: true,
      rewindBufferCapacity: 90,
      rewindBufferInterval: 10,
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
    try {
      this.mod.pauseAudio?.();
      const ac = this.mod.SDL2?.audioContext;
      if (ac && ac.state === "running") {
        ac.suspend().catch(() => {});
      }
    } catch { }
  }

  resume() {
    if (!this.mod) return;
    if (!state.muted) {
      this.unlockAudio();
    }
    this.mod.resumeGame();
  }

  setFrameSkip(skip) {
    if (!this.mod || !this.ready) return;
    try {
      this.mod.setCoreSettings({ frameSkip: skip ? 1 : 0 });
    } catch { }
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
  pairPhoneBtn: document.getElementById("pair-phone-btn"),
  tvLiteBtn: document.getElementById("tv-lite-btn"),
  sfxBtn: document.getElementById("sfx-btn"),
  fullscreenBtn: document.getElementById("fullscreen-btn"),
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
  canvas: document.getElementById("gba-canvas"),
  lcdOverlay: document.getElementById("lcd-overlay"),
  hudFps: document.getElementById("hud-fps"),
  hudSpeed: document.getElementById("hud-speed"),
  hudTransport: document.getElementById("hud-transport"),
  hudScaleBtn: document.getElementById("hud-scale-btn"),
  hudMenuBtn: document.getElementById("hud-menu-btn"),
  controlCenter: document.getElementById("control-center"),
  ccGameName: document.getElementById("cc-game-name"),
  ccSavePreview: document.getElementById("cc-save-preview"),
  ccSaveThumb: document.getElementById("cc-save-thumb"),
  ccSaveTime: document.getElementById("cc-save-time"),
  ccSubLoad: document.getElementById("cc-sub-load"),
  ccSubRewind: document.getElementById("cc-sub-rewind"),
  ccSubSpeed: document.getElementById("cc-sub-speed"),
  ccSubScale: document.getElementById("cc-sub-scale"),
  ccSubFilter: document.getElementById("cc-sub-filter"),
  ccSubFps: document.getElementById("cc-sub-fps"),
  ccSubMute: document.getElementById("cc-sub-mute"),
  ccIconSfx: document.getElementById("cc-icon-sfx"),
  ccSubSfx: document.getElementById("cc-sub-sfx"),
  ccIconFullscreen: document.getElementById("cc-icon-fullscreen"),
  ccSubFullscreen: document.getElementById("cc-sub-fullscreen"),
  ccIconTvLite: document.getElementById("cc-icon-tvlite"),
  ccSubTvLite: document.getElementById("cc-sub-tvlite"),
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

const SFX_STORAGE_KEY = "gba_console_sfx";
const TV_LITE_STORAGE_KEY = "gba_console_tv_lite";
const IS_FIRE_TV_BROWSER = /\b(Silk|AFT[A-Z0-9]*|FireTV)\b/i.test(navigator.userAgent || "");

function readStoredSfxEnabled() {
  try {
    return localStorage.getItem(SFX_STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

function readStoredTvLiteEnabled() {
  try {
    const val = localStorage.getItem(TV_LITE_STORAGE_KEY);
    if (val === "1") return true;
    if (val === "0") return false;
  } catch { }
  return IS_FIRE_TV_BROWSER;
}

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
  fillMode: false,
  pairPanelVisible: true,
  sfxOn: readStoredSfxEnabled(),
  tvLite: readStoredTvLiteEnabled(),
  tvFrameSkip: 0,
  lastFrameSkipChangeTs: 0,
  wasPlayingBeforeHide: false,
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

const emu = new EmulatorAdapter(el.canvas, () => {
  const now = performance.now();
  const dt = now - state.lastVideoFrameTs;
  state.lastVideoFrameTs = now;
  if (dt > 1 && dt < 200) {
    state.emaFrameMs = state.emaFrameMs * 0.85 + dt * 0.15;
  }
  state.fpsFrames++;
});

// ============================================================================
// 4. LIGHTWEIGHT CONSOLE SHELL HELPERS (ZERO IDLE GPU PARTICLE BLOAT)
// ============================================================================

const pCtx = null;

function renderParticles() {
  // Removed background particle animation to preserve GPU budget on Fire TV Stick
}

function setPairPanelVisible(visible) {
  state.pairPanelVisible = Boolean(visible);
  if (el.pairingBadge) {
    el.pairingBadge.classList.toggle("hidden", !state.pairPanelVisible);
  }
  if (el.pairPhoneBtn) {
    el.pairPhoneBtn.classList.toggle("is-active-pill", state.pairPanelVisible);
    el.pairPhoneBtn.setAttribute("aria-pressed", String(state.pairPanelVisible));
  }
}

function updateScaleModeUI() {
  const label = state.fillMode ? "FULL SAFE" : "FIT 3:2";
  if (el.gameStage) el.gameStage.classList.toggle("is-fill-mode", state.fillMode);
  if (el.hudScaleBtn) el.hudScaleBtn.textContent = label;
  if (el.ccSubScale) el.ccSubScale.textContent = label;
}

el.pairPhoneBtn?.addEventListener("click", () => {
  wakeConsole(false);
  sfx.playMove(0);
  setPairPanelVisible(!state.pairPanelVisible);
});

el.hudScaleBtn?.addEventListener("click", () => {
  state.fillMode = !state.fillMode;
  sfx.playMove(1);
  updateScaleModeUI();
});

function updateSfxUI() {
  const effectiveOn = state.sfxOn && !state.tvLite;
  const label = state.tvLite ? "SFX: TV" : state.sfxOn ? "SFX: ON" : "SFX: OFF";
  if (el.sfxBtn) {
    el.sfxBtn.textContent = label;
    el.sfxBtn.classList.toggle("is-active-pill", effectiveOn);
    el.sfxBtn.setAttribute("aria-pressed", String(effectiveOn));
  }
  if (el.ccIconSfx) el.ccIconSfx.textContent = effectiveOn ? "ON" : "OFF";
  if (el.ccSubSfx) el.ccSubSfx.textContent = label;
}

function suspendAllAudioContexts() {
  try {
    sfx.stopAmbience();
    if (sfx.ctx && sfx.ctx.state === "running") {
      sfx.ctx.suspend().catch(() => {});
    }
  } catch { }
  try {
    emu.mod?.pauseAudio?.();
    const ac = emu.mod?.SDL2?.audioContext;
    if (ac && ac.state === "running") {
      ac.suspend().catch(() => {});
    }
  } catch { }
}

function applyTvLiteMode() {
  document.body.classList.toggle("tv-lite", state.tvLite);
  const label = state.tvLite ? "📺 TV Lite: ON" : "📺 TV Lite: OFF";
  if (el.tvLiteBtn) {
    el.tvLiteBtn.textContent = label;
    el.tvLiteBtn.classList.toggle("is-active-pill", state.tvLite);
    el.tvLiteBtn.setAttribute("aria-pressed", String(state.tvLite));
  }
  if (el.ccIconTvLite) el.ccIconTvLite.textContent = "📺";
  if (el.ccSubTvLite) el.ccSubTvLite.textContent = state.tvLite ? "On" : "Off";

  if (state.tvLite) {
    sfx.setSfxEnabled(false);
    sfx.stopAmbience();
    if (sfx.ctx && sfx.ctx.state === "running") {
      sfx.ctx.suspend().catch(() => {});
    }
    if (pCtx && el.particlesCanvas) {
      pCtx.clearRect(0, 0, el.particlesCanvas.width, el.particlesCanvas.height);
    }
  } else {
    state.tvFrameSkip = 0;
    emu.setFrameSkip(0);
    sfx.setSfxEnabled(state.sfxOn);
    if (state.sfxOn && !state.muted && sfx.ctx && sfx.ctx.state === "suspended") {
      sfx.ctx.resume().catch(() => {});
    }
  }
  updateSfxUI();
}

async function toggleTvLiteMode() {
  state.tvLite = !state.tvLite;
  try {
    localStorage.setItem(TV_LITE_STORAGE_KEY, state.tvLite ? "1" : "0");
  } catch { }
  applyTvLiteMode();
  if (!state.tvLite && state.sfxOn) {
    await wakeConsole(false);
    sfx.playSelect();
  }
  showToast(state.tvLite ? "TV Lite Mode enabled (Silk / Low-Power)" : "TV Lite Mode disabled", false);
}

let pendingRemoteFullscreen = null; // "enter" | "exit" | null
let pendingRemoteFullscreenExpiresAt = 0;

function isConsoleFullscreen() {
  return Boolean(
    document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement
  );
}

function updateFullscreenUI() {
  const active = isConsoleFullscreen();
  if (el.fullscreenBtn) {
    el.fullscreenBtn.textContent = active ? "EXIT FULL" : "FULLSCREEN";
    el.fullscreenBtn.title = active ? "Exit Fullscreen (F)" : "Enter Fullscreen (F)";
    el.fullscreenBtn.classList.toggle("is-active-pill", active);
    el.fullscreenBtn.setAttribute("aria-pressed", String(active));
  }
  if (el.ccIconFullscreen) el.ccIconFullscreen.textContent = active ? "EXIT" : "FULL";
  if (el.ccSubFullscreen) {
    el.ccSubFullscreen.textContent = active ? "Exit Fullscreen" : "Enter Fullscreen";
  }
}

async function applyFullscreenTarget(targetEnter, fromRemote = false) {
  pendingRemoteFullscreen = null;
  pendingRemoteFullscreenExpiresAt = 0;
  try {
    if (targetEnter && !isConsoleFullscreen()) {
      const root = document.documentElement;
      const req =
        root.requestFullscreen?.bind(root) ||
        root.webkitRequestFullscreen?.bind(root) ||
        root.mozRequestFullScreen?.bind(root) ||
        root.msRequestFullscreen?.bind(root);
      if (!req) {
        showToast("Fullscreen API not supported in this browser", false);
        return false;
      }
      await req();
      sfx.playSelect();
    } else if (!targetEnter && isConsoleFullscreen()) {
      const exit =
        document.exitFullscreen?.bind(document) ||
        document.webkitExitFullscreen?.bind(document) ||
        document.mozCancelFullScreen?.bind(document) ||
        document.msExitFullscreen?.bind(document);
      if (exit) await exit();
      sfx.playBack();
    }
    updateFullscreenUI();
    return true;
  } catch {
    const needsGesture = fromRemote || !(navigator.userActivation && navigator.userActivation.isActive);
    if (needsGesture) {
      pendingRemoteFullscreen = targetEnter ? "enter" : "exit";
      pendingRemoteFullscreenExpiresAt = performance.now() + 15000;
      showToast(
        targetEnter
          ? "Click anywhere or press F on console to enter fullscreen"
          : "Click anywhere or press F on console to exit fullscreen",
        false
      );
    } else {
      showToast("Unable to toggle fullscreen right now", false);
    }
    updateFullscreenUI();
    return false;
  }
}

async function toggleConsoleFullscreen(fromRemote = false) {
  return applyFullscreenTarget(!isConsoleFullscreen(), fromRemote);
}

function consumePendingFullscreenIfReady() {
  if (!pendingRemoteFullscreen) return false;
  if (performance.now() > pendingRemoteFullscreenExpiresAt) {
    pendingRemoteFullscreen = null;
    pendingRemoteFullscreenExpiresAt = 0;
    return false;
  }
  const targetEnter = pendingRemoteFullscreen === "enter";
  applyFullscreenTarget(targetEnter, false);
  return true;
}

document.addEventListener("fullscreenchange", updateFullscreenUI);
document.addEventListener("webkitfullscreenchange", updateFullscreenUI);
document.addEventListener("fullscreenerror", updateFullscreenUI);
document.addEventListener("webkitfullscreenerror", updateFullscreenUI);

async function wakeConsole(playStartupChime = true) {
  if (state.booted) return;
  if (state.tvLite) {
    sfx.setSfxEnabled(false);
    if (state.screen === "playing" && !state.muted) {
      await emu.unlockAudio();
    }
    state.booted = true;
    updateSfxUI();
    return;
  }
  sfx.setSfxEnabled(state.sfxOn);
  const ok = await sfx.unlock();
  await emu.unlockAudio();
  if (!ok) return;
  state.booted = true;
  updateSfxUI();
  if (playStartupChime && state.sfxOn) {
    sfx.playStartup();
    if (state.screen === "home") sfx.startAmbience();
  }
}

async function toggleSfx() {
  if (state.tvLite) {
    updateSfxUI();
    showToast("Turn off TV Lite Mode to enable UI SFX", false);
    return;
  }
  state.sfxOn = !state.sfxOn;
  try {
    localStorage.setItem(SFX_STORAGE_KEY, state.sfxOn ? "1" : "0");
  } catch { }
  sfx.setSfxEnabled(state.sfxOn);
  await wakeConsole(false);
  updateSfxUI();
  if (state.sfxOn) {
    sfx.playSelect();
    if (state.screen === "home") sfx.startAmbience();
  } else {
    sfx.stopAmbience();
  }
}

el.tvLiteBtn?.addEventListener("click", toggleTvLiteMode);
el.sfxBtn?.addEventListener("click", toggleSfx);
el.fullscreenBtn?.addEventListener("click", () => toggleConsoleFullscreen(false));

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

  // Keep active tile centered inside overscan-safe carousel
  const activeTile = el.carousel.children[state.selectedIndex];
  const wrapWidth = el.carousel.parentElement?.clientWidth || window.innerWidth;
  if (activeTile) {
    const maxScroll = Math.max(0, el.carousel.scrollWidth - wrapWidth + 8);
    const desired = activeTile.offsetLeft - wrapWidth / 2 + activeTile.offsetWidth / 2;
    const offset = Math.max(0, Math.min(maxScroll, desired));
    el.carousel.style.transform = `translateX(-${offset}px)`;
  }

  const active = items[state.selectedIndex];
  const hueA = active.hue ?? 205;
  const hueB = (hueA + 52) % 360;
  if (el.ambientBg) {
    el.ambientBg.style.setProperty("--hue-a", String(hueA));
    el.ambientBg.style.setProperty("--hue-b", String(hueB));
  }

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
  if (el.canvas) {
    el.canvas.width = 240;
    el.canvas.height = 160;
  }
  el.dashboard.classList.add("hidden");
  el.gameStage.classList.remove("hidden");
  el.controlCenter.classList.add("hidden");
  document.body.classList.add("is-playing");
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
    state.tvFrameSkip = 0;
    emu.setFrameSkip(0);
    state.fpsFrames = 0;
    state.fpsLastTs = performance.now();

    console.info("[GBA Boot Diagnostic]", {
      crossOriginIsolated: window.crossOriginIsolated,
      canvasSize: el.canvas ? `${el.canvas.width}x${el.canvas.height}` : "none",
      audioState: emu.mod?.SDL2?.audioContext?.state || "unavailable",
      speedMultiplier: emu.mod?.getFastForwardMultiplier?.() ?? state.speed,
      timingMode: emu.mod?.getMainLoopTimingMode?.() ?? "unknown",
      timingValue: emu.mod?.getMainLoopTimingValue?.() ?? "unknown",
    });

    el.ccGameName.textContent = romRecord.name;
    updateControlCenterUI();
    await refreshControlCenterSaveBadge();
  } catch (err) {
    console.error("Failed to launch ROM:", err);
    document.body.classList.remove("is-playing");
    el.gameStage.classList.add("hidden");
    el.dashboard.classList.remove("hidden");
    ensureTickLoop();
    sfx.playBack();
    sfx.startAmbience();
    showToast(`Failed to boot ROM: ${err?.message || "Unknown error"}`, false);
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
  document.body.classList.remove("is-playing");
  ensureTickLoop();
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
  document.body.classList.add("is-playing");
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
  el.lcdOverlay.classList.toggle("hidden", state.filterIdx === 0);
  el.lcdOverlay.classList.toggle("is-scanlines", state.filterIdx === 2);

  if (el.ccSubFps) el.ccSubFps.textContent = FPS_MODES[state.fpsModeIdx];
  if (el.hudFps) {
    el.hudFps.classList.toggle("hidden", state.fpsModeIdx === 2);
  }

  el.ccSubMute.textContent = state.muted ? "Muted" : "Unmuted";
  updateScaleModeUI();
  updateSfxUI();
  updateFullscreenUI();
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
    case "scale":
      state.fillMode = !state.fillMode;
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
    case "sfx":
      await toggleSfx();
      updateControlCenterUI();
      break;
    case "fullscreen":
      await toggleConsoleFullscreen(false);
      updateControlCenterUI();
      break;
    case "tvlite":
      await toggleTvLiteMode();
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
      state.tvFrameSkip = 0;
      emu.setFrameSkip(0);
      sfx.playMenuClose();
      if (!state.tvLite && state.sfxOn) sfx.startAmbience();
      state.speed = 1;
      state.rewinding = false;
      state.activeRom = null;
      state.screen = "home";
      document.body.classList.remove("is-playing");
      ensureTickLoop();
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

  const inTextField =
    ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "TEXTAREA");

  if (inTextField) {
    return;
  }

  if (modalOpen) {
    if (ev.code === "Enter" || ev.code === "Space") {
      ev.preventDefault();
      if (!el.vaultPinModal.classList.contains("hidden")) {
        const targets = getPinModalTargets();
        targets[state.pinFocusIdx]?.click();
      } else {
        const targets = getVaultModalTargets();
        targets[state.vaultModalIdx]?.click();
      }
      return;
    }
    if (ev.code === "Backspace") {
      ev.preventDefault();
      closeVaultModals();
      return;
    }
    const modalBit = KEY_MAP[ev.code];
    if (modalBit && (ev.code.startsWith("Arrow") || modalBit === GBA_KEY.A || modalBit === GBA_KEY.B)) {
      ev.preventDefault();
      state.keyboardMask |= modalBit;
    }
    return;
  }

  if (ev.code === "KeyF" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    ev.preventDefault();
    toggleConsoleFullscreen(false);
    return;
  }

  if (pendingRemoteFullscreen) {
    const targetingFullscreen =
      state.screen === "home" &&
      state.homeZone === "topbar" &&
      getTopbarButtons()[state.topbarIdx] === el.fullscreenBtn;
    const targetingCcFullscreen =
      state.screen === "menu" && el.ccCards[state.ccIndex]?.dataset.action === "fullscreen";
    const consumed = consumePendingFullscreenIfReady();
    if (consumed && (ev.code === "Enter" || ev.code === "Space") && (targetingFullscreen || targetingCcFullscreen)) {
      ev.preventDefault();
      return;
    }
  }

  if (state.screen !== "playing" && (ev.code === "Enter" || ev.code === "Space")) {
    ev.preventDefault();
    if (state.screen === "home") {
      if (state.homeZone === "topbar") {
        getTopbarButtons()[state.topbarIdx]?.click();
      } else if (state.homeZone === "hero") {
        getHeroButtons()[state.heroBtnIdx]?.click();
      } else {
        activateSelectedTile();
      }
    } else if (state.screen === "menu") {
      executeControlAction(el.ccCards[state.ccIndex]?.dataset.action);
    }
    return;
  }

  if (ev.code === "Backspace") {
    ev.preventDefault();
    if (state.screen === "menu") {
      resumeFromMenu();
    } else if (state.screen === "home" && state.homeZone !== "carousel") {
      state.homeZone = "carousel";
      sfx.playBack();
      applyControllerFocusRing();
    }
    return;
  }

  if (state.screen === "home" && ev.code === "Delete") {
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
    if (state.screen === "playing") {
      emu.setKeys(state.keyboardMask | state.phoneMask | state.gamepadMask);
    }
  }
});

window.addEventListener("keyup", (ev) => {
  const bit = KEY_MAP[ev.code];
  if (bit) {
    state.keyboardMask &= ~bit;
    if (state.screen === "playing") {
      emu.setKeys(state.keyboardMask | state.phoneMask | state.gamepadMask);
    }
  }
});

window.addEventListener("pointerdown", () => {
  wakeConsole();
});

window.addEventListener("touchstart", () => {
  wakeConsole();
}, { passive: true });

window.addEventListener("click", (ev) => {
  wakeConsole();
  if (!ev.target?.closest?.("#fullscreen-btn, .cc-card[data-action='fullscreen']")) {
    consumePendingFullscreenIfReady();
  }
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
  return [...el.sysTabs, el.vaultBtn, el.pairPhoneBtn, el.sfxBtn, el.fullscreenBtn].filter(Boolean);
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

let hasGamepad = Boolean(
  navigator.getGamepads && Array.from(navigator.getGamepads()).some((p) => p && p.connected)
);
let tickRafId = 0;

function updateFpsHud(now) {
  if (state.screen !== "playing") return;
  if (el.canvas && (el.canvas.width !== 240 || el.canvas.height !== 160)) {
    el.canvas.width = 240;
    el.canvas.height = 160;
  }
  if (state.tvLite && state.speed === 1) {
    if (state.emaFrameMs > 20 && state.tvFrameSkip === 0 && now - state.lastFrameSkipChangeTs >= 1000) {
      state.tvFrameSkip = 1;
      state.lastFrameSkipChangeTs = now;
      emu.setFrameSkip(1);
    } else if (state.emaFrameMs < 17.5 && state.tvFrameSkip === 1 && now - state.lastFrameSkipChangeTs >= 1500) {
      state.tvFrameSkip = 0;
      state.lastFrameSkipChangeTs = now;
      emu.setFrameSkip(0);
    }
  } else if (!state.tvLite && state.tvFrameSkip !== 0) {
    state.tvFrameSkip = 0;
    emu.setFrameSkip(0);
  }
  if (now - state.fpsLastTs < 500) return;
  const elapsedSec = (now - state.fpsLastTs) / 1000;
  const fps = Math.round(state.fpsFrames / Math.max(0.1, elapsedSec));
  if (state.fpsModeIdx === 0) {
    const skipLabel = state.tvFrameSkip ? " · Skip1" : "";
    el.hudFps.textContent = `${fps} FPS · ${state.emaFrameMs.toFixed(1)}ms${skipLabel}`;
  } else if (state.fpsModeIdx === 1) {
    el.hudFps.textContent = `${fps} FPS`;
  }
  state.fpsFrames = 0;
  state.fpsLastTs = now;
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (state.screen === "playing") {
      state.wasPlayingBeforeHide = true;
      emu.pause();
    }
    suspendAllAudioContexts();
  } else if (state.wasPlayingBeforeHide && state.screen === "playing") {
    state.wasPlayingBeforeHide = false;
    emu.resume();
    if (state.muted) emu.setMuted(true);
  } else if (!state.tvLite && state.sfxOn && !state.muted && state.booted) {
    if (sfx.ctx && sfx.ctx.state === "suspended") {
      sfx.ctx.resume().catch(() => {});
    }
    if (state.screen === "home") sfx.startAmbience();
  }
});

window.addEventListener("pagehide", () => {
  if (state.screen === "playing") emu.pause();
  suspendAllAudioContexts();
});

function ensureTickLoop() {
  if (!tickRafId && (state.screen !== "playing" || hasGamepad)) {
    tickRafId = requestAnimationFrame(tick);
  }
}

window.addEventListener("gamepadconnected", () => {
  hasGamepad = true;
  ensureTickLoop();
});

window.addEventListener("gamepaddisconnected", () => {
  hasGamepad = Boolean(
    navigator.getGamepads && Array.from(navigator.getGamepads()).some((p) => p && p.connected)
  );
  if (!hasGamepad) {
    state.gamepadMask = 0;
    state.prevMenuHome = false;
  }
});

setInterval(() => {
  updateFpsHud(performance.now());
}, 500);

function tick(now) {
  tickRafId = 0;
  if (state.screen === "playing" && !hasGamepad) return;

  if (state.screen !== "playing") {
    renderParticles();
  }

  const gp = hasGamepad ? pollGamepad() : { mask: 0, home: false };
  state.gamepadMask = gp.mask;
  if (gp.home && !state.prevMenuHome) {
    if (state.screen === "playing") openControlCenter();
    else if (state.screen === "menu") resumeFromMenu();
  }
  state.prevMenuHome = gp.home;

  const merged = state.keyboardMask | state.phoneMask | state.gamepadMask;

  if (state.screen === "playing") {
    emu.setKeys(merged);
  } else {
    handleMenuNavigationEdges(merged);
  }

  ensureTickLoop();
}

// ============================================================================
// 9. NETWORKING & FILE EVENTS
// ============================================================================

function isLoopbackHost() {
  return /^(localhost|127\.0\.0\.1|::1|0\.0\.0\.0)$/i.test(window.location.hostname || "");
}

async function resolvePairingJoinUrl(code = "") {
  const suffix = code ? `?room=${encodeURIComponent(code)}` : "";
  const originJoinUrl = `${window.location.origin}/pad${suffix}`;
  if (!isLoopbackHost()) {
    return originJoinUrl;
  }
  try {
    const res = await fetch(`/api/join-info${suffix}`);
    if (res.ok) {
      const data = await res.json();
      if (data?.join_url) return data.join_url;
    }
  } catch { }
  return originJoinUrl;
}

async function refreshPairingQrPreview(code = "") {
  const joinUrl = await resolvePairingJoinUrl(code);
  if (el.pairingUrl) el.pairingUrl.textContent = joinUrl;
  if (el.pairingQr) {
    renderQRToCanvas(el.pairingQr, joinUrl, { pixelSize: 164, margin: 4 });
  }
}

net.addEventListener("room_created", async (ev) => {
  const code = ev.detail.code;
  el.pairingCode.textContent = code;
  el.netBadge.textContent = `Room ${code}`;
  el.netBadge.classList.remove("pill-muted");
  await refreshPairingQrPreview(code);
});

net.addEventListener("peer_joined", () => {
  el.pairingBadge.classList.add("is-connected");
  setPairPanelVisible(false);
  el.inputBadge.textContent = "PHONE";
  el.inputBadge.classList.add("pill-live");
  showToast("Phone Controller Paired");
});

net.addEventListener("peer_left", () => {
  state.phoneMask = 0;
  el.pairingBadge.classList.remove("is-connected");
  setPairPanelVisible(true);
  el.inputBadge.textContent = "KEY";
  el.inputBadge.classList.remove("pill-live");
  el.hudTransport.textContent = "LOCAL";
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
  } else if (ev.detail.action === "fullscreen") {
    toggleConsoleFullscreen(true);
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
    el.vaultBtn.textContent = unlocked ? "VAULT: OPEN" : "VAULT";
    el.vaultBtn.classList.toggle("pill-live", unlocked);
  }
  if (el.ccIconVault) el.ccIconVault.textContent = unlocked ? "OPEN" : "LOCK";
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
    applyTvLiteMode();
  updateFullscreenUI();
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
    applyTvLiteMode();
  updateFullscreenUI();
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
    applyTvLiteMode();
  updateFullscreenUI();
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
  applyTvLiteMode();
  updateFullscreenUI();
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

// Boot Console OS & initialize mGBA WASM runtime directly on #gba-canvas
(async () => {
  try {
    if (!window.crossOriginIsolated) {
      showToast("Warning: crossOriginIsolated is false (COOP/COEP required)", false);
    }
    await emu.init();
    const ver = emu.mod?.version;
    el.coreBadge.textContent = ver ? `${ver.projectName} ${ver.projectVersion}` : "mGBA WASM";
    el.coreBadge.classList.add("pill-live");
  } catch (err) {
    console.error("mGBA init error:", err);
    el.coreBadge.textContent = "mGBA Error";
    showToast(`Emulator init failed: ${err?.message || "Check console"}`, false);
  }
  applyTvLiteMode();
  updateScaleModeUI();
  updateFullscreenUI();
  updateVaultBadge();
  refreshPairingQrPreview("");
  await refreshLibrary();
  if (vault.isUnlocked()) {
    syncVaultGames();
  }
  net.connect();
  ensureTickLoop();
})();
