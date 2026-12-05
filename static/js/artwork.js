/**
 * artwork.js — Custom PS5-Style Inline SVG Game Icons.
 * Zero external image files; renders crisp vector icons for built-in
 * Free Arcade games, Add ROM, and user-loaded .gba cartridges.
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

function iconNeonBreaker() {
  return `
    <svg viewBox="0 0 64 64" width="60" height="60" fill="none" aria-hidden="true">
      <rect x="8" y="10" width="14" height="6" rx="2" fill="#f43f5e"/>
      <rect x="25" y="10" width="14" height="6" rx="2" fill="#fb7185"/>
      <rect x="42" y="10" width="14" height="6" rx="2" fill="#f43f5e"/>
      <rect x="8" y="19" width="14" height="6" rx="2" fill="#38bdf8"/>
      <rect x="42" y="19" width="14" height="6" rx="2" fill="#34d399"/>
      <path d="M24 46 L35 30 L27 21" stroke="#fde047" stroke-width="2" stroke-dasharray="3 3" stroke-linecap="round" opacity="0.75"/>
      <circle cx="35" cy="30" r="4.5" fill="#fde047"/>
      <rect x="16" y="48" width="32" height="6" rx="3" fill="#e0f2fe"/>
    </svg>
  `;
}

function iconStarRunner() {
  return `
    <svg viewBox="0 0 64 64" width="60" height="60" fill="none" aria-hidden="true">
      <circle cx="32" cy="30" r="19" fill="#ec4899" opacity="0.2" stroke="#f472b6" stroke-width="1.5"/>
      <path d="M12 34 H22" stroke="#fbbf24" stroke-width="3.5" stroke-linecap="round"/>
      <path d="M22 22 L48 32 L22 42 L27 32 Z" fill="#e0f2fe" stroke="#38bdf8" stroke-width="1.8" stroke-linejoin="round"/>
      <circle cx="48" cy="16" r="3.5" fill="#fb7185"/>
      <circle cx="43" cy="48" r="2.5" fill="#a78bfa"/>
    </svg>
  `;
}

function iconPadTester() {
  return `
    <svg viewBox="0 0 64 64" width="60" height="60" fill="none" aria-hidden="true">
      <rect x="8" y="18" width="48" height="28" rx="12" fill="rgba(15,23,42,0.85)" stroke="#f472b6" stroke-width="2.2"/>
      <path d="M21 27v10M16 32h10" stroke="#38bdf8" stroke-width="3" stroke-linecap="round"/>
      <circle cx="42" cy="35" r="3.2" fill="#f472b6"/>
      <circle cx="48" cy="29" r="3.2" fill="#38bdf8"/>
      <rect x="27" y="21" width="10" height="2.5" rx="1.2" fill="#38bdf8"/>
    </svg>
  `;
}

function iconAddRom() {
  return `
    <svg viewBox="0 0 64 64" width="56" height="56" fill="none" aria-hidden="true">
      <rect x="12" y="10" width="40" height="44" rx="8" stroke="#38bdf8" stroke-width="2.2" stroke-dasharray="5 4" opacity="0.8"/>
      <path d="M32 22V42M22 32H42" stroke="#e0f2fe" stroke-width="3.6" stroke-linecap="round"/>
    </svg>
  `;
}

function iconUserCartridge(item) {
  const seed = hash32(`${item.name}|${item.headerTitle || ""}`);
  const hue = item.hue ?? (seed % 360);
  const mono = escapeXml((item.name || "GB").slice(0, 2).toUpperCase());
  return `
    <svg viewBox="0 0 64 64" width="58" height="58" fill="none" aria-hidden="true">
      <rect x="12" y="11" width="40" height="42" rx="7" fill="hsla(${hue}, 65%, 24%, 0.85)" stroke="hsl(${hue}, 88%, 68%)" stroke-width="2"/>
      <rect x="18" y="16" width="28" height="22" rx="4" fill="rgba(6,10,20,0.68)"/>
      <text x="32" y="31" text-anchor="middle" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="13" font-weight="900">${mono}</text>
      <path d="M22 45H42" stroke="hsl(${hue}, 88%, 74%)" stroke-width="2.5" stroke-linecap="round" opacity="0.75"/>
    </svg>
  `;
}

export function getGameIconSvg(item) {
  if (!item) return "";
  if (item.kind === "add") return iconAddRom();
  if (item.id === "__hb_neon_breaker__") return iconNeonBreaker();
  if (item.id === "__hb_star_runner__") return iconStarRunner();
  if (item.id === "__hb_pad_tester__") return iconPadTester();
  return iconUserCartridge(item);
}
