"""
Stateless FastAPI signaling & static server for the Custom GBA Web Console.

Responsibilities:
  - Enforce COOP / COEP headers on all HTTP responses (enables SharedArrayBuffer / high-res timers).
  - Serve static frontend assets, WASM core, and PWA manifest.
  - Manage ephemeral 4-digit pairing rooms in RAM only (zero disk persistence).
  - Relay WebRTC SDP/ICE signaling and provide automatic WebSocket fallback for
    controller inputs and chunked ROM transfers.
"""

from __future__ import annotations

import json
import os
import secrets
import socket
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional
from urllib.parse import quote

try:
    from dotenv import load_dotenv
except ImportError:
    load_dotenv = None

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.types import ASGIApp, Message, Receive, Scope, Send

BASE_DIR = Path(__file__).resolve().parent
if load_dotenv is not None:
    load_dotenv(BASE_DIR / ".env")
STATIC_DIR = BASE_DIR / "static"
STATIC_DIR.mkdir(parents=True, exist_ok=True)

ROOM_TTL_SECONDS = 3600.0
MAX_ROOMS = 2000
MAX_WS_TEXT_BYTES = 256 * 1024  # 256 KB cap per signaling/fallback message


class SecurityHeadersMiddleware:
    """Pure ASGI middleware injecting COOP/COEP headers on all HTTP responses."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        is_cross_origin_entry = path in {"/", "/health"}
        corp_val = b"cross-origin" if is_cross_origin_entry else b"same-origin"

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                extra = [
                    (b"cross-origin-opener-policy", b"same-origin"),
                    (b"cross-origin-embedder-policy", b"require-corp"),
                    (b"cross-origin-resource-policy", corp_val),
                ]
                existing_names = {k.lower() for k, _ in headers}
                for key, val in extra:
                    if key not in existing_names:
                        headers.append((key, val))
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_with_headers)


@dataclass
class Room:
    code: str
    host: WebSocket
    pad: Optional[WebSocket] = None
    created_at: float = field(default_factory=time.monotonic)
    last_active: float = field(default_factory=time.monotonic)

    def touch(self) -> None:
        self.last_active = time.monotonic()


class RoomManager:
    """In-memory ephemeral pairing room store (Render Free Tier safe)."""

    def __init__(self) -> None:
        self.rooms: Dict[str, Room] = {}
        self.ws_index: Dict[WebSocket, tuple[str, str]] = {}  # ws -> (code, role)

    def _prune_stale(self) -> None:
        now = time.monotonic()
        stale_codes = [
            code
            for code, room in self.rooms.items()
            if (now - room.last_active) > ROOM_TTL_SECONDS
        ]
        for code in stale_codes:
            self._remove_room_entries(code)

    def _remove_room_entries(self, code: str) -> None:
        room = self.rooms.pop(code, None)
        if not room:
            return
        self.ws_index.pop(room.host, None)
        if room.pad is not None:
            self.ws_index.pop(room.pad, None)

    def _allocate_code(self) -> Optional[str]:
        if len(self.rooms) >= MAX_ROOMS:
            self._prune_stale()
        if len(self.rooms) >= MAX_ROOMS:
            return None
        for _ in range(64):
            code = f"{secrets.randbelow(10000):04d}"
            if code not in self.rooms:
                return code
        for candidate in range(10000):
            code = f"{candidate:04d}"
            if code not in self.rooms:
                return code
        return None

    async def create_room(self, host_ws: WebSocket) -> Optional[str]:
        # Clean up any previous room owned by this socket
        await self.disconnect(host_ws)
        code = self._allocate_code()
        if code is None:
            await self._safe_send(
                host_ws,
                {"type": "error", "code": "server_full", "message": "Room capacity reached."},
            )
            return None

        self.rooms[code] = Room(code=code, host=host_ws)
        self.ws_index[host_ws] = (code, "host")
        await self._safe_send(host_ws, {"type": "room_created", "code": code})
        return code

    async def join_room(self, code: str, pad_ws: WebSocket) -> bool:
        clean_code = code.strip()
        if len(clean_code) != 4 or not clean_code.isdigit():
            await self._safe_send(
                pad_ws,
                {"type": "error", "code": "invalid_code", "message": "Room code must be 4 digits."},
            )
            return False

        room = self.rooms.get(clean_code)
        if room is None:
            await self._safe_send(
                pad_ws,
                {"type": "error", "code": "room_not_found", "message": "Room not found or expired."},
            )
            return False

        await self.disconnect(pad_ws)

        # Replace prior pad connection if one existed
        if room.pad is not None and room.pad is not pad_ws:
            old_pad = room.pad
            self.ws_index.pop(old_pad, None)
            await self._safe_send(
                old_pad,
                {"type": "error", "code": "replaced", "message": "Another controller connected."},
            )
            try:
                await old_pad.close(code=1000)
            except Exception:
                pass

        room.pad = pad_ws
        room.touch()
        self.ws_index[pad_ws] = (clean_code, "pad")

        await self._safe_send(pad_ws, {"type": "room_joined", "code": clean_code})
        await self._safe_send(room.host, {"type": "peer_joined", "code": clean_code, "role": "pad"})
        return True

    async def relay(self, sender_ws: WebSocket, payload: dict) -> None:
        entry = self.ws_index.get(sender_ws)
        if not entry:
            await self._safe_send(
                sender_ws,
                {"type": "error", "code": "not_in_room", "message": "Join or create a room first."},
            )
            return

        code, role = entry
        room = self.rooms.get(code)
        if room is None:
            self.ws_index.pop(sender_ws, None)
            return

        room.touch()
        target = room.pad if role == "host" else room.host
        if target is None:
            return

        outbound = dict(payload)
        outbound["from"] = role
        await self._safe_send(target, outbound)

    async def relay_bytes(self, sender_ws: WebSocket, raw_bytes: bytes) -> None:
        entry = self.ws_index.get(sender_ws)
        if not entry:
            return
        code, role = entry
        room = self.rooms.get(code)
        if room is None:
            self.ws_index.pop(sender_ws, None)
            return
        room.touch()
        target = room.pad if role == "host" else room.host
        if target is None:
            return
        try:
            await target.send_bytes(raw_bytes)
        except Exception:
            pass

    async def disconnect(self, ws: WebSocket) -> None:
        entry = self.ws_index.pop(ws, None)
        if not entry:
            return
        code, role = entry
        room = self.rooms.get(code)
        if room is None:
            return

        if role == "host":
            pad_ws = room.pad
            self._remove_room_entries(code)
            if pad_ws is not None:
                await self._safe_send(pad_ws, {"type": "peer_left", "role": "host"})
        elif role == "pad":
            if room.pad is ws:
                room.pad = None
                room.touch()
                await self._safe_send(room.host, {"type": "peer_left", "role": "pad"})

    @staticmethod
    async def _safe_send(ws: WebSocket, payload: dict) -> None:
        try:
            await ws.send_text(json.dumps(payload, separators=(",", ":")))
        except Exception:
            pass


manager = RoomManager()
app = FastAPI(title="GBA Web Console", docs_url=None, redoc_url=None)
app.add_middleware(SecurityHeadersMiddleware)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


class VaultRateLimiter:
    """In-memory brute-force protection for 4-digit Vault PIN checks."""

    def __init__(self, max_failures: int = 5, window_sec: float = 300.0, lockout_sec: float = 60.0) -> None:
        self.max_failures = max_failures
        self.window_sec = window_sec
        self.lockout_sec = lockout_sec
        self.failures: Dict[str, List[float]] = {}
        self.locked_until: Dict[str, float] = {}

    def check_blocked(self, client_ip: str) -> Optional[int]:
        now = time.monotonic()
        until = self.locked_until.get(client_ip, 0.0)
        if until > now:
            return int(until - now) + 1
        return None

    def record_failure(self, client_ip: str) -> Optional[int]:
        now = time.monotonic()
        recent = [ts for ts in self.failures.get(client_ip, []) if (now - ts) <= self.window_sec]
        recent.append(now)
        self.failures[client_ip] = recent
        if len(recent) >= self.max_failures:
            self.locked_until[client_ip] = now + self.lockout_sec
            self.failures[client_ip] = []
            return int(self.lockout_sec)
        return None

    def reset(self, client_ip: str) -> None:
        self.failures.pop(client_ip, None)
        self.locked_until.pop(client_ip, None)


vault_limiter = VaultRateLimiter()

RELAY_TYPES = frozenset(
    {
        "signal",
        "input",
        "control",
        "rom_meta",
        "rom_chunk",
        "rom_done",
        "rom_ack",
    }
)


def _detect_lan_ipv4() -> str:
    """Detect active outbound LAN IPv4 via UDP socket (no packets sent)."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.settimeout(0.5)
            sock.connect(("8.8.8.8", 80))
            ip = sock.getsockname()[0]
            if ip and not ip.startswith("127."):
                return ip
    except OSError:
        pass
    try:
        ip = socket.gethostbyname(socket.gethostname())
        if ip and not ip.startswith("127."):
            return ip
    except OSError:
        pass
    return "127.0.0.1"


