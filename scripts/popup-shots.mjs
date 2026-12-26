// Screenshots of the extension popup in every state, light and dark, plus keyboard focus,
// hover/press frames and an axe accessibility run. Output: .shots/popup/
// Run: node scripts/popup-shots.mjs
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ext = join(root, "extension");
const out = join(root, ".shots", "popup");
mkdirSync(out, { recursive: true });
const axeSource = readFileSync(join(root, "node_modules", "axe-core", "axe.min.js"), "utf8");

const now = Date.now();
const ACTIVITY = [
  { t: now - 20e3, method: "click", client: "claude-code", detail: "e16", ok: true },
  { t: now - 50e3, method: "snapshot", client: "claude-code", detail: "", ok: true },
  { t: now - 80e3, method: "type", client: "codex", detail: 'e4 ← "hunter2"', ok: false, error: "That is a password field." },
  { t: now - 120e3, method: "tabs.open", client: "codex", detail: "https://github.com/", ok: true },
];
const FAKE_TAB_ID = 4242;
const STATES = {
  connected: {
    local: { token: "x".repeat(32), paused: false, allowEvaluate: false, blockedSites: ["mail.google.com", "mybank.com"], allowedSites: ["github.com", "news.ycombinator.com"] },
    session: { status: "connected", statusDetail: "", agentTabs: [FAKE_TAB_ID], activity: ACTIVITY,
      sessions: [{ id: "a", client: "codex" }, { id: "b", client: "claude-code" }] },
    tab: { id: FAKE_TAB_ID, url: "https://news.ycombinator.com/item?id=1" },
  },
  unshared: {
    local: { token: "x".repeat(32), blockedSites: [] },
    session: { status: "connected", statusDetail: "", agentTabs: [], activity: ACTIVITY.slice(0, 2), sessions: [{ id: "b", client: "claude-code" }] },
    tab: { id: 7, url: "https://github.com/DushyantRajpurohit/tabtether" },
  },
  paused: {
    local: { token: "x".repeat(32), paused: true, blockedSites: ["mail.google.com"] },
    session: { status: "connected", statusDetail: "", agentTabs: [FAKE_TAB_ID], activity: ACTIVITY, sessions: [{ id: "b", client: "claude-code" }] },
    tab: { id: FAKE_TAB_ID, url: "https://news.ycombinator.com/" },
  },
  waiting: {
    local: { token: "x".repeat(32), blockedSites: [] },
    session: { status: "disconnected", statusDetail: "", agentTabs: [], activity: [], sessions: [] },
    tab: { id: 9, url: "chrome://newtab/" },
  },
  replaced: {
    local: { token: "x".repeat(32), blockedSites: [] },
    session: { status: "replaced", statusDetail: "Your agent is connected to another browser.", agentTabs: [], activity: [], sessions: [] },
    tab: { id: 9, url: "https://example.com/" },
  },
  "needs-token": {
    local: { token: "", blockedSites: [] },
    session: { status: "needs-token", statusDetail: "", agentTabs: [], activity: [], sessions: [] },
    tab: { id: 9, url: "https://example.com/" },
  },
};

