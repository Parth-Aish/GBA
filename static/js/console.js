/**
 * console.js — PS5 Console OS, IndexedDB Library, @thenick775/mgba-wasm@2.6.0 Adapter,
 * Keyboard/Gamepad/Phone Input Fusion, & PS Control Center.
 */

import { GbaNetClient, renderQRToCanvas } from "/static/js/net.js";
import mGBA from "/static/core/mgba.js";

// GBA active-high key bitmask shared with pad.js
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

function uint8ToBase64(bytes) {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

// ============================================================================
// 1. INDEXEDDB LIBRARY & SAVE-STATE THUMBNAIL STORE
// ============================================================================

class ConsoleDB {
  constructor() {
    this.db = null;
  }

  async open() {
    if (this.db) return this.db;
    this.db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("gba_console_db", 1);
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
    return all.sort((a, b) => (b.lastPlayedAt || b.addedAt) - (a.lastPlayedAt || a.addedAt));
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
}

// ============================================================================
// 2. OFFICIAL mGBA-WASM EMULATOR ADAPTER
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
    const mod = await mGBA({ canvas: this.canvas });
    await mod.FSInit();
    // Route all input through our unified Keyboard + Gamepad + Phone mapper
    mod.toggleInput(false);
    mod.setCoreSettings({
      allowOpposingDirections: true,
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
        // Debounce IDBFS sync when game writes battery save data
        clearTimeout(this._syncTimer);
        this._syncTimer = setTimeout(() => {
          this.mod?.FSSync().catch(() => {});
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

    const paths = this.mod.filePaths();
    const safeName = this.sanitizeFilename(romRecord.id, romRecord.filename || `${romRecord.name}.gba`);
    const romPath = `${paths.gamePath}/${safeName}`;
    const bytes = new Uint8Array(romRecord.bytes);

    this.mod.FS.writeFile(romPath, bytes);
    const loaded = this.mod.loadGame(romPath);
    if (!loaded) {
      throw new Error("mGBA failed to load ROM.");
    }
    this.activeRomPath = romPath;
    await this.unlockAudio();
    return loaded;
  }

  async unlockAudio() {
    if (!this.mod) return;
    try {
      const ac = this.mod.SDL2?.audioContext;
      if (ac && ac.state === "suspended") {
        await ac.resume();
      }
      this.mod.resumeAudio();
    } catch {}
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
    } catch {}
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
    } catch {}
    await this.mod.FSSync();
    this.activeRomPath = null;
  }
}

// ============================================================================
// 3. CONSOLE OS CONTROLLER
// ============================================================================

const db = new ConsoleDB();
const net = new GbaNetClient("host");

const el = {
  ambientBg: document.getElementById("ambient-bg"),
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
  heroTitle: document.getElementById("hero-title"),
  heroSubtitle: document.getElementById("hero-subtitle"),
  heroPrimaryBtn: document.getElementById("hero-primary-btn"),
  heroSecondaryBtn: document.getElementById("hero-secondary-btn"),
  romFileInput: document.getElementById("rom-file-input"),
  gameStage: document.getElementById("game-stage"),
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
  ccSubMute: document.getElementById("cc-sub-mute"),
  ccCards: Array.from(document.querySelectorAll("#cc-actions .cc-card")),
  toastStack: document.getElementById("toast-stack"),
};

const state = {
  screen: "home", // "home" | "playing" | "menu"
  roms: [],
  selectedIndex: 0,
  ccIndex: 0,
  activeRom: null,
  speed: 1,
  rewinding: false,
  lcdFilter: false,
  muted: false,
  keyboardMask: 0,
  phoneMask: 0,
  gamepadMask: 0,
  prevMergedMask: 0,
  prevMenuHome: false,
  fpsFrames: 0,
  fpsLastTs: performance.now(),
};

const emu = new EmulatorAdapter(el.canvas, () => {
  state.fpsFrames++;
});

function showToast(message) {
  const node = document.createElement("div");
  node.className = "toast";
  node.textContent = message;
  el.toastStack.appendChild(node);
  setTimeout(() => node.remove(), 3200);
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

// ============================================================================
// 4. DASHBOARD & CAROUSEL RENDERING
// ============================================================================

function getCarouselItems() {
  return [
    { kind: "add", id: "__add__", name: "Add ROM", headerTitle: "IMPORT", size: 0, hue: 202 },
    ...state.roms.map((r) => ({ kind: "rom", ...r })),
  ];
}

function renderDashboard() {
  const items = getCarouselItems();
  if (state.selectedIndex >= items.length) state.selectedIndex = Math.max(0, items.length - 1);

  el.carousel.innerHTML = "";
  items.forEach((item, idx) => {
    const tile = document.createElement("button");
    tile.type = "button";
    tile.className = "game-tile" + (idx === state.selectedIndex ? " is-active" : "");
    tile.style.setProperty("--tile-hue", String(item.hue ?? 210));
    tile.innerHTML = `
      <span class="tile-badge">${item.kind === "add" ? "NEW" : "GBA"}</span>
      <span class="tile-icon">${item.kind === "add" ? "+" : item.name.slice(0, 2).toUpperCase()}</span>
      <span class="tile-name"></span>
    `;
    tile.querySelector(".tile-name").textContent = item.name;
    tile.addEventListener("click", () => {
      if (state.selectedIndex !== idx) {
        state.selectedIndex = idx;
        renderDashboard();
      } else {
        activateSelectedTile();
      }
    });
    el.carousel.appendChild(tile);
  });

  const active = items[state.selectedIndex];
  const hueA = active.hue ?? 205;
  const hueB = (hueA + 48) % 360;
  el.ambientBg.style.setProperty("--hue-a", String(hueA));
  el.ambientBg.style.setProperty("--hue-b", String(hueB));

  if (active.kind === "add") {
    el.heroTag.textContent = "BRING YOUR OWN ROM";
    el.heroTitle.textContent = "Add a GBA ROM";
    el.heroSubtitle.textContent =
      "Select a .gba file from your computer, drag & drop onto this window, or beam one directly from your phone.";
    el.heroPrimaryBtn.querySelector("span").textContent = "Select .gba File";
    el.heroSecondaryBtn.classList.add("hidden");
  } else {
    el.heroTag.textContent = `GBA CARTRIDGE · ${active.headerTitle} · ${formatBytes(active.size)}`;
    el.heroTitle.textContent = active.name;
    el.heroSubtitle.textContent = "Stored locally in browser IndexedDB. Press Enter, A, or click Play to boot.";
    el.heroPrimaryBtn.querySelector("span").textContent = "Play Game";
    el.heroSecondaryBtn.classList.remove("hidden");
  }
}

async function refreshLibrary(selectId = null) {
  state.roms = await db.listRoms();
  if (selectId) {
    const items = getCarouselItems();
    const idx = items.findIndex((x) => x.id === selectId);
    if (idx >= 0) state.selectedIndex = idx;
  } else if (state.roms.length > 0 && state.selectedIndex === 0) {
    state.selectedIndex = 1;
  }
  renderDashboard();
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
    el.romFileInput.click();
    return;
  }
  await launchRom(active);
}

async function launchRom(romRecord) {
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

    romRecord.lastPlayedAt = Date.now();
    await db.putRom(romRecord);

    state.activeRom = romRecord;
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
    showToast("Failed to boot ROM");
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
// 5. PS CONTROL CENTER OVERLAY
// ============================================================================

async function openControlCenter() {
  if (state.screen !== "playing") return;
  state.screen = "menu";
  state.ccIndex = 0;
  emu.pause();
  await refreshControlCenterSaveBadge();
  updateControlCenterUI();
  el.controlCenter.classList.remove("hidden");
}

function resumeFromMenu() {
  if (state.screen !== "menu") return;
  state.screen = "playing";
  el.controlCenter.classList.add("hidden");
  emu.resume();
}

function updateControlCenterUI() {
  el.ccCards.forEach((c, idx) => c.classList.toggle("is-selected", idx === state.ccIndex));
  if (el.ccSubRewind) el.ccSubRewind.textContent = state.rewinding ? "Rewinding" : "Off";
  el.ccSubSpeed.textContent = `${state.speed}x`;
  el.hudSpeed.textContent = state.rewinding ? "REWIND" : `${state.speed}x`;
  el.ccSubFilter.textContent = state.lcdFilter ? "Subtle LCD Grid" : "Pixel Crisp";
  el.lcdOverlay.classList.toggle("hidden", !state.lcdFilter);
  el.ccSubMute.textContent = state.muted ? "Muted" : "Unmuted";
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
        showToast("Quick Save stored in IndexedDB");
      } else {
        showToast("Quick Save failed");
      }
      break;
    }
    case "quickload": {
      if (!state.activeRom) break;
      const ok = emu.quickLoad(0);
      if (ok) {
        showToast("Quick State loaded");
        resumeFromMenu();
      } else {
        showToast("No saved state in slot 0");
      }
      break;
    }
    case "rewind":
      state.rewinding = !state.rewinding;
      emu.setRewind(state.rewinding);
      updateControlCenterUI();
      if (state.rewinding) {
        showToast("Rewind active (press Esc/Home to stop)");
        resumeFromMenu();
      }
      break;
    case "speed":
      state.speed = state.speed === 1 ? 2 : state.speed === 2 ? 4 : 1;
      emu.setSpeed(state.speed);
      updateControlCenterUI();
      break;
    case "filter":
      state.lcdFilter = !state.lcdFilter;
      updateControlCenterUI();
      break;
    case "mute":
      state.muted = !state.muted;
      emu.setMuted(state.muted);
      updateControlCenterUI();
      break;
    case "home":
      await emu.quitToHome();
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
// 6. UNIFIED INPUT (KEYBOARD + USB/BT GAMEPAD + PHONE CONTROLLER)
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
  // Unlock Web Audio on first keyboard interaction
  emu.unlockAudio();

  if (ev.code === "Escape") {
    ev.preventDefault();
    if (state.screen === "playing") openControlCenter();
    else if (state.screen === "menu") resumeFromMenu();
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
  emu.unlockAudio();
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

function handleMenuNavigationEdges(mask) {
  const rising = mask & ~state.prevMergedMask;
  state.prevMergedMask = mask;
  if (!rising) return;

  if (state.screen === "home") {
    const items = getCarouselItems();
    if (rising & GBA_KEY.LEFT) {
      state.selectedIndex = (state.selectedIndex - 1 + items.length) % items.length;
      renderDashboard();
    } else if (rising & GBA_KEY.RIGHT) {
      state.selectedIndex = (state.selectedIndex + 1) % items.length;
      renderDashboard();
    } else if (rising & GBA_KEY.A) {
      activateSelectedTile();
    }
  } else if (state.screen === "menu") {
    const total = el.ccCards.length;
    if (rising & GBA_KEY.LEFT) {
      state.ccIndex = (state.ccIndex - 1 + total) % total;
      updateControlCenterUI();
    } else if (rising & GBA_KEY.RIGHT) {
      state.ccIndex = (state.ccIndex + 1) % total;
      updateControlCenterUI();
    } else if (rising & GBA_KEY.A) {
      executeControlAction(el.ccCards[state.ccIndex]?.dataset.action);
    } else if (rising & GBA_KEY.B) {
      resumeFromMenu();
    }
  }
}

// ============================================================================
// 7. INPUT & TELEMETRY LOOP (mGBA DRIVES ITS OWN PTHREADED MAIN LOOP)
// ============================================================================

function tick(now) {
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
    if (now - state.fpsLastTs >= 1000) {
      el.hudFps.textContent = `${state.fpsFrames} FPS`;
      state.fpsFrames = 0;
      state.fpsLastTs = now;
    }
  } else {
    handleMenuNavigationEdges(merged);
  }

  requestAnimationFrame(tick);
}

// ============================================================================
// 8. NETWORKING & FILE EVENTS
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
  } catch {}

  if (el.pairingUrl) el.pairingUrl.textContent = joinUrl;
  renderQRToCanvas(el.pairingQr, joinUrl, { pixelSize: 156, margin: 4 });
});

