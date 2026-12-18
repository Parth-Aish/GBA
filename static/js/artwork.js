/**
 * artwork.js — Minimal Aerospace Inline SVG Game Icons (Zero External Assets).
 */

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function iconNeonBreaker() {
  return `
    <svg viewBox="0 0 64 64" width="56" height="56" fill="none" aria-hidden="true">
      <rect x="8" y="12" width="14" height="5" fill="#FFFFFF"/>
      <rect x="25" y="12" width="14" height="5" fill="rgba(255,255,255,0.65)"/>
      <rect x="42" y="12" width="14" height="5" fill="#FFFFFF"/>
      <rect x="8" y="20" width="14" height="5" fill="rgba(255,255,255,0.4)"/>
      <rect x="42" y="20" width="14" height="5" fill="rgba(255,255,255,0.4)"/>
      <rect x="33" y="29" width="5" height="5" fill="#22C55E"/>
      <rect x="16" y="48" width="32" height="5" fill="#FFFFFF"/>
    </svg>
  `;
}

function iconStarRunner() {
  return `
    <svg viewBox="0 0 64 64" width="56" height="56" fill="none" aria-hidden="true">
      <rect x="10" y="10" width="44" height="44" stroke="rgba(255,255,255,0.22)" stroke-width="1"/>
      <polygon points="18,22 48,32 18,42 24,32" fill="#FFFFFF"/>
      <rect x="46" y="16" width="4" height="4" fill="#22C55E"/>
      <rect x="38" y="44" width="4" height="4" fill="rgba(255,255,255,0.6)"/>
    </svg>
  `;
}

function iconPadTester() {
  return `
    <svg viewBox="0 0 64 64" width="56" height="56" fill="none" aria-hidden="true">
      <rect x="8" y="18" width="48" height="28" stroke="#FFFFFF" stroke-width="1.8"/>
      <path d="M21 26v12M15 32h12" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="square"/>
      <rect x="38" y="34" width="5" height="5" fill="#FFFFFF"/>
      <rect x="45" y="26" width="5" height="5" fill="#22C55E"/>
    </svg>
  `;
}

function iconAddRom() {
  return `
    <svg viewBox="0 0 64 64" width="52" height="52" fill="none" aria-hidden="true">
      <rect x="12" y="10" width="40" height="44" stroke="rgba(255,255,255,0.45)" stroke-width="1.6" stroke-dasharray="4 4"/>
      <path d="M32 22V42M22 32H42" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="square"/>
    </svg>
  `;
}

function iconUserCartridge(item) {
  const mono = escapeXml((item.name || "GB").slice(0, 2).toUpperCase());
  return `
    <svg viewBox="0 0 64 64" width="54" height="54" fill="none" aria-hidden="true">
      <rect x="12" y="10" width="40" height="44" fill="#050505" stroke="#FFFFFF" stroke-width="1.6"/>
      <rect x="18" y="16" width="28" height="22" stroke="rgba(255,255,255,0.28)" stroke-width="1"/>
      <text x="32" y="32" text-anchor="middle" fill="#FFFFFF" font-family="ui-monospace, monospace" font-size="13" font-weight="700">${mono}</text>
      <line x1="20" y1="46" x2="44" y2="46" stroke="#22C55E" stroke-width="2"/>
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
