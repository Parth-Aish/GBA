/**
 * pad.js — Zero-Delay Multi-Pointer DualSense Phone Controller + Chunked ROM Beamer.
 * Uses Pointer Events with pointer capture so rapid slides, diagonal D-pad sweeps,
 * and simultaneous multi-finger combos (L + D-Pad + B + A) never drop or stick.
 */

import { GbaNetClient } from "/static/js/net.js";

const GBA_KEY = {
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

const net = new GbaNetClient("pad");

const el = {
  pairScreen: document.getElementById("pair-screen"),
  padSurface: document.getElementById("pad-surface"),
  roomInput: document.getElementById("room-code-input"),
  connectBtn: document.getElementById("connect-btn"),
  pairError: document.getElementById("pair-error"),
  roomBadge: document.getElementById("pad-room-badge"),
  transportBadge: document.getElementById("pad-transport-badge"),
  fullscreenBtn: document.getElementById("fullscreen-btn"),
  consoleFullscreenBtn: document.getElementById("console-fullscreen-btn"),
  dpadZone: document.getElementById("dpad-zone"),
  dpadWing: document.querySelector(".pad-wing-left"),
  dpadArms: {
    up: document.querySelector(".dpad-up"),
    right: document.querySelector(".dpad-right"),
    down: document.querySelector(".dpad-down"),
    left: document.querySelector(".dpad-left"),
  },
  faceZone: document.getElementById("face-zone"),
  faceWing: document.querySelector(".pad-wing-right"),
  btnA: document.getElementById("btn-a"),
  btnB: document.getElementById("btn-b"),
  btnL: document.getElementById("btn-l"),
  btnR: document.getElementById("btn-r"),
  touchKeys: Array.from(document.querySelectorAll(".touch-key")),
  homeBtn: document.getElementById("home-btn"),
  beamBtn: document.getElementById("beam-rom-btn"),
  beamWrap: document.getElementById("beam-progress-wrap"),
  beamBar: document.getElementById("beam-progress-bar"),
  beamStatus: document.getElementById("beam-status"),
  romInput: document.getElementById("pad-rom-input"),
};

let currentMask = 0;
let seqCounter = 0;
let wsReady = false;
let pendingRoom = null;

// Per-zone active pointer maps
const dpadPointers = new Map(); // pointerId -> mask
const facePointers = new Map(); // pointerId -> mask
const discretePointers = new Map(); // pointerId -> { btn, keyBit }

let dpadMask = 0;
let faceMask = 0;
let discreteMask = 0;

function vibrateTap() {
  if (navigator.vibrate) {
    try {
      navigator.vibrate(8);
    } catch {}
  }
}

function syncInputState() {
  const next = (dpadMask | faceMask | discreteMask) & 0x3ff;
  if (next !== currentMask) {
    const newlyPressed = (next & ~currentMask) !== 0;
    currentMask = next;
    seqCounter = ((seqCounter + 1) % 65534) + 1; // 1..65535 non-zero monotonic
    net.sendInput(currentMask, seqCounter);
    if (newlyPressed) setTimeout(vibrateTap, 0);
  }
}

function clearAllHeldInputs() {
  dpadPointers.clear();
  facePointers.clear();
  discretePointers.clear();
  dpadMask = 0;
  faceMask = 0;
  discreteMask = 0;
  Object.values(el.dpadArms).forEach((arm) => arm.classList.remove("is-pressed"));
  el.btnA.classList.remove("is-pressed");
  el.btnB.classList.remove("is-pressed");
  [el.btnL, el.btnR, ...el.touchKeys].forEach((b) => b.classList.remove("is-pressed"));
  syncInputState();
}

window.addEventListener("blur", clearAllHeldInputs);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) clearAllHeldInputs();
});

// ============================================================================
// 1. ZERO-DELAY MULTI-POINTER D-PAD (SLIDE ACROSS + FORGIVING SECTORS)
// ============================================================================

function dpadDirectionFromPoint(clientX, clientY) {
  const rect = el.dpadZone.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const dx = clientX - cx;
  const dy = clientY - cy;
  const dist = Math.hypot(dx, dy);
  const deadzone = rect.width * 0.08;

  if (dist <= deadzone) return 0;

  let mask = 0;
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (deg >= -67.5 && deg <= 67.5) mask |= GBA_KEY.RIGHT;
  if (deg >= 112.5 || deg <= -112.5) mask |= GBA_KEY.LEFT;
  if (deg >= -157.5 && deg <= -22.5) mask |= GBA_KEY.UP;
  if (deg >= 22.5 && deg <= 157.5) mask |= GBA_KEY.DOWN;
  return mask;
}

function recomputeDpadMask() {
  let m = 0;
  for (const val of dpadPointers.values()) m |= val;
  dpadMask = m;
  el.dpadArms.up.classList.toggle("is-pressed", Boolean(m & GBA_KEY.UP));
  el.dpadArms.right.classList.toggle("is-pressed", Boolean(m & GBA_KEY.RIGHT));
  el.dpadArms.down.classList.toggle("is-pressed", Boolean(m & GBA_KEY.DOWN));
  el.dpadArms.left.classList.toggle("is-pressed", Boolean(m & GBA_KEY.LEFT));
  syncInputState();
}