net.addEventListener("peer_joined", () => {
  el.pairingBadge.classList.add("is-connected");
  el.inputBadge.textContent = "Phone Connected";
  el.inputBadge.classList.add("pill-live");
  showToast("Phone controller paired");
});

net.addEventListener("peer_left", () => {
  state.phoneMask = 0;
  el.pairingBadge.classList.remove("is-connected");
  el.inputBadge.textContent = "Keyboard";
  el.inputBadge.classList.remove("pill-live");
  el.hudTransport.textContent = "Local";
  showToast("Phone disconnected");
});

net.addEventListener("transport", (ev) => {
  const t = ev.detail.transport;
  const label = t === "webrtc" ? "WebRTC P2P" : t === "websocket" ? "WS Signaling" : "Offline";
  el.netBadge.textContent = net.roomCode ? `${label} · ${net.roomCode}` : label;
  el.hudTransport.textContent = t === "webrtc" ? "WebRTC" : t === "websocket" ? "WS Fallback" : "Local";
});

net.addEventListener("input", (ev) => {
  state.phoneMask = ev.detail.keys & 0x3ff;
});

net.addEventListener("control", (ev) => {
  if (ev.detail.action === "home") {
    if (state.screen === "playing") openControlCenter();
    else if (state.screen === "menu") resumeFromMenu();
  }
});

