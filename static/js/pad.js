/**
 * pad.js — DualSense Landscape Multi-Touch Phone Controller + Chunked ROM Beamer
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
  dpadZone: document.getElementById("dpad-zone"),
  dpadArms: {
    up: document.querySelector(".dpad-up"),
    right: document.querySelector(".dpad-right"),
    down: document.querySelector(".dpad-down"),
    left: document.querySelector(".dpad-left"),
  },
  faceZone: document.getElementById("face-zone"),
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

// Separate active masks per touch zone for seamless multi-touch combinations
let dpadMask = 0;
let faceMask = 0;
let shoulderSelectMask = 0;

function vibrateTap() {
  if (navigator.vibrate) {
    try {
      navigator.vibrate(12);
    } catch {}
  }
}

function syncInputState() {
  const next = (dpadMask | faceMask | shoulderSelectMask) & 0x3ff;
  if (next !== currentMask) {
    // Haptic pulse only on newly pressed bits
    if ((next & ~currentMask) !== 0) vibrateTap();
    currentMask = next;
    seqCounter = (seqCounter + 1) & 0xffff;
    net.sendInput(currentMask, seqCounter);
  }
}

// ============================================================================
// 1. CONTINUOUS MULTI-TOUCH D-PAD (SLIDE ACROSS WITHOUT LIFTING THUMB)
// ============================================================================

let dpadTouchId = null;

function computeDpadFromPoint(clientX, clientY) {
  const rect = el.dpadZone.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const dx = clientX - cx;
  const dy = clientY - cy;
  const dist = Math.hypot(dx, dy);
  const deadzone = rect.width * 0.12;

  let mask = 0;
  if (dist > deadzone) {
    const angle = Math.atan2(dy, dx); // -PI..PI, 0 = right, PI/2 = down
    const deg = (angle * 180) / Math.PI;
    if (deg >= -67.5 && deg <= 67.5) mask |= GBA_KEY.RIGHT;
    if (deg >= 112.5 || deg <= -112.5) mask |= GBA_KEY.LEFT;
    if (deg >= -157.5 && deg <= -22.5) mask |= GBA_KEY.UP;
    if (deg >= 22.5 && deg <= 157.5) mask |= GBA_KEY.DOWN;
  }

  dpadMask = mask;
  el.dpadArms.up.classList.toggle("is-pressed", Boolean(mask & GBA_KEY.UP));
  el.dpadArms.right.classList.toggle("is-pressed", Boolean(mask & GBA_KEY.RIGHT));
  el.dpadArms.down.classList.toggle("is-pressed", Boolean(mask & GBA_KEY.DOWN));
  el.dpadArms.left.classList.toggle("is-pressed", Boolean(mask & GBA_KEY.LEFT));
  syncInputState();
}

el.dpadZone.addEventListener(
  "touchstart",
  (ev) => {
    ev.preventDefault();
    if (dpadTouchId === null && ev.changedTouches.length > 0) {
      const t = ev.changedTouches[0];
      dpadTouchId = t.identifier;
      computeDpadFromPoint(t.clientX, t.clientY);
    }
  },
  { passive: false }
);

el.dpadZone.addEventListener(
  "touchmove",
  (ev) => {
    ev.preventDefault();
    for (const t of ev.changedTouches) {
      if (t.identifier === dpadTouchId) {
        computeDpadFromPoint(t.clientX, t.clientY);
        break;
      }
    }
  },
  { passive: false }
);

function endDpadTouch(ev) {
  ev.preventDefault();
  for (const t of ev.changedTouches) {
    if (t.identifier === dpadTouchId) {
      dpadTouchId = null;
      dpadMask = 0;
      Object.values(el.dpadArms).forEach((arm) => arm.classList.remove("is-pressed"));
      syncInputState();
      break;
    }
  }
}

el.dpadZone.addEventListener("touchend", endDpadTouch, { passive: false });
el.dpadZone.addEventListener("touchcancel", endDpadTouch, { passive: false });

// ============================================================================
// 2. MULTI-TOUCH FACE BUTTONS (HOLD RUN + JUMP OR SLIDE ACROSS B & A)
// ============================================================================

function updateFaceButtonsFromTouches(touchList) {
  const rectA = el.btnA.getBoundingClientRect();
  const rectB = el.btnB.getBoundingClientRect();
  const pad = 10;

  let hitA = false;
  let hitB = false;
  for (const t of touchList) {
    // Only check touches that started inside or near faceZone
    const x = t.clientX;
    const y = t.clientY;
    if (x >= rectA.left - pad && x <= rectA.right + pad && y >= rectA.top - pad && y <= rectA.bottom + pad) {
      hitA = true;
    }
    if (x >= rectB.left - pad && x <= rectB.right + pad && y >= rectB.top - pad && y <= rectB.bottom + pad) {
      hitB = true;
    }
  }

  faceMask = (hitA ? GBA_KEY.A : 0) | (hitB ? GBA_KEY.B : 0);
  el.btnA.classList.toggle("is-pressed", hitA);
  el.btnB.classList.toggle("is-pressed", hitB);
  syncInputState();
}

const handleFaceTouch = (ev) => {
  ev.preventDefault();
  updateFaceButtonsFromTouches(ev.touches);
};

el.faceZone.addEventListener("touchstart", handleFaceTouch, { passive: false });
el.faceZone.addEventListener("touchmove", handleFaceTouch, { passive: false });
el.faceZone.addEventListener("touchend", handleFaceTouch, { passive: false });
el.faceZone.addEventListener("touchcancel", handleFaceTouch, { passive: false });

// ============================================================================
// 3. SHOULDERS (L / R) + SELECT / START + HOME + MOUSE TESTING FALLBACK
// ============================================================================

const buttonTouchMap = new Map(); // buttonEl -> Set<touchId>

function wireDiscreteButton(btn) {
  const keyBit = Number(btn.dataset.key);
  const activeIds = new Set();
  buttonTouchMap.set(btn, activeIds);

  const refreshDiscreteMask = () => {
    let m = 0;
    for (const [b, ids] of buttonTouchMap.entries()) {
      const pressed = ids.size > 0;
      b.classList.toggle("is-pressed", pressed);
      if (pressed) m |= Number(b.dataset.key);
    }
    shoulderSelectMask = m;
    syncInputState();
  };

  btn.addEventListener(
    "touchstart",
    (ev) => {
      ev.preventDefault();
      for (const t of ev.changedTouches) activeIds.add(t.identifier);
      refreshDiscreteMask();
    },
    { passive: false }
  );

  const onEnd = (ev) => {
    ev.preventDefault();
    for (const t of ev.changedTouches) activeIds.delete(t.identifier);
    refreshDiscreteMask();
  };

  btn.addEventListener("touchend", onEnd, { passive: false });
  btn.addEventListener("touchcancel", onEnd, { passive: false });

  // Pointer fallback for desktop browser testing
  btn.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    btn.classList.add("is-pressed");
    shoulderSelectMask |= keyBit;
    syncInputState();
  });
  const onMouseUp = () => {
    if (btn.classList.contains("is-pressed")) {
      btn.classList.remove("is-pressed");
      shoulderSelectMask &= ~keyBit;
      syncInputState();
    }
  };
  btn.addEventListener("mouseup", onMouseUp);
  btn.addEventListener("mouseleave", onMouseUp);
}

wireDiscreteButton(el.btnL);
wireDiscreteButton(el.btnR);
el.touchKeys.forEach(wireDiscreteButton);

// Mouse fallback for A/B buttons during desktop verification
[el.btnA, el.btnB].forEach((btn) => {
  const keyBit = Number(btn.dataset.key);
  btn.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    btn.classList.add("is-pressed");
    faceMask |= keyBit;
    syncInputState();
  });
  const release = () => {
    if (btn.classList.contains("is-pressed")) {
      btn.classList.remove("is-pressed");
      faceMask &= ~keyBit;
      syncInputState();
    }
  };
  btn.addEventListener("mouseup", release);
  btn.addEventListener("mouseleave", release);
});

el.homeBtn.addEventListener(
  "touchstart",
  (ev) => {
    ev.preventDefault();
    vibrateTap();
    net.sendControl("home");
  },
  { passive: false }
);

el.homeBtn.addEventListener("click", () => {
  vibrateTap();
  net.sendControl("home");
});

// ============================================================================
// 4. FULLSCREEN LANDSCAPE LOCK & CHUNKED ROM BEAMER
// ============================================================================

el.fullscreenBtn.addEventListener("click", async () => {
  try {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
      if (screen.orientation?.lock) {
        await screen.orientation.lock("landscape").catch(() => {});
      }
      el.fullscreenBtn.textContent = "Exit Full";
    } else {
      await document.exitFullscreen();
      el.fullscreenBtn.textContent = "Fullscreen";
    }
  } catch {}
});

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
  el.pairError.textContent = "Console host disconnected.";
  el.padSurface.classList.add("hidden");
  el.pairScreen.classList.remove("hidden");
});

net.addEventListener("transport", (ev) => {
  const t = ev.detail.transport;
  el.transportBadge.classList.remove("tel-webrtc", "tel-ws");
  el.padSurface.classList.remove("is-webrtc", "is-ws");
  if (t === "webrtc") {
    el.transportBadge.textContent = "WebRTC <10ms";
    el.transportBadge.classList.add("tel-webrtc");
    el.padSurface.classList.add("is-webrtc");
  } else if (t === "websocket") {
    el.transportBadge.textContent = "WS Fallback";
    el.transportBadge.classList.add("tel-ws");
    el.padSurface.classList.add("is-ws");
  } else {
    el.transportBadge.textContent = "Offline";
  }
});

net.addEventListener("error", (ev) => {
  el.pairError.textContent = ev.detail.message || "Connection error.";
});

// Auto-join if opened via QR code (/pad?room=1234)
const urlParams = new URLSearchParams(location.search);
const roomParam = urlParams.get("room");
if (roomParam && /^\d{4}$/.test(roomParam)) {
  el.roomInput.value = roomParam;
  pendingRoom = roomParam;
}
net.connect();
