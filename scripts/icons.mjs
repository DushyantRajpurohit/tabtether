// Builds the tabtether icon set: docs/logo.svg plus extension/icons/icon-{16,32,48,128}.png.
// Run: node scripts/icons.mjs   (needs a Playwright Chromium: npx playwright-core install chromium)
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Apple-style continuous-corner tile: a superellipse |x|^n + |y|^n = 1.
function squircle(cx, cy, r, n = 5, steps = 160) {
  const pts = [];
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * 2 * Math.PI;
    const c = Math.cos(t), s = Math.sin(t);
    const x = cx + r * Math.sign(c) * Math.abs(c) ** (2 / n);
    const y = cy + r * Math.sign(s) * Math.abs(s) ** (2 / n);
    pts.push(`${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  return `M${pts.join("L")}Z`;
}

// Glyph on a 100-unit tile: a Chrome-style tab (rounded top, flared feet) and a cord
// that curls from its base to a node: the agent, attached but on a tether.
const GLYPH = {
  full: {
    tab: "M12 58 C19 58 21 55.5 21 51 L21 33 Q21 24 30 24 L62 24 Q71 24 71 33 L71 51 C71 55.5 73 58 80 58 Z",
    // favicon and title, knocked out of the tab in the tile colour so it reads as a browser tab
    detail: '<circle cx="33" cy="41" r="4.6" fill="#1fb3c9"/><rect x="42" y="38.6" width="19" height="4.8" rx="2.4" fill="#1fb3c9"/>',
    cord: "M80 58 C90 58 90 70 80 73 C70 76 66 78 66 84",
    node: { cx: 66, cy: 85, r: 6.4 },
    cordWidth: 5.2,
  },
  small: {
    tab: "M6 56 C13 56 15 53 15 48 L15 28 Q15 18 25 18 L59 18 Q69 18 69 28 L69 48 C69 53 71 56 78 56 Z",
    detail: "",
    cord: "M78 56 C92 56 88 70 76 74",
    node: { cx: 70, cy: 78, r: 9.5 },
    cordWidth: 8,
  },
};

function iconSvg({ size, variant, pad = 0 }) {
  const g = GLYPH[variant];
  const scale = (100 - 2 * pad) / 100;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#3fd4e6"/>
      <stop offset="1" stop-color="#0b8ea4"/>
    </linearGradient>
    <linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity=".28"/>
      <stop offset=".5" stop-color="#fff" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <g transform="translate(${pad} ${pad}) scale(${scale})">
    <path d="${squircle(50, 50, 50)}" fill="url(#tile)"/>
    <path d="${squircle(50, 50, 50)}" fill="url(#sheen)"/>
    <path d="${squircle(50, 50, 49.4)}" fill="none" stroke="#000" stroke-opacity=".12" stroke-width="1.2"/>
    <path d="${g.tab}" fill="#fff"/>${g.detail}
    <path d="${g.cord}" fill="none" stroke="#fff" stroke-width="${g.cordWidth}" stroke-linecap="round"/>
    <circle cx="${g.node.cx}" cy="${g.node.cy}" r="${g.node.r}" fill="#fff"/>
  </g>
</svg>`;
}

const outputs = [
  // Chrome Web Store: 128 px with 96 px of art and 16 px transparent padding on each side.
  { file: "extension/icons/icon-128.png", size: 128, variant: "full", pad: 12.5 },
  { file: "extension/icons/icon-48.png", size: 48, variant: "full", pad: 2 },
  { file: "extension/icons/icon-32.png", size: 32, variant: "small", pad: 1 },
  { file: "extension/icons/icon-16.png", size: 16, variant: "small", pad: 0 },
];

mkdirSync(join(root, "extension/icons"), { recursive: true });
mkdirSync(join(root, "docs"), { recursive: true });
mkdirSync(join(root, ".shots"), { recursive: true });
writeFileSync(join(root, "docs/logo.svg"), iconSvg({ size: 128, variant: "full" }) + "\n");
writeFileSync(join(root, "extension/icons/icon.svg"), iconSvg({ size: 128, variant: "full" }) + "\n");

const browser = await chromium.launch({ channel: "chromium" });
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const o of outputs) {
  await page.setViewportSize({ width: o.size, height: o.size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${iconSvg(o)}</body></html>`);
  await page.locator("svg").screenshot({ path: join(root, o.file), omitBackground: true });
  console.log("wrote", o.file);
}
// A preview sheet on light and dark toolbars, for checking legibility by eye.
await page.setViewportSize({ width: 520, height: 330 });
const row = (bg) =>
  `<div style="display:flex;gap:18px;align-items:center;padding:16px;background:${bg}">` +
  [16, 32, 48, 128].map((s) => `<img src="data:image/svg+xml;utf8,${encodeURIComponent(iconSvg(outputs.find((o) => o.size === s)))}" width="${s}" height="${s}">`).join("") +
  `</div>`;
await page.setContent(`<html><body style="margin:0">${row("#f1f3f4")}${row("#202124")}</body></html>`);
await page.screenshot({ path: join(root, ".shots", "icon-preview.png") });
await browser.close();
