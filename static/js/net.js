/**
 * net.js — Pure ES6 WebRTC DataChannel + WebSocket Fallback + Inline QR Generator
 * Zero external dependencies or CDN scripts.
 */

// ============================================================================
// 1. PURE-JS QR CODE GENERATOR (ISO/IEC 18004, Byte Mode, EC Level L, V1–V6)
// ============================================================================

const QR_SPEC_L = [
  // [version, size, totalDataBytes, ecBytesPerBlock, numBlocks, alignCenters]
  null,
  [1, 21, 19, 7, 1, []],
  [2, 25, 34, 10, 1, [6, 18]],
  [3, 29, 55, 15, 1, [6, 22]],
  [4, 33, 80, 20, 1, [6, 26]],
  [5, 37, 108, 26, 1, [6, 30]],
  [6, 41, 136, 18, 2, [6, 34]],
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(ecCount) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEC(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

function encodeDataBits(bytes, totalDataBytes) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8); // Char count (8 bits for V1-V9)
  for (const b of bytes) pushBits(b, 8);

  const maxBits = totalDataBytes * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < termLen; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (bits.length < maxBits) {
    pushBits(padBytes[padIdx % 2], 8);
    padIdx++;
  }

  const out = new Uint8Array(totalDataBytes);
  for (let i = 0; i < totalDataBytes; i++) {
    let val = 0;
    for (let b = 0; b < 8; b++) {
      val = (val << 1) | bits[i * 8 + b];
    }
    out[i] = val;
  }
  return out;
}

function buildCodewords(bytes, spec) {
  const [, , totalDataBytes, ecBytesPerBlock, numBlocks] = spec;
  const data = encodeDataBits(bytes, totalDataBytes);
  const blockLen = totalDataBytes / numBlocks;
  const dataBlocks = [];
  const ecBlocks = [];

  for (let b = 0; b < numBlocks; b++) {
    const slice = data.slice(b * blockLen, (b + 1) * blockLen);
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEC(slice, ecBytesPerBlock));
  }

  const finalBytes = [];
  for (let i = 0; i < blockLen; i++) {
    for (let b = 0; b < numBlocks; b++) finalBytes.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < ecBytesPerBlock; i++) {
    for (let b = 0; b < numBlocks; b++) finalBytes.push(ecBlocks[b][i]);
  }
  return new Uint8Array(finalBytes);
}

function computeFormatBits(maskIdx) {
  // EC Level L = 01
  const data = (0b01 << 3) | maskIdx;
  let rem = data << 10;
  const gen = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) {
      rem ^= gen << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function createBaseMatrix(spec) {
  const [version, size, , , , alignCenters] = spec;
  // values: -1 unset, 0 light, 1 dark
  const grid = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setModule = (r, c, dark, isReserved = true) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    grid[r][c] = dark ? 1 : 0;
    if (isReserved) reserved[r][c] = 1;
  };

  const drawFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setModule(r, c, inOuter && (onBorder || inCore), true);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0;
    setModule(6, i, dark, true);
    setModule(i, 6, dark, true);
  }

  // Alignment patterns
  if (alignCenters.length > 0) {
    for (const r of alignCenters) {
      for (const c of alignCenters) {
        if (reserved[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
            setModule(r + dr, c + dc, dark, true);
          }
        }
      }
    }
  }

  // Dark module
  setModule(4 * version + 9, 8, true, true);

  // Reserve format info areas
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = 1;
    if (i < 7) reserved[size - 1 - i][8] = 1;
  }

  return { grid, reserved, size };
}

function placeData(grid, reserved, size, codewords) {
  const bits = [];
  for (const byte of codewords) {
    for (let b = 7; b >= 0; b--) bits.push((byte >>> b) & 1);
  }

  let bitIdx = 0;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--; // Skip vertical timing column
    for (let i = 0; i < size; i++) {
      const r = upward ? size - 1 - i : i;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!reserved[r][c]) {
          grid[r][c] = bitIdx < bits.length ? bits[bitIdx++] : 0;
        }
      }
    }
    upward = !upward;
  }
}

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function applyMaskAndFormat(baseGrid, reserved, size, maskIdx) {
  const g = baseGrid.map((row) => new Int8Array(row));
  const fn = MASK_FNS[maskIdx];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!reserved[r][c] && fn(r, c)) {
        g[r][c] ^= 1;
      }
    }
  }

  const fmt = computeFormatBits(maskIdx);
  const bit = (i) => (fmt >>> i) & 1;

  const topLeftCols = [0, 1, 2, 3, 4, 5, 7, 8];
  for (let i = 0; i < 8; i++) g[8][topLeftCols[i]] = bit(14 - i);
  const topLeftRows = [7, 5, 4, 3, 2, 1, 0];
  for (let i = 0; i < 7; i++) g[topLeftRows[i]][8] = bit(6 - i);

  for (let i = 0; i < 7; i++) g[size - 1 - i][8] = bit(14 - i);
  for (let i = 0; i < 8; i++) g[8][size - 8 + i] = bit(7 - i);

  return g;
}

