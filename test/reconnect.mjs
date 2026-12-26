// Connection tests that need more than one browser, or a browser with no debugger attached.
// Runs next to e2e.mjs (see all.mjs). TABTETHER_TEST_EXTENSION tests another extension folder.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { WebSocketServer } from "ws";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const extensionPath = process.env.TABTETHER_TEST_EXTENSION ?? join(root, "extension");
const token = "test-token-0123456789abcdef";
const args = [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tempDir = (name) => mkdtempSync(join(tmpdir(), `tabtether-${name}-`));
const remove = (dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

async function freePort() {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

async function launch(profile, port) {
  const context = await chromium.launchPersistentContext(profile, { headless: true, channel: "chromium", args });
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  await sw.evaluate((v) => chrome.storage.local.set(v), { token, port });
  const state = () => sw.evaluate(() => chrome.storage.session.get(["status", "replaced"]));
  const until = async (status) => {
    let s;
    for (let i = 0; i < 100; i++) {
      s = await state();
      if (s.status === status) return;
      await sleep(100);
    }
    assert.fail(`Expected status "${status}", still ${JSON.stringify(s)}`);
  };
  return { context, sw, state, until };
}

async function twoBrowsers() {
  const port = await freePort();
  const dirs = [tempDir("one"), tempDir("two"), tempDir("home")];
  const open = [];
  const client = new Client({ name: "reconnect", version: "0" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [join(root, "dist", "index.js")],
        env: { ...process.env, TABTETHER_TOKEN: token, TABTETHER_PORT: String(port), TABTETHER_HOME: dirs[2] },
        stderr: "ignore",
      }),
    );
    const one = await launch(dirs[0], port);
    open.push(one);
    await one.until("connected");

    // Browser start fires several connect() calls at once. They must not replace each other.
    await one.sw.evaluate(() => {
      ws.onclose = null;
      ws.close();
      ws = null;
      connect();
      connect();
      connect();
    });
    await sleep(1500);
    const own = await one.state();
    assert.equal(own.status, "connected", "overlapping connects left the browser disconnected");
    assert.ok(!own.replaced, "the browser counted its own second socket as another browser");
    console.log("  ok  overlapping connects open one connection");

    const two = await launch(dirs[1], port);
    open.push(two);
    await two.until("connected");
    await one.until("replaced");
    await one.sw.evaluate(() => connect()); // what the 30 s alarm runs
    await sleep(3000); // longer than the longest retry delay
    assert.equal((await one.state()).status, "replaced");
    assert.equal((await two.state()).status, "connected");
    console.log("  ok  a replaced browser stays off");

    const popup = await one.context.newPage();
    await popup.goto(`chrome-extension://${new URL(one.sw.url()).host}/popup.html`);
    await popup.click("#takeOver");
    await one.until("connected");
    await two.until("replaced");
    const r = await client.callTool({ name: "browser_tabs", arguments: {} });
    assert.ok(!r.isError, JSON.stringify(r.content));
    console.log("  ok  Use this browser switches back");
  } finally {
    await client.close().catch(() => {});
    for (const b of open) await b.context.close().catch(() => {});
    dirs.forEach(remove);
  }
}

// Playwright's debugger keeps a service worker alive, so this browser is started without it.
async function idleWorker() {
  const profile = tempDir("idle");
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((r) => wss.once("listening", r));
  let child;
  try {
    const setup = await launch(profile, wss.address().port);
    await sleep(500); // let the token reach the profile on disk
    await setup.context.close();
  } catch (err) {
    wss.close();
    remove(profile);
    throw err;
  }
  let connections = 0;
  let pings = 0;
  const closed = [];
  const first = new Promise((r) => {
    wss.on("connection", (ws) => {
      const t = Date.now();
      connections++;
      ws.once("message", () => { ws.send(JSON.stringify({ type: "welcome" })); r(); });
      ws.on("message", (m) => { if (JSON.parse(String(m)).type === "ping") pings++; });
      ws.on("close", () => closed.push(Math.round((Date.now() - t) / 1000)));
    });
  });
  try {
    child = spawn(chromium.executablePath(), [
      "--headless=new", "--no-first-run", "--disable-gpu", `--user-data-dir=${profile}`, ...args,
      ...(process.platform === "linux" ? ["--no-sandbox"] : []), "about:blank",
    ], { stdio: "ignore" });
    await Promise.race([first, sleep(15_000).then(() => assert.fail("The idle browser never connected"))]);
    await sleep(42_000); // the browser may stop an idle worker after 30 s
    assert.deepEqual({ connections, closed }, { connections: 1, closed: [] }, "the idle browser did not keep one connection");
    assert.ok(pings >= 2, `expected a ping every 20 s, got ${pings}`);
    console.log("  ok  an idle browser keeps one connection and pings it");
  } finally {
    if (child && child.exitCode === null) {
      const gone = new Promise((r) => child.once("exit", r));
      child.kill();
      await gone;
    }
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    remove(profile);
  }
}

const results = await Promise.allSettled([twoBrowsers(), idleWorker()]);
for (const r of results) if (r.status === "rejected") console.error("\nFAILED:\n", r.reason);
process.exitCode = results.some((r) => r.status === "rejected") ? 1 : 0;