const dpadSurface = el.dpadWing || el.dpadZone;

dpadSurface.addEventListener("pointerdown", (ev) => {
  ev.preventDefault();
  try { dpadSurface.setPointerCapture(ev.pointerId); } catch {}
  dpadPointers.set(ev.pointerId, dpadDirectionFromPoint(ev.clientX, ev.clientY));
  recomputeDpadMask();
});

dpadSurface.addEventListener("pointermove", (ev) => {
  if (!dpadPointers.has(ev.pointerId)) return;
  ev.preventDefault();
  dpadPointers.set(ev.pointerId, dpadDirectionFromPoint(ev.clientX, ev.clientY));
  recomputeDpadMask();
});

function releaseDpadPointer(ev) {
  if (!dpadPointers.has(ev.pointerId)) return;
  dpadPointers.delete(ev.pointerId);
  recomputeDpadMask();
}

dpadSurface.addEventListener("pointerup", releaseDpadPointer);
dpadSurface.addEventListener("pointercancel", releaseDpadPointer);
dpadSurface.addEventListener("lostpointercapture", releaseDpadPointer);

// ============================================================================
// 2. MULTI-POINTER FACE BUTTONS (GENEROUS HIT CIRCLES + SEAMLESS B+A SLIDES)
// ============================================================================

function faceMaskFromPoint(clientX, clientY) {
  const rA = el.btnA.getBoundingClientRect();
  const rB = el.btnB.getBoundingClientRect();
  const cxA = rA.left + rA.width / 2;
  const cyA = rA.top + rA.height / 2;
  const cxB = rB.left + rB.width / 2;
  const cyB = rB.top + rB.height / 2;
  const radA = (rA.width / 2) * 1.38;
  const radB = (rB.width / 2) * 1.38;

  let m = 0;
  if (Math.hypot(clientX - cxA, clientY - cyA) <= radA) m |= GBA_KEY.A;
  if (Math.hypot(clientX - cxB, clientY - cyB) <= radB) m |= GBA_KEY.B;
  return m;
}

function recomputeFaceMask() {
  let m = 0;
  for (const val of facePointers.values()) m |= val;
  faceMask = m;
  el.btnA.classList.toggle("is-pressed", Boolean(m & GBA_KEY.A));
  el.btnB.classList.toggle("is-pressed", Boolean(m & GBA_KEY.B));
  syncInputState();
}

const faceSurface = el.faceWing || el.faceZone;

faceSurface.addEventListener("pointerdown", (ev) => {
  ev.preventDefault();
  try { faceSurface.setPointerCapture(ev.pointerId); } catch {}
  facePointers.set(ev.pointerId, faceMaskFromPoint(ev.clientX, ev.clientY));
  recomputeFaceMask();
});

faceSurface.addEventListener("pointermove", (ev) => {
  if (!facePointers.has(ev.pointerId)) return;
  ev.preventDefault();
  facePointers.set(ev.pointerId, faceMaskFromPoint(ev.clientX, ev.clientY));
  recomputeFaceMask();
});

function releaseFacePointer(ev) {
  if (!facePointers.has(ev.pointerId)) return;
  facePointers.delete(ev.pointerId);
  recomputeFaceMask();
}

faceSurface.addEventListener("pointerup", releaseFacePointer);
faceSurface.addEventListener("pointercancel", releaseFacePointer);
faceSurface.addEventListener("lostpointercapture", releaseFacePointer);

// ============================================================================
// 3. SHOULDERS (L / R) + SELECT / START + PS HOME
// ============================================================================

const discreteButtons = [el.btnL, el.btnR, ...el.touchKeys];

function recomputeDiscreteMask() {
  let m = 0;
  const pressedBtns = new Set();
  for (const entry of discretePointers.values()) {
    m |= entry.keyBit;
    pressedBtns.add(entry.btn);
  }
  discreteMask = m;
  discreteButtons.forEach((b) => b.classList.toggle("is-pressed", pressedBtns.has(b)));
  syncInputState();
}

discreteButtons.forEach((btn) => {
  const keyBit = Number(btn.dataset.key);
  btn.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    try { btn.setPointerCapture(ev.pointerId); } catch {}
    discretePointers.set(ev.pointerId, { btn, keyBit });
    recomputeDiscreteMask();
  });

  const onUp = (ev) => {
    if (!discretePointers.has(ev.pointerId)) return;
    discretePointers.delete(ev.pointerId);
    recomputeDiscreteMask();
  };
  btn.addEventListener("pointerup", onUp);
  btn.addEventListener("pointercancel", onUp);
  btn.addEventListener("lostpointercapture", onUp);
});

el.homeBtn.addEventListener("pointerdown", (ev) => {
  ev.preventDefault();
  vibrateTap();
  net.sendControl("home");
});

