// Manual check: snapshot size and shape on real sites. Not part of `npm test` (needs network).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ext = join(root, "extension");
const token = "real-sites-token-0123456789";
const port = 47990;
const urls = process.argv.slice(2);
const profile = mkdtempSync(join(tmpdir(), "tt-"));
const ctx = await chromium.launchPersistentContext(profile, {
  headless: true, channel: "chromium",
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
// This script checks page reading on real sites, not consent, so it turns the site question off.
await sw.evaluate((v) => chrome.storage.local.set(v), { token, port, askNewSites: false });
const client = new Client({ name: "real", version: "0" });
await client.connect(new StdioClientTransport({
  command: process.execPath, args: [join(root, "dist", "index.js")],
  env: { ...process.env, TABTETHER_TOKEN: token, TABTETHER_PORT: String(port), TABTETHER_HOME: profile }, stderr: "ignore",
}));
const text = (r) => r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
for (const url of urls) {
  console.log(`\n===== ${url}`);
  console.log(text(await client.callTool({ name: "browser_open", arguments: { url } })));
  for (const mode of ["interactive", "full"]) {
    const s = text(await client.callTool({ name: "browser_snapshot", arguments: { mode, maxChars: 200000 } }));
    const lines = s.split("\n");
    console.log(`-- ${mode}: ${s.length} chars, ${lines.length} lines, ~${Math.round(s.length / 4)} tokens`);
    if (mode === "interactive") console.log(lines.slice(4, 30).join("\n"));
  }
}
await client.close(); await ctx.close(); rmSync(profile, { recursive: true, force: true });