function evaluatePenalty(g, size) {
  let penalty = 0;
  // Rule 1: 5+ consecutive same color in row/col
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (g[r][c] === g[r][c - 1]) {
        run++;
      } else {
        if (run >= 5) penalty += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) penalty += 3 + (run - 5);
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (g[r][c] === g[r - 1][c]) {
        run++;
      } else {
        if (run >= 5) penalty += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) penalty += 3 + (run - 5);
  }

  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = g[r][c];
      if (v === g[r][c + 1] && v === g[r + 1][c] && v === g[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 3: 1:1:3:1:1 patterns
  const matchPattern = (arr, idx) => {
    const p = [1, 0, 1, 1, 1, 0, 1];
    for (let k = 0; k < 7; k++) if (arr[idx + k] !== p[k]) return false;
    const leftClear = idx >= 4 && arr[idx - 1] === 0 && arr[idx - 2] === 0 && arr[idx - 3] === 0 && arr[idx - 4] === 0;
    const rightClear = idx + 10 < arr.length && arr[idx + 7] === 0 && arr[idx + 8] === 0 && arr[idx + 9] === 0 && arr[idx + 10] === 0;
    return leftClear || rightClear;
  };
  const colArr = new Int8Array(size);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c <= size - 7; c++) {
      if (matchPattern(g[r], c)) penalty += 40;
    }
  }
  for (let c = 0; c < size; c++) {
    for (let r = 0; r < size; r++) colArr[r] = g[r][c];
    for (let r = 0; r <= size - 7; r++) {
      if (matchPattern(colArr, r)) penalty += 40;
    }
  }

  // Rule 4: dark ratio
  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) if (g[r][c] === 1) dark++;
  }
  const pct = (dark * 100) / (size * size);
  const prev5 = Math.floor(pct / 5) * 5;
  const next5 = prev5 + 5;
  penalty += Math.min(Math.abs(prev5 - 50) / 5, Math.abs(next5 - 50) / 5) * 10;

  return penalty;
}

export function generateQRMatrix(text) {
  const bytes = new TextEncoder().encode(text);
  let spec = null;
  for (let v = 1; v < QR_SPEC_L.length; v++) {
    const maxBytes = QR_SPEC_L[v][2] - 2; // 4-bit mode + 8-bit count + 4-bit term <= 2 bytes overhead
    if (bytes.length <= maxBytes) {
      spec = QR_SPEC_L[v];
      break;
    }
  }
  if (!spec) {
    throw new Error(`QR payload too long (${bytes.length} bytes, max 134).`);
  }

  const codewords = buildCodewords(bytes, spec);
  const { grid, reserved, size } = createBaseMatrix(spec);
  placeData(grid, reserved, size, codewords);

  let bestGrid = null;
  let bestPenalty = Infinity;
  for (let m = 0; m < 8; m++) {
    const candidate = applyMaskAndFormat(grid, reserved, size, m);
    const p = evaluatePenalty(candidate, size);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestGrid = candidate;
    }
  }
  return bestGrid;
}

export function renderQRToCanvas(canvas, text, options = {}) {
  const {
    darkColor = "#0b0f19",
    lightColor = "#ffffff",
    margin = 2,
    pixelSize = 180,
  } = options;
  const matrix = generateQRMatrix(text);
  const count = matrix.length;
  const total = count + margin * 2;
  const scale = Math.max(2, Math.floor(pixelSize / total));
  const dim = total * scale;

  canvas.width = dim;
  canvas.height = dim;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = lightColor;
  ctx.fillRect(0, 0, dim, dim);

  ctx.fillStyle = darkColor;
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (matrix[r][c] === 1) {
        ctx.fillRect((c + margin) * scale, (r + margin) * scale, scale, scale);
      }
    }
  }
}