// Prevent browser touch scrolling/zooming across the entire gamepad surface
document.addEventListener(
  "touchstart",
  (ev) => {
    if (!el.padSurface.classList.contains("hidden") && !ev.target.closest(".beam-btn, .tel-btn, input")) {
      ev.preventDefault();
    }
  },
  { passive: false }
);
document.addEventListener(
  "touchmove",
  (ev) => {
    if (!el.padSurface.classList.contains("hidden")) {
      ev.preventDefault();
    }
  },
  { passive: false }
);

// ============================================================================
// 4. FULLSCREEN LANDSCAPE LOCK & CHUNKED ROM BEAMER
// ============================================================================

function isPadFullscreen() {
  return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
}

function updatePadFullscreenLabel() {
  if (!el.fullscreenBtn) return;
  el.fullscreenBtn.textContent = isPadFullscreen() ? "Exit Pad" : "Pad Full";
}

document.addEventListener("fullscreenchange", updatePadFullscreenLabel);
document.addEventListener("webkitfullscreenchange", updatePadFullscreenLabel);

el.fullscreenBtn?.addEventListener("click", async () => {
  try {
    if (!isPadFullscreen()) {
      const root = document.documentElement;
      const req = root.requestFullscreen?.bind(root) || root.webkitRequestFullscreen?.bind(root);
      if (req) await req();
      screen.orientation?.lock?.("landscape")?.catch(() => {});
    } else {
      const exit = document.exitFullscreen?.bind(document) || document.webkitExitFullscreen?.bind(document);
      if (exit) await exit();
    }
  } catch { }
  updatePadFullscreenLabel();
});

let lastTvFullscreenSentTs = 0;
function triggerConsoleFullscreen(ev) {
  if (ev) ev.preventDefault();
  const now = performance.now();
  if (now - lastTvFullscreenSentTs < 320) return;
  lastTvFullscreenSentTs = now;
  vibrateTap();
  net.sendControl("fullscreen");
}

el.consoleFullscreenBtn?.addEventListener("pointerup", triggerConsoleFullscreen);
el.consoleFullscreenBtn?.addEventListener("click", triggerConsoleFullscreen);

el.beamBtn.addEventListener("click", () => {
  el.romInput.click();
});

el.romInput.addEventListener("change", async (ev) => {
  const file = ev.target.files?.[0];
  if (!file) return;
  el.beamWrap.classList.remove("hidden");
  el.beamBar.style.width = "0%";
  el.beamStatus.textContent = `Sending ${file.name}...`;

  try {
    const via = await net.sendRomFile(file, (pct) => {
      el.beamBar.style.width = `${Math.round(pct * 100)}%`;
    });
    el.beamStatus.textContent = `Sent via ${via.toUpperCase()}!`;
  } catch {
    el.beamStatus.textContent = "Transfer failed";
  }
  ev.target.value = "";
});

net.addEventListener("rom_ack", (ev) => {
  el.beamStatus.textContent = `Loaded on console: ${ev.detail.name}`;
});

// ============================================================================
// 5. PAIRING & NETWORK EVENTS
// ============================================================================

function attemptJoin(code) {
  const clean = String(code || "").trim();
  if (!/^\d{4}$/.test(clean)) {
    el.pairError.textContent = "Please enter a valid 4-digit room code.";
    return;
  }
  el.pairError.textContent = "";
  pendingRoom = clean;
  if (wsReady) {
    net.joinRoom(clean);
  }
}

el.connectBtn.addEventListener("click", () => attemptJoin(el.roomInput.value));
el.roomInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") attemptJoin(el.roomInput.value);
});

net.addEventListener("ws_open", () => {
  wsReady = true;
  if (pendingRoom) net.joinRoom(pendingRoom);
});

net.addEventListener("room_joined", (ev) => {
  el.pairScreen.classList.add("hidden");
  el.padSurface.classList.remove("hidden");
  el.roomBadge.textContent = `ROOM ${ev.detail.code}`;
});

net.addEventListener("peer_left", () => {
  clearAllHeldInputs();
  el.pairError.textContent = "Console host disconnected.";
  el.padSurface.classList.add("hidden");
  el.pairScreen.classList.remove("hidden");
});

net.addEventListener("transport", (ev) => {
  const t = ev.detail.transport;
  el.transportBadge.classList.remove("tel-webrtc", "tel-ws");
  el.padSurface.classList.remove("is-webrtc", "is-ws");
  if (t === "webrtc") {
    el.transportBadge.textContent = "WebRTC <5ms";
    el.transportBadge.classList.add("tel-webrtc");
    el.padSurface.classList.add("is-webrtc");
  } else if (t === "websocket") {
    el.transportBadge.textContent = "WS Live";
    el.transportBadge.classList.add("tel-ws");
    el.padSurface.classList.add("is-ws");
  } else {
    el.transportBadge.textContent = "Offline";
  }
});

net.addEventListener("error", (ev) => {
  el.pairError.textContent = ev.detail.message || "Connection error.";
});

const urlParams = new URLSearchParams(location.search);
const roomParam = urlParams.get("room");
if (roomParam && /^\d{4}$/.test(roomParam)) {
  el.roomInput.value = roomParam;
  pendingRoom = roomParam;
}
net.connect();