@app.get("/health")
async def health() -> JSONResponse:
    return JSONResponse({"status": "ok", "active_rooms": len(manager.rooms)})


@app.post("/api/vault/unlock")
async def vault_unlock(request: Request) -> JSONResponse:
    forwarded_for = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    client_ip = forwarded_for or (request.client.host if request.client else "unknown")

    retry_after = vault_limiter.check_blocked(client_ip)
    if retry_after is not None:
        return JSONResponse(
            {"unlocked": False, "error": f"Too many attempts. Try again in {retry_after}s."},
            status_code=429,
        )

    expected_pin = os.environ.get("VAULT_PIN", "").strip()
    if len(expected_pin) != 4 or not expected_pin.isdigit():
        return JSONResponse(
            {"unlocked": False, "error": "Vault PIN is not configured on the server."},
            status_code=503,
        )

    try:
        body = await request.json()
    except Exception:
        return JSONResponse({"unlocked": False, "error": "Invalid JSON body."}, status_code=400)

    pin = str(body.get("pin", "")).strip() if isinstance(body, dict) else ""
    if len(pin) != 4 or not pin.isdigit():
        vault_limiter.record_failure(client_ip)
        return JSONResponse({"unlocked": False, "error": "PIN must be 4 digits."}, status_code=400)

    if not secrets.compare_digest(pin, expected_pin):
        locked_for = vault_limiter.record_failure(client_ip)
        if locked_for is not None:
            return JSONResponse(
                {"unlocked": False, "error": f"Too many failed PINs. Locked for {locked_for}s."},
                status_code=429,
            )
        return JSONResponse({"unlocked": False, "error": "Incorrect PIN."}, status_code=401)

    firebase_config = {
        "apiKey": os.environ.get("FIREBASE_API_KEY", "").strip(),
        "authDomain": os.environ.get("FIREBASE_AUTH_DOMAIN", "").strip(),
        "projectId": os.environ.get("FIREBASE_PROJECT_ID", "").strip(),
        "appId": os.environ.get("FIREBASE_APP_ID", "").strip(),
    }
    missing = [k for k, v in firebase_config.items() if not v]
    if missing:
        return JSONResponse(
            {"unlocked": False, "error": f"Missing Firebase env config: {', '.join(missing)}."},
            status_code=503,
        )

    vault_limiter.reset(client_ip)
    return JSONResponse({"unlocked": True, "firebaseConfig": firebase_config})


