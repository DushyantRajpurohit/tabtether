// The site question (extension/prompt.html) in light and dark, side by side: docs/site-question.png
// Run: node scripts/site-question-shot.mjs
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ext = join(root, "extension");
const WIDTH = 374;
const query = new URLSearchParams({ id: "shot", kind: "site", site: "mybank.com", client: "claude-code", seconds: "60" });

const shots = [];
for (const scheme of ["light", "dark"]) {
  const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "tt-q-")), {
    headless: true,
    channel: "chromium",
    colorScheme: scheme,
    deviceScaleFactor: 2,
    viewport: { width: WIDTH, height: 400 },
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.setInterval = () => 0; }); // show the question as it first appears: "60 s"
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/prompt.html?${query}`);
  await page.waitForLoadState("load");
  const height = await page.evaluate(() => Math.ceil(document.documentElement.scrollHeight));
  await page.setViewportSize({ width: WIDTH, height });
  shots.push({ png: (await page.screenshot()).toString("base64"), height });
  await ctx.close();
}

// Join the two at their natural size.
const browser = await chromium.launch({ channel: "chromium" });
const height = Math.max(...shots.map((s) => s.height));
const page = await browser.newPage({ viewport: { width: WIDTH * 2, height }, deviceScaleFactor: 2 });
await page.setContent(
  `<body style="margin:0;display:flex">${shots
    .map((s) => `<img src="data:image/png;base64,${s.png}" style="width:${WIDTH}px;height:${s.height}px;display:block">`)
    .join("")}</body>`,
);
writeFileSync(join(root, "docs", "site-question.png"), await page.screenshot());
await browser.close();
console.log(`docs/site-question.png: ${WIDTH * 2}x${height} css px`);
