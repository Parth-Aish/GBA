/**
 * artwork.js — Custom PS5-Style Vector Cover Art & Hero Backdrop Generator.
 * Produces crisp, zero-copyright SVG artwork for built-in Free Arcade games
 * and deterministic procedural cartridge art for any user-loaded .gba ROM.
 */

function hash32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function svgToDataUrl(svg) {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function buildNeonBreakerArt() {
  return svgToDataUrl(`
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#071326"/>
          <stop offset="55%" stop-color="#0d2547"/>
          <stop offset="100%" stop-color="#060c1a"/>
        </linearGradient>
        <linearGradient id="pad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#38bdf8"/>
          <stop offset="100%" stop-color="#e0f2fe"/>
        </linearGradient>
      </defs>
      <rect width="400" height="400" fill="url(#bg)"/>
      <circle cx="300" cy="110" r="140" fill="#38bdf8" opacity="0.14"/>
      <g opacity="0.92">
        <rect x="44" y="64" width="68" height="22" rx="6" fill="#f43f5e"/>
        <rect x="124" y="64" width="68" height="22" rx="6" fill="#fb7185"/>
        <rect x="204" y="64" width="68" height="22" rx="6" fill="#f43f5e"/>
        <rect x="284" y="64" width="68" height="22" rx="6" fill="#fb7185"/>
        <rect x="44" y="98" width="68" height="22" rx="6" fill="#38bdf8"/>
        <rect x="124" y="98" width="68" height="22" rx="6" fill="#0ea5e9"/>
        <rect x="284" y="98" width="68" height="22" rx="6" fill="#38bdf8"/>
        <rect x="44" y="132" width="68" height="22" rx="6" fill="#34d399"/>
        <rect x="204" y="132" width="68" height="22" rx="6" fill="#10b981"/>
        <rect x="284" y="132" width="68" height="22" rx="6" fill="#34d399"/>
      </g>
      <path d="M180 284 L238 175 L170 112" fill="none" stroke="#fde047" stroke-width="5" stroke-dasharray="8 8" opacity="0.55"/>
      <circle cx="170" cy="112" r="13" fill="#fde047"/>
      <circle cx="170" cy="112" r="24" fill="#fde047" opacity="0.22"/>
      <rect x="126" y="302" width="148" height="18" rx="9" fill="url(#pad)"/>
      <text x="44" y="366" fill="#e2e8f0" font-family="system-ui,sans-serif" font-size="28" font-weight="900" letter-spacing="2">NEON BREAKER</text>
    </svg>
  `);
}

function buildStarRunnerArt() {
  return svgToDataUrl(`
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#130826"/>
          <stop offset="55%" stop-color="#221047"/>
          <stop offset="100%" stop-color="#070512"/>
        </linearGradient>
        <linearGradient id="ship" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#38bdf8"/>
          <stop offset="100%" stop-color="#a5f3fc"/>
        </linearGradient>
      </defs>
      <rect width="400" height="400" fill="url(#bg)"/>
      <circle cx="310" cy="90" r="150" fill="#a855f7" opacity="0.18"/>
      <g fill="#e0f2fe" opacity="0.65">
        <circle cx="62" cy="70" r="2.5"/><circle cx="145" cy="48" r="2"/>
        <circle cx="230" cy="86" r="3"/><circle cx="348" cy="64" r="2.5"/>
        <circle cx="88" cy="180" r="2"/><circle cx="290" cy="240" r="3"/>
        <circle cx="52" cy="290" r="2.5"/><circle cx="362" cy="310" r="2"/>
      </g>
      <g transform="translate(260,120)">
        <polygon points="0,-24 22,-8 26,18 -4,26 -24,6" fill="#f43f5e" stroke="#fda4af" stroke-width="3"/>
      </g>
      <g transform="translate(310,220)">
        <polygon points="0,-18 18,-4 14,18 -12,16 -20,-4" fill="#fb7185" stroke="#fecdd3" stroke-width="2.5"/>
      </g>
      <path d="M50 220 L118 220" stroke="#fbbf24" stroke-width="10" stroke-linecap="round" opacity="0.85"/>
      <path d="M72 220 L118 220" stroke="#fef08a" stroke-width="5" stroke-linecap="round"/>
      <polygon points="110,196 195,220 110,244 126,220" fill="url(#ship)"/>
      <text x="44" y="366" fill="#f3e8ff" font-family="system-ui,sans-serif" font-size="28" font-weight="900" letter-spacing="2">STAR RUNNER</text>
    </svg>
  `);
}

function buildPadTesterArt() {
  return svgToDataUrl(`
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#19091f"/>
          <stop offset="60%" stop-color="#2b1238"/>
          <stop offset="100%" stop-color="#090712"/>
        </linearGradient>
      </defs>
      <rect width="400" height="400" fill="url(#bg)"/>
      <circle cx="200" cy="185" r="145" fill="#ec4899" opacity="0.16"/>
      <rect x="64" y="118" width="272" height="144" rx="44" fill="rgba(15,23,42,0.88)" stroke="#f472b6" stroke-width="4"/>
      <rect x="108" y="164" width="20" height="54" rx="5" fill="#38bdf8"/>
      <rect x="91" y="181" width="54" height="20" rx="5" fill="#38bdf8"/>
      <circle cx="266" cy="204" r="16" fill="#f472b6"/>
      <circle cx="300" cy="174" r="16" fill="#38bdf8"/>
      <rect x="164" y="140" width="72" height="6" rx="3" fill="#38bdf8"/>
      <text x="44" y="366" fill="#fce7f3" font-family="system-ui,sans-serif" font-size="26" font-weight="900" letter-spacing="2">PAD TESTER</text>
    </svg>
  `);
}

function buildAddRomArt() {
  return svgToDataUrl(`
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#0a1628"/>
          <stop offset="100%" stop-color="#0f2342"/>
        </linearGradient>
      </defs>
      <rect width="400" height="400" fill="url(#bg)"/>
      <rect x="52" y="52" width="296" height="296" rx="36" fill="none" stroke="#38bdf8" stroke-width="4" stroke-dasharray="14 12" opacity="0.55"/>
      <path d="M200 132 V248 M142 190 H258" stroke="#e0f2fe" stroke-width="16" stroke-linecap="round"/>
      <text x="200" y="316" text-anchor="middle" fill="#93c5fd" font-family="system-ui,sans-serif" font-size="22" font-weight="800" letter-spacing="2">IMPORT .GBA</text>
    </svg>
  `);
}

function buildProceduralRomArt(item) {
  const seed = hash32(`${item.name}|${item.headerTitle || ""}`);
  const hue = item.hue ?? (seed % 360);
  const hue2 = (hue + 54) % 360;
  const shapes = [];
  for (let i = 0; i < 6; i++) {
    const h = (seed >> (i * 4)) & 0xFF;
    const cx = 60 + ((h * 17) % 280);
    const cy = 50 + ((h * 29) % 210);
    const r = 28 + (h % 55);
    const op = (0.12 + (h % 20) / 100).toFixed(2);
    shapes.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="hsl(${i % 2 ? hue2 : hue}, 88%, 62%)" opacity="${op}"/>`);
  }
  const titleLine = escapeXml((item.name || "GBA GAME").slice(0, 16).toUpperCase());
  const codeLine = escapeXml((item.headerTitle || "GBA").slice(0, 12));
  const monogram = escapeXml((item.name || "GB").slice(0, 2).toUpperCase());

  return svgToDataUrl(`
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="hsl(${hue}, 62%, 18%)"/>
          <stop offset="60%" stop-color="hsl(${hue2}, 58%, 14%)"/>
          <stop offset="100%" stop-color="#060a14"/>
        </linearGradient>
      </defs>
      <rect width="400" height="400" fill="url(#bg)"/>
      ${shapes.join("")}
      <rect x="28" y="28" width="96" height="30" rx="15" fill="rgba(255,255,255,0.14)"/>
      <text x="76" y="48" text-anchor="middle" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="14" font-weight="800" letter-spacing="1.5">GBA</text>
      <text x="200" y="218" text-anchor="middle" fill="rgba(255,255,255,0.9)" font-family="system-ui,sans-serif" font-size="112" font-weight="900" letter-spacing="-4">${monogram}</text>
      <text x="32" y="330" fill="hsl(${hue}, 90%, 78%)" font-family="ui-monospace,monospace" font-size="16" font-weight="700" letter-spacing="2">${codeLine}</text>
      <text x="32" y="366" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="26" font-weight="900">${titleLine}</text>
    </svg>
  `);
}

const ART_CACHE = new Map();

export function getGameCoverUrl(item) {
  if (!item) return "";
  const key = item.id || item.name || "unknown";
  if (ART_CACHE.has(key)) return ART_CACHE.get(key);

  let url;
  if (item.kind === "add") url = buildAddRomArt();
  else if (key === "__hb_neon_breaker__") url = "/static/homebrew/covers/neon_breaker.jpg";
  else if (key === "__hb_star_runner__") url = "/static/homebrew/covers/star_runner.jpg";
  else if (key === "__hb_pad_tester__") url = buildPadTesterArt();
  else url = buildProceduralRomArt(item);

  ART_CACHE.set(key, url);
  return url;
}