@app.get("/api/join-info")
async def join_info(request: Request, room: str = "") -> JSONResponse:
    clean_room = room.strip()
    host_header = request.headers.get("host") or request.url.netloc
    hostname = (request.url.hostname or "").lower()
    port = request.url.port

    if hostname in {"localhost", "127.0.0.1", "::1", ""}:
        lan_ip = _detect_lan_ipv4()
        netloc = f"{lan_ip}:{port}" if port and port != 80 else lan_ip
        base_url = f"http://{netloc}"
    else:
        forwarded_proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
        parts = hostname.split(".")
        is_private_ip = hostname.startswith(("192.168.", "10.")) or (
            len(parts) == 4 and parts[0] == "172" and parts[1].isdigit() and 16 <= int(parts[1]) <= 31
        )
        scheme = forwarded_proto or ("http" if is_private_ip else "https")
        base_url = f"{scheme}://{host_header}"

    query = f"?room={quote(clean_room)}" if clean_room else ""
    return JSONResponse({"join_url": f"{base_url}/pad{query}"})


@app.get("/api/rooms/{code}")
async def check_room(code: str) -> JSONResponse:
    clean = code.strip()
    if len(clean) != 4 or not clean.isdigit():
        return JSONResponse({"exists": False, "has_pad": False})
    room = manager.rooms.get(clean)
    if room is None:
        return JSONResponse({"exists": False, "has_pad": False})
    return JSONResponse({"exists": True, "has_pad": room.pad is not None})


