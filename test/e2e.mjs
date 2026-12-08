// End-to-end test: real Chromium + the extension + the MCP server + an MCP client.
// Needs a Playwright Chromium build (npx playwright-core install chromium).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const extensionPath = join(root, "extension");
const token = "test-token-0123456789abcdef";
const bridgePort = 47900 + Math.floor(Math.random() * 90);

// ---- fixture site ----
const fixture = readFileSync(join(root, "test", "fixture.html"));
const site = createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  if (req.url === "/report.txt") {
    res.setHeader("content-type", "text/plain");
    res.setHeader("content-disposition", 'attachment; filename="report.txt"');
    res.end("quarterly numbers\n");
    return;
  }
  if (req.url === "/page2.html") res.end("<!doctype html><title>Page two</title><h1>Second page</h1>");
  else if (req.url === "/slow.html") setTimeout(() => res.end("<!doctype html><title>Slow page</title><h1>Slow</h1>"), 4000);
  else res.end(fixture);
});
await new Promise((r) => site.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${site.address().port}`;

// ---- browser with the extension ----
const profile = mkdtempSync(join(tmpdir(), "tabtether-profile-"));
// TABTETHER_E2E_BROWSER picks another Chromium browser: a Playwright channel (msedge) or the
// path of an executable (Brave). Branded builds ignore --load-extension unless told not to.
const pick = process.env.TABTETHER_E2E_BROWSER;
const context = await chromium.launchPersistentContext(profile, {
  headless: true,
  ...(!pick ? { channel: "chromium" } : /[\\/]/.test(pick) ? { executablePath: pick } : { channel: pick }),
  args: [
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
    ...(pick ? ["--disable-features=DisableLoadExtensionCommandLineSwitch"] : []),
  ],
});
console.log(`  browser: ${context.browser()?.version() ?? (pick || "chromium")}`);
const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
const setLocal = (values) => sw.evaluate((v) => chrome.storage.local.set(v), values);
await setLocal({ token, port: bridgePort });

// ---- MCP clients -> servers (one per agent session, like separate Codex/Claude sessions) ----
const home = mkdtempSync(join(tmpdir(), "tabtether-home-"));

async function connectAgent(clientName) {
  const client = new Client({ name: clientName, version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(root, "dist", "index.js")],
      env: { ...process.env, TABTETHER_TOKEN: token, TABTETHER_PORT: String(bridgePort), TABTETHER_HOME: home },
      stderr: "ignore",
    }),
  );
  async function call(name, args = {}) {
    const r = await client.callTool({ name, arguments: args });
    const text = r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
    return { ...r, text };
  }
  async function ok(name, args) {
    const r = await call(name, args);
    assert.ok(!r.isError, `${clientName}: ${name} failed: ${r.text}`);
    return r;
  }
  async function fails(name, args, pattern) {
    const r = await call(name, args);
    assert.ok(r.isError, `${clientName}: ${name} should have failed but returned: ${r.text}`);
    assert.match(r.text, pattern);
    return r;
  }
  return { client, call, ok, fails };
}

const agentA = await connectAgent("e2e");
const { client, ok, fails } = agentA;
const extraAgents = [];
let aTab;

function refOf(snapshot, pattern) {
  const line = snapshot.split("\n").find((l) => pattern.test(l));
  assert.ok(line, `No line matching ${pattern} in snapshot:\n${snapshot}`);
  return line.match(/\[(e\d+)\]/)[1];
}

// Runs an agent call that should make the extension ask about a site, then answers the
// question window like a user would: a button ("once", "always", "deny") or closing it.
async function answerSite(decision, run, question, inspect) {
  const opened = context.waitForEvent("page", { predicate: (p) => p.url().includes("/prompt.html"), timeout: 10_000 });
  const result = run();
  const prompt = await opened;
  await prompt.waitForSelector("h1");
  await prompt.waitForLoadState("domcontentloaded"); // prompt.js has filled in the question
  if (question) assert.match((await prompt.textContent("h1")).replace(/\s+/g, " "), question);
  if (inspect) await inspect(prompt);
  if (decision === "close") await prompt.close();
  else await prompt.click(`[data-decision="${decision}"]`);
  return result;
}

let passed = 0;
async function step(name, fn) {
  const t = Date.now();
  await fn();
  passed++;
  console.log(`  ok  ${name} (${Date.now() - t}ms)`);
}

try {
  await step("lists tools", async () => {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 16);
  });

  await step("asks before a new site; Don't allow refuses", async () => {
    const r = await answerSite("deny", () => agentA.call("browser_open", { url: `${base}/` }), /e2e wants to use 127\.0\.0\.1/);
    assert.ok(r.isError);
    assert.match(r.text, /did not allow the agent on 127\.0\.0\.1/);
  });

  await step("closing the question counts as Don't allow", async () => {
    const r = await answerSite("close", () => agentA.call("browser_open", { url: `${base}/` }));
    assert.ok(r.isError);
    assert.match(r.text, /did not allow/);
  });

  await step("opens a tab once the user allows the site", async () => {
    const r = await answerSite("once", () => agentA.call("browser_open", { url: `${base}/` }));
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /Fixture/);
    const { sessionSites, approvedSites = [] } = await sw.evaluate(() => chrome.storage.session.get(["sessionSites", "approvedSites"]));
    assert.deepEqual(Object.values(sessionSites), [["127.0.0.1"]]); // for this agent session only
    assert.deepEqual(approvedSites, []);
  });

  let snap;
  await step("snapshot shows structure and refs, skips hidden", async () => {
    snap = (await ok("browser_snapshot", {})).text;
    assert.match(snap, /navigation "Primary":/);
    assert.match(snap, /heading\[1\] "Fixture form"/);
    assert.match(snap, /textbox "Name"/);
    assert.match(snap, /password "Password" \(empty\)/);
    assert.match(snap, /checkbox "I agree" unchecked/);
    assert.match(snap, /combobox "Color" value="Red" options: Red \| Green \| Blue/);
    assert.match(snap, /button "Shadow button"/);
    assert.match(snap, /textbox "Editor"/);
    assert.match(snap, /link "Second page" → \/page2\.html/);
    assert.doesNotMatch(snap, /Invisible button/);
    assert.match(snap, /untrusted/i);
  });

  await step("types with real input events and clicks with trusted events", async () => {
    await ok("browser_type", { ref: refOf(snap, /textbox "Name"/), text: "Ada Lovelace" });
    await ok("browser_click", { ref: refOf(snap, /button "Save"/) });
    const text = (await ok("browser_get_text", {})).text;
    assert.match(text, /Saved: Ada Lovelace/);
    assert.match(text, /Live: Ada Lovelace/);
  });

  await step("clear replaces the field's contents", async () => {
    await ok("browser_type", { ref: refOf(snap, /textbox "Name"/), text: "Grace" });
    const s = (await ok("browser_snapshot", { mode: "interactive" })).text;
    assert.match(s, /textbox "Name" value="Grace"/);
  });

  await step("submit presses Enter", async () => {
    await ok("browser_type", { ref: refOf(snap, /textbox "Name"/), text: "Hopper", submit: true });
    await ok("browser_wait_for", { text: "Submitted: Hopper", timeoutSeconds: 5 });
  });

  await step("refuses password fields", async () => {
    await fails("browser_type", { ref: refOf(snap, /password "Password"/), text: "hunter2" }, /password field/);
  });

  await step("checkbox click toggles state", async () => {
    await ok("browser_click", { ref: refOf(snap, /checkbox "I agree"/) });
    const s = (await ok("browser_snapshot", { mode: "interactive" })).text;
    assert.match(s, /checkbox "I agree" checked/);
  });

  await step("clicks inside shadow DOM", async () => {
    await ok("browser_click", { ref: refOf(snap, /button "Shadow button"/) });
    await ok("browser_wait_for", { text: "Shadow clicked", timeoutSeconds: 3 });
  });

  await step("warns when another element covers the target", async () => {
    const r = await ok("browser_click", { ref: refOf(snap, /button "Covered button"/) });
    assert.match(r.text, /another element \(div#overlay\)/);
  });

  await step("press_key works", async () => {
    await ok("browser_click", { ref: refOf(snap, /textbox "Notes"/) });
    await ok("browser_press_key", { key: "Shift+h" });
    await ok("browser_press_key", { key: "i" });
    const s = (await ok("browser_snapshot", { mode: "interactive" })).text;
    assert.match(s, /textbox "Notes" value="Hi"/);
  });

  await step("scrolls", async () => {
    const r = await ok("browser_scroll", { direction: "down", amount: 1 });
    assert.match(r.text, /Page at [1-9]\d* of/);
  });

  await step("takes a screenshot", async () => {
    const r = await ok("browser_screenshot", {});
    const img = r.content.find((c) => c.type === "image");
    assert.equal(img.mimeType, "image/png");
    assert.ok(Buffer.from(img.data, "base64").length > 1000);
  });

  await step("stale refs give a clear error", async () => {
    await ok("browser_click", { ref: refOf(snap, /link "Second page"/) });
    const tabs = (await ok("browser_tabs")).text;
    assert.match(tabs, /Page two/);
    await fails("browser_click", { ref: refOf(snap, /button "Save"/) }, /Unknown ref .* new browser_snapshot/);
  });

  await step("navigate back", async () => {
    const r = await ok("browser_navigate", { action: "back" });
    assert.match(r.text, /Fixture/);
  });

  const outText = async () => (await ok("browser_get_text", {})).text;

  await step("reads a same-origin iframe and clicks and types inside it", async () => {
    const s = (await ok("browser_snapshot", {})).text;
    assert.match(s, /iframe "Inner frame":/);
    await ok("browser_type", { ref: refOf(s, /textbox "Frame field"/), text: "in a frame" });
    await ok("browser_click", { ref: refOf(s, /button "Frame button"/) });
    assert.match(await outText(), /Frame clicked: in a frame/);
  });

  await step("asks before a sensitive click; Don't allow stops it", async () => {
    const s = (await ok("browser_snapshot", {})).text;
    const pay = refOf(s, /button "Pay/);
    const r = await answerSite("deny", () => agentA.call("browser_click", { ref: pay }), /e2e wants to click "Pay ₹499" on 127\.0\.0\.1/);
    assert.ok(r.isError);
    assert.match(r.text, /did not allow the agent to click "Pay ₹499"/);
    assert.doesNotMatch(await outText(), /Paid/);
    const r2 = await answerSite("once", () => agentA.call("browser_click", { ref: pay }));
    assert.ok(!r2.isError, r2.text);
    assert.match(await outText(), /Paid/);
  });

  await step("Enter in a form with card fields asks first", async () => {
    const s = (await ok("browser_snapshot", {})).text;
    const r = await answerSite("deny", () => agentA.call("browser_type", { ref: refOf(s, /textbox "Card number"/), text: "4242", submit: true }), /wants to submit the form \("Continue"\) on 127\.0\.0\.1/);
    assert.ok(r.isError);
    assert.doesNotMatch(await outText(), /Card form sent/);
  });

  await step("a sensitive click does not ask when the user turned asking off", async () => {
    await setLocal({ askSensitive: false });
    await ok("browser_click", { ref: refOf((await ok("browser_snapshot", {})).text, /button "Pay/) });
    await setLocal({ askSensitive: true });
  });

  const upDir = mkdtempSync(join(tmpdir(), "tabtether-up-"));
  const upFile = join(upDir, "notes.txt");
  writeFileSync(upFile, "hello");

  await step("uploads only after the user sees the file names", async () => {
    const s = (await ok("browser_snapshot", {})).text;
    assert.match(s, /file "Attach file" \(none chosen\)/);
    const attach = refOf(s, /file "Attach file"/);
    await fails("browser_click", { ref: attach }, /is a file input. Use browser_upload/);
    const denied = await answerSite("deny", () => agentA.call("browser_upload", { ref: attach, paths: [upFile] }));
    assert.ok(denied.isError);
    let listed = "";
    const r = await answerSite("once", () => agentA.call("browser_upload", { ref: attach, paths: [upFile] }), /wants to upload a file on 127\.0\.0\.1/, async (p) => {
      listed = await p.textContent("#files");
    });
    assert.ok(!r.isError, r.text);
    assert.match(listed, /notes\.txt \(5 B\)/);
    assert.match(await outText(), /Files: notes\.txt 5/);
    await fails("browser_upload", { ref: attach, paths: [join(upDir, "missing.txt")] }, /No such file/);
  });

  await step("a button that opens a file chooser hands it to browser_upload", async () => {
    const s = (await ok("browser_snapshot", {})).text;
    const r = await ok("browser_click", { ref: refOf(s, /button "Upload photo"/) });
    assert.match(r.text, /A file chooser opened/);
    const up = await answerSite("once", () => agentA.call("browser_upload", { paths: [upFile] }));
    assert.ok(!up.isError, up.text);
    assert.match(await outText(), /Files: notes\.txt 5/);
  });

  await step("lists downloads started in agent tabs", async () => {
    const s = (await ok("browser_snapshot", {})).text;
    const r = await ok("browser_click", { ref: refOf(s, /link "Download report"/) });
    assert.match(r.text, /Started a download/);
    const d = (await ok("browser_downloads", { waitSeconds: 10 })).text;
    // Playwright saves downloads under random names, so match the line after the path.
    assert.match(d, /\n {2}done, 18 B; from http:\/\/127\.0\.0\.1:\d+\/report\.txt in tab \d+ \(e2e\)/);
  });

  await step("the debugger detaches once the agent is quiet", async () => {
    await setLocal({ detachIdleMs: 1500 });
    await ok("browser_press_key", { key: "Escape" });
    // Playwright is itself attached over DevTools, so ask the extension, not chrome.debugger.getTargets().
    const attachedNow = () => sw.evaluate(() => attached.size > 0);
    assert.equal(await attachedNow(), true);
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(await attachedNow(), false);
    await setLocal({ detachIdleMs: null });
  });

  await step("evaluate is off until the user allows it", async () => {
    await fails("browser_evaluate", { expression: "1+1" }, /turned off/);
    await setLocal({ allowEvaluate: true });
    const r = await ok("browser_evaluate", { expression: "document.title" });
    assert.match(r.text, /"Fixture"/);
    await setLocal({ allowEvaluate: false });
  });

  await step("blocked sites are refused", async () => {
    await setLocal({ blockedSites: ["blocked.example"] });
    await fails("browser_navigate", { url: "https://www.blocked.example/x" }, /blocked the agent/);
    await fails("browser_open", { url: "javascript:alert(1)" }, /Only http and https/);
    await setLocal({ blockedSites: [] });
  });

  await step("tabs the user did not share are off limits", async () => {
    const other = await context.newPage();
    await other.goto(`${base}/page2.html`);
    const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ title: "Page two" }))[0].id);
    await fails("browser_snapshot", { tabId }, /not shared with the agent/);
    await other.close();
  });

  await step("pause stops everything", async () => {
    await setLocal({ paused: true });
    await fails("browser_snapshot", {}, /paused/);
    await setLocal({ paused: false });
  });

  await step("the keyboard shortcut pauses and resumes every agent", async () => {
    const commands = await sw.evaluate(() => chrome.commands.getAll());
    assert.ok(commands.some((c) => c.name === "toggle-pause"));
    assert.equal(await sw.evaluate(() => togglePause()), true); // what the shortcut runs
    await fails("browser_snapshot", {}, /paused/);
    assert.equal(await sw.evaluate(() => chrome.action.getBadgeText({})), "II");
    assert.equal(await sw.evaluate(() => togglePause()), false);
    await ok("browser_snapshot", { mode: "interactive" });
    assert.equal(await sw.evaluate(() => chrome.action.getBadgeText({})), "ON");
  });

  await step("Always allow remembers the site", async () => {
    const other = `http://localhost:${new URL(base).port}/page2.html`;
    const r = await answerSite("always", () => agentA.call("browser_navigate", { url: other }), /e2e wants to use localhost/);
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /Page two/);
    const { allowedSites, agentSites } = await sw.evaluate(() => chrome.storage.local.get(["allowedSites", "agentSites"]));
    assert.deepEqual(agentSites, { e2e: ["localhost"] }); // for this agent only
    assert.deepEqual(allowedSites ?? [], []);
    await ok("browser_get_text", {}); // no second question
    await ok("browser_navigate", { action: "back" });
  });

  await step("closes the tab", async () => {
    await ok("browser_close", {});
    const r = await ok("browser_tabs");
    assert.match(r.text, /No agent tabs/);
  });

  await step("open waits for a page that is slow to respond", async () => {
    const r = await ok("browser_open", { url: `${base}/slow.html` });
    assert.match(r.text, /Slow page — http:\/\/127\.0\.0\.1:\d+\/slow\.html/);
    await ok("browser_close", {});
  });

  await step("a second agent session joins the same browser", async () => {
    await ok("browser_open", { url: `${base}/` });
    const b = await connectAgent("agent-b");
    extraAgents.push(b);
    // e2e's grant for this site is not agent-b's: it asks for itself.
    const r = await answerSite("once", () => b.call("browser_open", { url: `${base}/page2.html` }), /agent-b wants to use 127\.0\.0\.1/);
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /Page two/);
    // Each session keeps its own current tab.
    assert.match((await ok("browser_get_text", {})).text, /Fixture form/);
    assert.match((await b.ok("browser_get_text", {})).text, /Second page/);
    const tabs = (await ok("browser_tabs")).text;
    assert.match(tabs, /\* \d+ +Fixture .*\(opened by e2e\)/);
    assert.match(tabs, /^ +\d+ +Page two .*\(opened by agent-b\)/m);
  });

  await step("the extension knows which agents are connected", async () => {
    const { sessions } = await sw.evaluate(() => chrome.storage.session.get("sessions"));
    assert.deepEqual(sessions.map((x) => x.client).sort(), ["agent-b", "e2e"]);
    const { activity } = await sw.evaluate(() => chrome.storage.session.get("activity"));
    assert.ok(activity.some((a) => a.client === "agent-b" && a.method === "tabs.open"));
  });

  await step("only the agent holding a tab may act in it; others may read", async () => {
    const b = extraAgents[0];
    const tabs = (await ok("browser_tabs")).text;
    aTab = Number(tabs.match(/^\* (\d+) +Fixture/m)[1]);
    assert.match(tabs, /You are e2e \(session [0-9a-f]+\)\./);
    assert.match(tabs, /Other agents: agent-b \([0-9a-f]+\)/);
    assert.match(tabs, /Fixture .*\[held by you\]/);
    assert.match(tabs, /Page two .*\[in use by agent-b \([0-9a-f]+\), \d+s left\]/);
    await b.fails("browser_scroll", { tabId: aTab }, /in use by e2e .*browser_handoff/s);
    await b.fails("browser_handoff", { tabId: aTab }, /in use by e2e/);
    assert.match((await b.ok("browser_get_text", { tabId: aTab })).text, /Fixture form/);
  });

  await step("handoff keeps the tab for the named agent and passes the note", async () => {
    const b = extraAgents[0];
    await fails("browser_handoff", { tabId: aTab, to: "nobody" }, /No connected agent called "nobody"\. Connected agents: .*agent-b/);
    await fails("browser_handoff", { tabId: aTab, to: "e2e" }, /cannot hand a tab to yourself/);
    const r = await ok("browser_handoff", { tabId: aTab, to: "agent-b", note: "Form is filled; submit it" });
    assert.match(r.text, /Handed to agent-b/);
    assert.match((await b.ok("browser_tabs")).text, /handed to you by e2e: "Form is filled; submit it"/);
    await fails("browser_scroll", { tabId: aTab }, /handed to agent-b .*by e2e/);
    const first = await b.ok("browser_scroll", { tabId: aTab });
    assert.match(first.text, /e2e handed this tab to you: "Form is filled; submit it"/);
    const second = await b.ok("browser_scroll", { tabId: aTab, direction: "up" });
    assert.doesNotMatch(second.text, /handed this tab/);
    await fails("browser_scroll", { tabId: aTab }, /in use by agent-b/);
  });

  await step("releasing a tab lets any agent take it", async () => {
    const b = extraAgents[0];
    await b.ok("browser_handoff", { tabId: aTab });
    assert.match((await ok("browser_tabs")).text, /handed to any agent by agent-b/);
    const r = await ok("browser_scroll", { tabId: aTab });
    assert.match(r.text, /agent-b handed this tab to you\./);
    const { tabLocks } = await sw.evaluate(() => chrome.storage.session.get("tabLocks"));
    assert.equal(tabLocks[aTab].client, "e2e");
  });

  await step("a handed-over tab does not carry the first agent's site grants", async () => {
    const b = extraAgents[0];
    await ok("browser_open", { url: `http://localhost:${new URL(base).port}/page2.html` }); // e2e: Always allow
    const tabId = Number((await ok("browser_tabs")).text.match(/^\* (\d+) /m)[1]);
    await ok("browser_handoff", { tabId, to: "agent-b", note: "your turn" });
    const denied = await answerSite("deny", () => b.call("browser_scroll", { tabId }), /agent-b wants to use localhost/);
    assert.ok(denied.isError);
    assert.match(denied.text, /did not allow the agent on localhost/);
    const allowed = await answerSite("once", () => b.call("browser_scroll", { tabId }), /agent-b wants to use localhost/);
    assert.ok(!allowed.isError, allowed.text);
    assert.match(allowed.text, /e2e handed this tab to you: "your turn"/);
    const { agentSites } = await sw.evaluate(() => chrome.storage.local.get("agentSites"));
    assert.deepEqual(agentSites, { e2e: ["localhost"] }); // agent-b's "once" stays with its session
    await b.ok("browser_close", { tabId });
  });

  await step("when the first session exits, the next one takes over", async () => {
    const b = extraAgents[0];
    await b.fails("browser_snapshot", {}, /no current tab \(it was closed or handed off\)/);
    const bTab = Number((await b.ok("browser_tabs")).text.match(/^ +(\d+) +Page two/m)[1]);
    await client.close(); // agent A's server was the hub
    const r = await b.ok("browser_snapshot", { tabId: bTab, mode: "interactive" });
    assert.match(r.text, /Page two/);
    const c = await connectAgent("agent-c"); // joins b, the new hub
    extraAgents.push(c);
    const opened = await answerSite("once", () => c.call("browser_open", { url: `${base}/` }), /agent-c wants to use/);
    assert.ok(!opened.isError, opened.text);
    const { sessions } = await sw.evaluate(() => chrome.storage.session.get("sessions"));
    assert.deepEqual(sessions.map((x) => x.client).sort(), ["agent-b", "agent-c"]);    // Agent A held its tab when it exited; that hold is dropped after a short grace period.
    let held = true;
    // So are the sites it was allowed "for this session"; agent-b's and agent-c's stay.
    let grants = 0;
    for (let i = 0; i < 40 && (held || grants !== 2); i++) {
      await new Promise((r) => setTimeout(r, 250));
      const { tabLocks, sessionSites } = await sw.evaluate(() => chrome.storage.session.get(["tabLocks", "sessionSites"]));
      held = Boolean(tabLocks[aTab]);
      grants = Object.keys(sessionSites).length;
    }
    assert.equal(held, false);
    assert.equal(grants, 2);
    await c.ok("browser_scroll", { tabId: aTab });
  });

  await step("a wrong token is rejected", async () => {
    const { fails } = extraAgents[1];
    await setLocal({ token: "wrong-token-zzzzzzzzzzzz" });
    let status;
    for (let i = 0; i < 50 && status !== "bad-token"; i++) {
      await new Promise((r) => setTimeout(r, 100));
      status = (await sw.evaluate(() => chrome.storage.session.get("status"))).status;
    }
    assert.equal(status, "bad-token");
    await fails("browser_tabs", {}, /not connected/);
  });

  console.log(`\n${passed} passed`);
} catch (err) {
  console.error(`\nFAILED after ${passed} passed:\n`, err);
  process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
  for (const a of extraAgents) await a.client.close().catch(() => {});
  await context.close().catch(() => {});
  site.close();
  rmSync(profile, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
}