// ============================================================================
// 2. WEBRTC DATACHANNEL + WEBSOCKET FALLBACK NETWORK CLIENT
// ============================================================================

const DEFAULT_ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

function getIceServers() {
  const h = (location.hostname || "").toLowerCase();
  const isLocal =
    h === "localhost" ||
    h === "127.0.0.1" ||
    h.startsWith("192.168.") ||
    h.startsWith("10.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h);
  // Skip external STUN lookups on local Wi-Fi for instant LAN ICE gathering
  return isLocal ? [] : DEFAULT_ICE_SERVERS;
}

const ROM_CHUNK_SIZE = 16 * 1024; // 16 KB chunks fit comfortably in WebRTC & WS frames

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64ToUint8Array(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export class GbaNetClient extends EventTarget {
  constructor(role = "host") {
    super();
    this.role = role; // "host" | "pad"
    this.ws = null;
    this.pc = null;
    this.inputChannel = null;
    this.bulkChannel = null;
    this.roomCode = null;
    this.peerConnected = false;
    this.transport = "disconnected"; // "disconnected" | "websocket" | "webrtc"
    this._pingTimer = null;
    this._iceFallbackTimer = null;
    this._pendingIce = [];
    this._incomingRom = null;
    this._closed = false;
    this._lastInputSeq = -1;
    this._echoTimer = null;
    this._holdSyncTimer = null;
    this._lastSentMask = 0;
  }

  _emit(name, detail = {}) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  _setTransport(mode) {
    if (this.transport !== mode) {
      this.transport = mode;
      this._emit("transport", { transport: mode });
    }
  }

  connect() {
    this._closed = false;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${location.host}/ws`;
    this.ws = new WebSocket(url);
    this.ws.binaryType = "arraybuffer";

    this.ws.addEventListener("open", () => {
      this._setTransport("websocket");
      this._startHeartbeat();
      if (this.role === "host") {
        this._sendWS({ type: "create" });
      }
      this._emit("ws_open");
    });

    this.ws.addEventListener("message", (ev) => {
      if (ev.data instanceof ArrayBuffer && ev.data.byteLength >= 4) {
        const view = new DataView(ev.data);
        this._acceptInput(view.getUint16(0, true), view.getUint16(2, true), "websocket");
        return;
      }
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      this._handleWSMessage(msg);
    });

    this.ws.addEventListener("close", () => {
      this._stopHeartbeat();
      this._teardownPeer();
      this._setTransport("disconnected");
      this._emit("ws_close");
    });

    this.ws.addEventListener("error", () => {
      this._emit("error", { code: "ws_error", message: "WebSocket connection error." });
    });
  }

  close() {
    this._closed = true;
    this._stopHeartbeat();
    this._teardownPeer();
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) {
      this.ws.close(1000);
    }
    this.ws = null;
    this._setTransport("disconnected");
  }

  joinRoom(code) {
    const clean = String(code || "").trim();
    this._sendWS({ type: "join", code: clean });
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    this._pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this._sendWS({ type: "ping", ts: Date.now() });
      }
    }, 25000);
  }

  _stopHeartbeat() {
    if (this._pingTimer) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
  }

  _sendWS(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  async _handleWSMessage(msg) {
    switch (msg.type) {
      case "room_created":
        this.roomCode = msg.code;
        this._emit("room_created", { code: msg.code });
        break;
      case "room_joined":
        this.roomCode = msg.code;
        this.peerConnected = true;
        this._emit("room_joined", { code: msg.code });
        break;
      case "peer_joined":
        this.peerConnected = true;
        this._lastInputSeq = -1;
        this._emit("peer_joined", { code: msg.code, role: msg.role });
        if (this.role === "host") {
          await this._initiateWebRTC();
        }
        break;
      case "peer_left":
        this.peerConnected = false;
        this._lastInputSeq = -1;
        this._teardownPeer();
        this._setTransport(this.ws && this.ws.readyState === WebSocket.OPEN ? "websocket" : "disconnected");
        this._emit("peer_left", { role: msg.role });
        break;
      case "signal":
        await this._handleSignal(msg.data);
        break;
      case "input":
        this._acceptInput(msg.keys >>> 0, msg.seq ?? 0, "websocket");
        break;
      case "control":
        this._emit("control", { action: msg.action, payload: msg.payload, via: "websocket" });
        break;
      case "rom_meta":
      case "rom_chunk":
      case "rom_done":
      case "rom_ack":
        this._handleRomMessage(msg);
        break;
      case "error":
        this._emit("error", { code: msg.code, message: msg.message });
        break;
      default:
        break;
    }
  }

  _createPeerConnection() {
    this._teardownPeer();
    let pc;
    try {
      pc = new RTCPeerConnection({ iceServers: getIceServers() });
    } catch {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this._setTransport("websocket");
      }
      return null;
    }
    this.pc = pc;
    this._pendingIce = [];

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this._sendWS({ type: "signal", data: { candidate: ev.candidate } });
      }
    };

    pc.oniceconnectionstatechange = () => {
      const iceState = pc.iceConnectionState;
      if (iceState === "failed" || iceState === "disconnected" || iceState === "closed") {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this._setTransport("websocket");
        }
      }
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === "connected") {
        clearTimeout(this._iceFallbackTimer);
      } else if (state === "failed" || state === "disconnected" || state === "closed") {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this._setTransport("websocket");
        }
      }
    };

    // Fallback check: if WebRTC isn't open within 3.5s (e.g. restricted on plain HTTP LAN), stay on WebSocket
    this._iceFallbackTimer = setTimeout(() => {
      if (!this._isInputChannelOpen() && this.ws && this.ws.readyState === WebSocket.OPEN) {
        this._setTransport("websocket");
      }
    }, 3500);

    return pc;
  }

  _acceptInput(keys, seq, via) {
    if (seq > 0) {
      if (this._lastInputSeq >= 0) {
        const delta = (seq - this._lastInputSeq) & 0xffff;
        if (delta === 0 || delta >= 0x8000) return;
      }
      this._lastInputSeq = seq & 0xffff;
    }
    this._emit("input", { keys: keys & 0x3ff, seq: this._lastInputSeq, via });
  }

  _wireInputChannel(ch) {
    this.inputChannel = ch;
    ch.binaryType = "arraybuffer";
    ch.onopen = () => {
      this._setTransport("webrtc");
    };
    ch.onclose = () => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this._setTransport("websocket");
      }
    };
    ch.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer && ev.data.byteLength >= 4) {
        const view = new DataView(ev.data);
        const keys = view.getUint16(0, true);
        const seq = view.getUint16(2, true);
        this._acceptInput(keys, seq, "webrtc");
      } else if (typeof ev.data === "string") {
        try {
          const parsed = JSON.parse(ev.data);
          this._acceptInput(parsed.keys >>> 0, parsed.seq ?? 0, "webrtc");
        } catch {}
      }
    };
  }

  _wireBulkChannel(ch) {
    this.bulkChannel = ch;
    ch.binaryType = "arraybuffer";
    ch.bufferedAmountLowThreshold = 64 * 1024;
    ch.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        this._handleBinaryRomChunk(ev.data);
      } else if (typeof ev.data === "string") {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "control") {
            this._emit("control", { action: msg.action, payload: msg.payload, via: "webrtc" });
          } else {
            this._handleRomMessage(msg);
          }
        } catch {}
      }
    };
  }

  async _initiateWebRTC() {
    if (typeof RTCPeerConnection === "undefined") {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) this._setTransport("websocket");
      return;
    }
    try {
      const pc = this._createPeerConnection();
      if (!pc) return;

      const inputCh = pc.createDataChannel("input", { ordered: false, maxRetransmits: 0 });
      this._wireInputChannel(inputCh);

      const bulkCh = pc.createDataChannel("bulk", { ordered: true });
      this._wireBulkChannel(bulkCh);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this._sendWS({ type: "signal", data: { sdp: pc.localDescription } });
    } catch {
      this._teardownPeer();
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this._setTransport("websocket");
      }
    }
  }

  async _handleSignal(data) {
    if (!data || typeof RTCPeerConnection === "undefined") {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) this._setTransport("websocket");
      return;
    }

    try {
      if (data.sdp) {
        if (data.sdp.type === "offer") {
          const pc = this._createPeerConnection();
          if (!pc) return;
          pc.ondatachannel = (ev) => {
            if (ev.channel.label === "input") this._wireInputChannel(ev.channel);
            else if (ev.channel.label === "bulk") this._wireBulkChannel(ev.channel);
          };
          await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
          await this._flushPendingIce();
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          this._sendWS({ type: "signal", data: { sdp: pc.localDescription } });
        } else if (data.sdp.type === "answer" && this.pc) {
          await this.pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
          await this._flushPendingIce();
        }
      } else if (data.candidate) {
        if (this.pc && this.pc.remoteDescription) {
          try {
            await this.pc.addIceCandidate(new RTCIceCandidate(data.candidate));
          } catch {}
        } else {
          this._pendingIce.push(data.candidate);
        }
      }
    } catch {
      this._teardownPeer();
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this._setTransport("websocket");
      }
    }
  }

  async _flushPendingIce() {
    if (!this.pc) return;
    for (const c of this._pendingIce) {
      try {
        await this.pc.addIceCandidate(new RTCIceCandidate(c));
      } catch {}
    }
    this._pendingIce = [];
  }

  _teardownPeer() {
    clearTimeout(this._iceFallbackTimer);
    clearTimeout(this._echoTimer);
    clearInterval(this._holdSyncTimer);
    this._holdSyncTimer = null;
    if (this.inputChannel) {
      try { this.inputChannel.close(); } catch {}
      this.inputChannel = null;
    }
    if (this.bulkChannel) {
      try { this.bulkChannel.close(); } catch {}
      this.bulkChannel = null;
    }
    if (this.pc) {
      try { this.pc.close(); } catch {}
      this.pc = null;
    }
    this._pendingIce = [];
  }

  _isInputChannelOpen() {
    return this.inputChannel && this.inputChannel.readyState === "open";
  }

  _isBulkChannelOpen() {
    return this.bulkChannel && this.bulkChannel.readyState === "open";
  }

  _sendInputPacket(keysMask, seq) {
    const buf = new ArrayBuffer(4);
    const view = new DataView(buf);
    view.setUint16(0, keysMask & 0xffff, true);
    view.setUint16(2, seq & 0xffff, true);
    if (this._isInputChannelOpen()) {
      this.inputChannel.send(buf);
      return "webrtc";
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(buf);
      return "websocket";
    }
    return "disconnected";
  }

  // Ultra-low-latency 4-byte binary frame over WebRTC UDP DataChannel (or binary WS)
  sendInput(keysMask, seq = 0) {
    this._lastSentMask = keysMask & 0x3ff;
    const via = this._sendInputPacket(this._lastSentMask, seq);

    // 10 ms micro-echo guards against single dropped UDP WebRTC frames (deduped by seq)
    clearTimeout(this._echoTimer);
    if (via === "webrtc") {
      this._echoTimer = setTimeout(() => {
        this._sendInputPacket(this._lastSentMask, seq);
      }, 10);
    }

    // Light 100 ms held-key state sync so held/released state never drifts
    if (this._lastSentMask !== 0 && !this._holdSyncTimer) {
      this._holdSyncTimer = setInterval(() => {
        if (this._lastSentMask === 0) {
          clearInterval(this._holdSyncTimer);
          this._holdSyncTimer = null;
          return;
        }
        this._sendInputPacket(this._lastSentMask, 0);
      }, 100);
    } else if (this._lastSentMask === 0 && this._holdSyncTimer) {
      clearInterval(this._holdSyncTimer);
      this._holdSyncTimer = null;
    }

    return via;
  }

  sendControl(action, payload = null) {
    const packet = { type: "control", action, payload };
    if (this._isBulkChannelOpen()) {
      this.bulkChannel.send(JSON.stringify(packet));
      return "webrtc";
    }
    this._sendWS(packet);
    return "websocket";
  }

  // Send a .gba File or ArrayBuffer in 16 KB chunks over WebRTC DataChannel (or WS fallback)
  async sendRomFile(file, onProgress = null) {
    const buffer = await file.arrayBuffer();
    const totalBytes = buffer.byteLength;
    const totalChunks = Math.ceil(totalBytes / ROM_CHUNK_SIZE);
    const transferId = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

    const meta = {
      type: "rom_meta",
      transferId,
      name: file.name,
      size: totalBytes,
      totalChunks,
    };

    const useWebRTC = this._isBulkChannelOpen();
    if (useWebRTC) {
      this.bulkChannel.send(JSON.stringify(meta));
    } else {
      this._sendWS(meta);
    }

    const bytes = new Uint8Array(buffer);
    for (let idx = 0; idx < totalChunks; idx++) {
      const start = idx * ROM_CHUNK_SIZE;
      const end = Math.min(start + ROM_CHUNK_SIZE, totalBytes);
      const slice = bytes.subarray(start, end);

      if (useWebRTC && this._isBulkChannelOpen()) {
        // Backpressure control for large 16-32 MB ROMs
        if (this.bulkChannel.bufferedAmount > 512 * 1024) {
          await new Promise((resolve) => {
            const onLow = () => {
              this.bulkChannel.removeEventListener("bufferedamountlow", onLow);
              resolve();
            };
            this.bulkChannel.addEventListener("bufferedamountlow", onLow);
          });
        }
        // Binary frame: 4-byte uint32 chunk index + raw slice bytes
        const frame = new Uint8Array(4 + slice.byteLength);
        new DataView(frame.buffer).setUint32(0, idx, true);
        frame.set(slice, 4);
        this.bulkChannel.send(frame.buffer);
      } else {
        this._sendWS({
          type: "rom_chunk",
          transferId,
          index: idx,
          data: arrayBufferToBase64(slice),
        });
        // Yield briefly on WS fallback so we don't saturate event loop
        if (idx % 8 === 0) await new Promise((r) => setTimeout(r, 4));
      }

      if (onProgress) onProgress((idx + 1) / totalChunks, end, totalBytes);
    }

    const doneMsg = { type: "rom_done", transferId };
    if (useWebRTC && this._isBulkChannelOpen()) {
      this.bulkChannel.send(JSON.stringify(doneMsg));
    } else {
      this._sendWS(doneMsg);
    }
    return useWebRTC ? "webrtc" : "websocket";
  }

  _handleRomMessage(msg) {
    if (msg.type === "rom_meta") {
      this._incomingRom = {
        transferId: msg.transferId,
        name: msg.name,
        size: msg.size,
        totalChunks: msg.totalChunks,
        buffer: new Uint8Array(msg.size),
        receivedChunks: 0,
      };
      this._emit("rom_progress", { name: msg.name, progress: 0, received: 0, total: msg.size });
    } else if (msg.type === "rom_chunk" && this._incomingRom && msg.transferId === this._incomingRom.transferId) {
      const chunk = base64ToUint8Array(msg.data);
      const offset = msg.index * ROM_CHUNK_SIZE;
      this._incomingRom.buffer.set(chunk, offset);
      this._incomingRom.receivedChunks++;
      const progress = this._incomingRom.receivedChunks / Math.max(1, this._incomingRom.totalChunks);
      this._emit("rom_progress", {
        name: this._incomingRom.name,
        progress,
        received: Math.min(offset + chunk.byteLength, this._incomingRom.size),
        total: this._incomingRom.size,
      });
    } else if (msg.type === "rom_done" && this._incomingRom && msg.transferId === this._incomingRom.transferId) {
      const completed = this._incomingRom;
      this._incomingRom = null;
      this._emit("rom_received", {
        name: completed.name,
        size: completed.size,
        bytes: completed.buffer,
      });
      const ack = { type: "rom_ack", transferId: msg.transferId, name: completed.name };
      if (this._isBulkChannelOpen()) this.bulkChannel.send(JSON.stringify(ack));
      else this._sendWS(ack);
    } else if (msg.type === "rom_ack") {
      this._emit("rom_ack", { transferId: msg.transferId, name: msg.name });
    }
  }

  _handleBinaryRomChunk(arrayBuffer) {
    if (!this._incomingRom || arrayBuffer.byteLength < 4) return;
    const view = new DataView(arrayBuffer);
    const idx = view.getUint32(0, true);
    const chunk = new Uint8Array(arrayBuffer, 4);
    const offset = idx * ROM_CHUNK_SIZE;
    if (offset + chunk.byteLength <= this._incomingRom.size) {
      this._incomingRom.buffer.set(chunk, offset);
      this._incomingRom.receivedChunks++;
      const progress = this._incomingRom.receivedChunks / Math.max(1, this._incomingRom.totalChunks);
      this._emit("rom_progress", {
        name: this._incomingRom.name,
        progress,
        received: Math.min(offset + chunk.byteLength, this._incomingRom.size),
        total: this._incomingRom.size,
      });
    }
  }
}
