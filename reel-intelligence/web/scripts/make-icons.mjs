// Renders the app icon SVG to PNGs with the preinstalled Playwright Chromium.
// Usage: node scripts/make-icons.mjs
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "icons");
mkdirSync(out, { recursive: true });

// Glyph: a rounded "reel" frame with a play triangle and three insight lines.
const glyph = (scale) => `
  <g transform="translate(256 256) scale(${scale}) translate(-256 -256)">
    <rect x="150" y="112" width="212" height="288" rx="34" fill="none" stroke="#fff" stroke-width="26"/>
    <path d="M226 196 L306 244 L226 292 Z" fill="#fff"/>
    <rect x="198" y="330" width="116" height="18" rx="9" fill="#fff" opacity="0.55"/>
  </g>`;
const svg = (bgRadius, scale) => `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="${bgRadius}" fill="#5e6ad2"/>${glyph(scale)}</svg>`;

const targets = [
  { file: "icon-512.png", size: 512, svg: svg(112, 1) },
  { file: "icon-192.png", size: 192, svg: svg(112, 1) },
  { file: "maskable-512.png", size: 512, svg: svg(0, 0.78) },
  { file: "apple-touch-icon.png", size: 180, svg: svg(0, 0.9) },
  { file: "favicon-32.png", size: 32, svg: svg(112, 1.1) },
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const t of targets) {
  await page.setViewportSize({ width: t.size, height: t.size });
  const html = `<html><body style="margin:0;background:transparent">${t.svg.replace('width="512" height="512"', `width="${t.size}" height="${t.size}"`)}</body></html>`;
  await page.setContent(html);
  await page.screenshot({ path: join(out, t.file), omitBackground: true, clip: { x: 0, y: 0, width: t.size, height: t.size } });
  console.log("wrote", t.file);
}
await browser.close();