@app.get("/")
async def serve_console():
    index_file = STATIC_DIR / "index.html"
    if index_file.is_file():
        return FileResponse(index_file)
    return HTMLResponse(
        "<!doctype html><html><body style='background:#0b0f19;color:#e2e8f0;font-family:system-ui;padding:2rem'>"
        "<h1>GBA Web Console — Phase 1 Server Active</h1>"
        "<p>COOP/COEP headers and WebRTC/WS signaling are running. Console UI arrives in Phase 2.</p>"
        "</body></html>"
    )


@app.get("/pad")
async def serve_pad():
    pad_file = STATIC_DIR / "pad.html"
    if pad_file.is_file():
        return FileResponse(pad_file)
    return HTMLResponse(
        "<!doctype html><html><body style='background:#0b0f19;color:#e2e8f0;font-family:system-ui;padding:2rem'>"
        "<h1>GBA Phone Controller — Phase 1 Server Active</h1>"
        "<p>Controller PWA arrives in Phase 2.</p>"
        "</body></html>"
    )


@app.get("/manifest.json")
async def serve_manifest():
    manifest_file = STATIC_DIR / "manifest.json"
    if manifest_file.is_file():
        return FileResponse(manifest_file, media_type="application/manifest+json")
    return JSONResponse({"error": "manifest_not_ready"}, status_code=404)


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    try:
        while True:
            event = await ws.receive()
            if event.get("type") == "websocket.disconnect":
                break

            raw_bytes = event.get("bytes")
            if raw_bytes is not None:
                if len(raw_bytes) <= 64:
                    await manager.relay_bytes(ws, raw_bytes)
                continue

            raw = event.get("text")
            if raw is None:
                continue
            if len(raw.encode("utf-8")) > MAX_WS_TEXT_BYTES:
                await manager._safe_send(
                    ws,
                    {"type": "error", "code": "payload_too_large", "message": "Message exceeds 256 KB."},
                )
                continue

            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                await manager._safe_send(
                    ws,
                    {"type": "error", "code": "invalid_json", "message": "Malformed JSON payload."},
                )
                continue

            if not isinstance(msg, dict):
                continue

            msg_type = msg.get("type")
            if msg_type == "ping":
                await manager._safe_send(ws, {"type": "pong", "ts": msg.get("ts")})
            elif msg_type == "create":
                await manager.create_room(ws)
            elif msg_type == "join":
                await manager.join_room(str(msg.get("code", "")), ws)
            elif msg_type in RELAY_TYPES:
                await manager.relay(ws, msg)
            else:
                await manager._safe_send(
                    ws,
                    {"type": "error", "code": "unknown_type", "message": f"Unsupported type: {msg_type}"},
                )
    except WebSocketDisconnect:
        pass
    finally:
        await manager.disconnect(ws)
