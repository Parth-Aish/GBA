/**
 * vault.js — 4-Digit PIN + Firebase Anonymous Auth + Cloud Firestore Chunked Vault.
 * Uses Google's official Identity Toolkit & Firestore REST APIs directly over CORS fetch()
 * so zero external CDN <script> tags are loaded under COEP: require-corp.
 */

export const VAULT_STORAGE_KEY = "gba_vault_session_v1";
const CHUNK_RAW_BYTES = 700_000; // ~933 KB base64 -> safely below Firestore 1 MiB doc limit

export function uint8ToBase64(bytes) {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

export function base64ToUint8(b64) {
  if (!b64) return new Uint8Array(0);
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function resizeCoverToWebP(file, size = 300) {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  // Center-crop square cover
  const srcMin = Math.min(bitmap.width, bitmap.height);
  const sx = (bitmap.width - srcMin) / 2;
  const sy = (bitmap.height - srcMin) / 2;
  ctx.drawImage(bitmap, sx, sy, srcMin, srcMin, 0, 0, size, size);
  bitmap.close();

  const webp = canvas.toDataURL("image/webp", 0.85);
  if (webp.startsWith("data:image/webp")) return webp;
  return canvas.toDataURL("image/png");
}

function slugifyGameId(title, sizeBytes) {
  const slug = String(title || "game")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 36);
  const suffix = `${sizeBytes.toString(36)}_${Date.now().toString(36).slice(-4)}`;
  return `${slug || "rom"}_${suffix}`;
}

function fromFirestoreFields(fields = {}) {
  return {
    title: fields.title?.stringValue || "Untitled ROM",
    coverDataUrl: fields.coverDataUrl?.stringValue || "",
    chunkCount: Number(fields.chunkCount?.integerValue || 0),
    sizeBytes: Number(fields.sizeBytes?.integerValue || 0),
    saveBase64: fields.saveBase64?.stringValue || "",
    updatedAt: Number(fields.updatedAt?.integerValue || 0),
  };
}

export class FirebaseVaultClient {
  constructor() {
    this.session = this._loadSession();
  }

  _loadSession() {
    try {
      const raw = localStorage.getItem(VAULT_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed?.unlocked && parsed?.firebaseConfig?.apiKey && parsed?.firebaseConfig?.projectId) {
        return parsed;
      }
    } catch {}
    return null;
  }

  _saveSession(session) {
    this.session = session;
    if (session) {
      localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(session));
    } else {
      localStorage.removeItem(VAULT_STORAGE_KEY);
    }
  }

  isUnlocked() {
    return Boolean(this.session?.unlocked && this.session?.firebaseConfig?.projectId);
  }

  getUid() {
    return this.session?.uid || "";
  }

  lock() {
    this._saveSession(null);
  }

  async unlockWithPin(pin) {
    const res = await fetch("/api/vault/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: String(pin || "").trim() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.unlocked || !data.firebaseConfig) {
      throw new Error(data.error || "Failed to unlock vault.");
    }

    const auth = await this._signInAnonymously(data.firebaseConfig.apiKey);
    this._saveSession({
      unlocked: true,
      firebaseConfig: data.firebaseConfig,
      idToken: auth.idToken,
      refreshToken: auth.refreshToken,
      uid: auth.uid,
      expiresAt: auth.expiresAt,
    });
    return this.session;
  }

  async _signInAnonymously(apiKey) {
    // Equivalent to Firebase SDK signInAnonymously(auth)
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        mode: "cors",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ returnSecureToken: true }),
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.idToken) {
      throw new Error(data.error?.message || "Firebase Anonymous Auth failed.");
    }
    return {
      idToken: data.idToken,
      refreshToken: data.refreshToken,
      uid: data.localId,
      expiresAt: Date.now() + Number(data.expiresIn || 3600) * 1000,
    };
  }

  async _refreshIdToken(apiKey, refreshToken) {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });
    const res = await fetch(
      `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        mode: "cors",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.id_token) {
      return this._signInAnonymously(apiKey);
    }
    return {
      idToken: data.id_token,
      refreshToken: data.refresh_token || refreshToken,
      uid: data.user_id || this.session?.uid || "",
      expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000,
    };
  }

  async ensureAuthToken() {
    if (!this.isUnlocked()) throw new Error("Vault is locked.");
    const { apiKey } = this.session.firebaseConfig;
    if (!this.session.idToken || Date.now() >= (this.session.expiresAt || 0) - 60_000) {
      const auth = this.session.refreshToken
        ? await this._refreshIdToken(apiKey, this.session.refreshToken)
        : await this._signInAnonymously(apiKey);
      this._saveSession({ ...this.session, ...auth });
    }
    return this.session.idToken;
  }

  _docsBase() {
    const projectId = this.session.firebaseConfig.projectId;
    return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents`;
  }

  async _fsFetch(path, options = {}) {
    const token = await this.ensureAuthToken();
    const res = await fetch(`${this._docsBase()}${path}`, {
      mode: "cors",
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers || {}),
      },
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error?.message || `Firestore error (${res.status})`);
    }
    return res.status === 204 ? null : res.json();
  }

  async listGames() {
    if (!this.isUnlocked()) return [];
    const games = [];
    let pageToken = "";
    do {
      const qs = pageToken
        ? `?pageSize=100&pageToken=${encodeURIComponent(pageToken)}`
        : "?pageSize=100";
      const data = await this._fsFetch(`/vault/games/items${qs}`);
      for (const doc of data.documents || []) {
        const gameId = doc.name.split("/").pop();
        games.push({ gameId, ...fromFirestoreFields(doc.fields) });
      }
      pageToken = data.nextPageToken || "";
    } while (pageToken);

    return games.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  async uploadGame({ title, romBytes, coverDataUrl = "", onProgress = null }) {
    const bytes = romBytes instanceof Uint8Array ? romBytes : new Uint8Array(romBytes);
    const sizeBytes = bytes.byteLength;
    const chunkCount = Math.ceil(sizeBytes / CHUNK_RAW_BYTES);
    const gameId = slugifyGameId(title, sizeBytes);

    let completed = 0;
    const indices = Array.from({ length: chunkCount }, (_, i) => i);
    const concurrency = 3;

    const uploadChunk = async (idx) => {
      const start = idx * CHUNK_RAW_BYTES;
      const slice = bytes.subarray(start, Math.min(start + CHUNK_RAW_BYTES, sizeBytes));
      await this._fsFetch(`/vault/games/items/${encodeURIComponent(gameId)}/chunks/${idx}`, {
        method: "PATCH",
        body: JSON.stringify({
          fields: {
            index: { integerValue: String(idx) },
            data: { stringValue: uint8ToBase64(slice) },
          },
        }),
      });
      completed++;
      if (onProgress) onProgress(completed / (chunkCount + 1), completed, chunkCount);
    };

    for (let i = 0; i < indices.length; i += concurrency) {
      await Promise.all(indices.slice(i, i + concurrency).map(uploadChunk));
    }

    const updatedAt = Date.now();
    await this._fsFetch(`/vault/games/items/${encodeURIComponent(gameId)}`, {
      method: "PATCH",
      body: JSON.stringify({
        fields: {
          title: { stringValue: String(title || "Untitled ROM") },
          coverDataUrl: { stringValue: String(coverDataUrl || "") },
          chunkCount: { integerValue: String(chunkCount) },
          sizeBytes: { integerValue: String(sizeBytes) },
          saveBase64: { stringValue: "" },
          updatedAt: { integerValue: String(updatedAt) },
        },
      }),
    });
    if (onProgress) onProgress(1, chunkCount, chunkCount);

    return { gameId, title, coverDataUrl, chunkCount, sizeBytes, saveBase64: "", updatedAt };
  }

  async downloadGameRom(gameId, chunkCount, sizeBytes, onProgress = null) {
    const out = new Uint8Array(sizeBytes);
    const concurrency = 4;
    let done = 0;

    const fetchChunk = async (idx) => {
      const doc = await this._fsFetch(
        `/vault/games/items/${encodeURIComponent(gameId)}/chunks/${idx}`
      );
      const b64 = doc?.fields?.data?.stringValue || "";
      const chunk = base64ToUint8(b64);
      const offset = idx * CHUNK_RAW_BYTES;
      out.set(chunk, offset);
      done++;
      if (onProgress) onProgress(done / Math.max(1, chunkCount), done, chunkCount);
    };

    const indices = Array.from({ length: chunkCount }, (_, i) => i);
    for (let i = 0; i < indices.length; i += concurrency) {
      await Promise.all(indices.slice(i, i + concurrency).map(fetchChunk));
    }
    return out;
  }

  async updateGameSave(gameId, saveBytes) {
    if (!this.isUnlocked() || !gameId || !saveBytes) return;
    const b64 = uint8ToBase64(saveBytes);
    const updatedAt = Date.now();
    await this._fsFetch(
      `/vault/games/items/${encodeURIComponent(gameId)}?updateMask.fieldPaths=saveBase64&updateMask.fieldPaths=updatedAt`,
      {
        method: "PATCH",
        body: JSON.stringify({
          fields: {
            saveBase64: { stringValue: b64 },
            updatedAt: { integerValue: String(updatedAt) },
          },
        }),
      }
    );
  }

  async deleteGame(gameId, chunkCount = 0) {
    for (let idx = 0; idx < chunkCount; idx++) {
      await this._fsFetch(
        `/vault/games/items/${encodeURIComponent(gameId)}/chunks/${idx}`,
        { method: "DELETE" }
      ).catch(() => {});
    }
    await this._fsFetch(`/vault/games/items/${encodeURIComponent(gameId)}`, {
      method: "DELETE",
    });
  }
}