const profile = mkdtempSync(join(tmpdir(), "tt-shots-"));
const report = { axe: {}, keyboard: [], hover: [] };
for (const scheme of ["light", "dark"]) {
  const ctx = await chromium.launchPersistentContext(profile + scheme, {
    headless: true,
    channel: "chromium",
    colorScheme: scheme,
    deviceScaleFactor: 2,
    viewport: { width: 360, height: 600 },
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
  // Keep the service worker from rewriting status while we stage states.
  await sw.evaluate(() => { globalThis.connect = async () => {}; });
  const id = new URL(sw.url()).host;

  for (const [name, st] of Object.entries(STATES)) {
    await sw.evaluate(async ({ local, session }) => {
      await chrome.storage.local.clear();
      await chrome.storage.local.set(local);
      await chrome.storage.session.set(session);
    }, st);
    const page = await ctx.newPage();
    await page.addInitScript((tab) => {
      const real = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = async (q) => (q && q.active ? [tab] : real(q));
    }, st.tab);
    await page.goto(`chrome-extension://${id}/popup.html`);
    await page.waitForTimeout(300);
    const h = await page.evaluate(() => Math.min(600, document.documentElement.scrollHeight));
    await page.setViewportSize({ width: 360, height: h });
    await page.screenshot({ path: join(out, `${scheme}-${name}.png`) });
    await page.evaluate(axeSource); // via CDP: the extension CSP (rightly) blocks inline script tags
    report.axe[`${scheme}-${name}`] = await page.evaluate(async () => {
      const r = await axe.run(document, { resultTypes: ["violations"] });
      return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, sample: v.nodes[0]?.failureSummary }));
    });

    if (name === "connected") {
      // scrolled: the material header over content
      await page.setViewportSize({ width: 360, height: 420 });
      await page.mouse.wheel(0, 260);
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(out, `${scheme}-scrolled.png`) });
      await page.mouse.wheel(0, -2000);
      await page.setViewportSize({ width: 360, height: h });
      // keyboard: tab through, recording what has focus and whether it shows a ring
      if (scheme === "light") {
        await page.mouse.click(5, h - 5);
        for (let i = 0; i < 9; i++) {
          await page.keyboard.press("Tab");
          const f = await page.evaluate(() => {
            const el = document.activeElement;
            const cs = getComputedStyle(el);
            return { tag: el.tagName.toLowerCase(), id: el.id, text: (el.textContent || el.placeholder || "").trim().slice(0, 30),
              ring: cs.outlineStyle !== "none" && cs.outlineWidth !== "0px" };
          });
          report.keyboard.push(f);
          if (i < 4) await page.screenshot({ path: join(out, `k-${i}.png`) });
        }
        // hover and press frames (open Connection so its controls are reachable)
        await page.evaluate(() => { document.querySelector("details").open = true; });
        await page.setViewportSize({ width: 360, height: 600 });
        for (const [label, sel] of [["share", "#shareTab"], ["pause-row", "label:has(#paused)"], ["save", "#savePort"]]) {
          const loc = page.locator(sel);
          if (!(await loc.isVisible())) continue;
          await loc.scrollIntoViewIfNeeded();
          const box = await loc.boundingBox();
          const clip = { x: 0, y: Math.max(0, box.y - 8), width: 360, height: box.height + 16 };
          await page.mouse.move(0, 0);
          await page.screenshot({ path: join(out, `h-${label}-rest.png`), clip });
          await loc.hover();
          await page.waitForTimeout(250);
          await page.screenshot({ path: join(out, `h-${label}-hover.png`), clip });
          await page.mouse.down();
          await page.waitForTimeout(120);
          await page.screenshot({ path: join(out, `h-${label}-press.png`), clip });
          await page.mouse.up();
          report.hover.push(label);
        }
      }
    }
    await page.close();
  }
  // The site question, at the size of its window's content area.
  {
    const page = await ctx.newPage();
    await page.setViewportSize({ width: 364, height: 380 });
    await page.goto(`chrome-extension://${id}/prompt.html?` + new URLSearchParams({ id: "shot", site: "mybank.com", client: "claude-code", seconds: "60" }));
    await page.waitForTimeout(200);
    const fits = await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight);
    report.promptFits = report.promptFits === false ? false : fits;
    await page.screenshot({ path: join(out, `${scheme}-prompt.png`) });
    await page.evaluate(axeSource);
    report.axe[`${scheme}-prompt`] = await page.evaluate(async () => {
      const r = await axe.run(document, { resultTypes: ["violations"] });
      return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, sample: v.nodes[0]?.failureSummary }));
    });
    if (scheme === "light") {
      await page.keyboard.press("Tab");
      await page.screenshot({ path: join(out, "k-prompt.png") });
    }
    await page.close();
  }
  await ctx.close();
  rmSync(profile + scheme, { recursive: true, force: true });
}
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