net.addEventListener("rom_progress", (ev) => {
  if (ev.detail.progress === 0) {
    showToast(`Receiving "${ev.detail.name}" from phone...`);
  }
});

net.addEventListener("rom_received", async (ev) => {
  await importRomBytes(ev.detail.name, ev.detail.bytes, { autoLaunch: true });
});

el.heroPrimaryBtn.addEventListener("click", activateSelectedTile);
el.heroSecondaryBtn.addEventListener("click", async () => {
  const active = getCarouselItems()[state.selectedIndex];
  if (active && active.kind === "rom") {
    await db.deleteRom(active.id);
    await refreshLibrary();
    showToast(`Removed "${active.name}"`);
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

// Drag & Drop .gba ROM support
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

// Boot Console OS & initialize mGBA WASM runtime
(async () => {
  try {
    if (!window.crossOriginIsolated) {
      showToast("Warning: crossOriginIsolated is false (COOP/COEP required)");
    }
    await emu.init();
    const ver = emu.mod?.version;
    el.coreBadge.textContent = ver ? `${ver.projectName} ${ver.projectVersion}` : "mGBA WASM";
    el.coreBadge.classList.add("pill-live");
  } catch (err) {
    console.error("mGBA init error:", err);
    el.coreBadge.textContent = "mGBA Error";
  }
  await refreshLibrary();
  net.connect();
  requestAnimationFrame(tick);
})();
