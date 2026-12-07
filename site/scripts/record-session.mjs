// Records the real session the home page replays. Real server (../dist), real extension, a fresh
// headless Chromium profile (never your Chrome), public pages only. Two agents connect: claude-code
// does the task, codex receives the handoff. Every tool call and its output is saved verbatim to
// src/data/session.json. Run from site/: `npm run record` (needs network and `npm run build` in ..).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const ext = join(root, 'extension');
const token = 'site-recording-0123456789abcdef';
const port = 47960;
const REPO = 'https://github.com/DushyantRajpurohit/tabtether';

const profile = mkdtempSync(join(tmpdir(), 'tt-rec-'));
const home = mkdtempSync(join(tmpdir(), 'tt-rec-home-'));
const ctx = await chromium.launchPersistentContext(profile, {
  headless: true,
  channel: 'chromium',
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  viewport: { width: 1280, height: 900 },
});
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
const setLocal = (v) => sw.evaluate((x) => chrome.storage.local.set(x), v);
await setLocal({ token, port });

const log = [];
async function agent(name) {
  const client = new Client({ name, version: '0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [join(root, 'dist', 'index.js')],
    env: { ...process.env, TABTETHER_TOKEN: token, TABTETHER_PORT: String(port), TABTETHER_HOME: home }, stderr: 'ignore',
  }));
  return {
    client,
    async call(tool, args = {}, note) {
      const t = Date.now();
      const r = await client.callTool({ name: tool, arguments: args });
      const text = r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      const entry = { agent: name, tool, args, isError: !!r.isError, text, ms: Date.now() - t, note };
      log.push(entry);
      console.log(`\n### ${name} ${tool} ${JSON.stringify(args)} ${r.isError ? '(error)' : ''}\n${text.slice(0, 1500)}`);
      return entry;
    },
  };
}

const cc = await agent('claude-code');
const codex = await agent('codex');
await new Promise((r) => setTimeout(r, 1500)); // both sessions joined the hub

// 1. A new site: the question window opens; answer it like a person would.
const prompt = ctx.waitForEvent('page', { predicate: (p) => p.url().includes('/prompt.html'), timeout: 15000 });
const opening = cc.call('browser_open', { url: REPO });
const win = await prompt;
await win.waitForSelector('h1');
const question = (await win.textContent('h1')).replace(/\s+/g, ' ').trim();
await win.waitForTimeout(1200);
await win.click('[data-decision="once"]');
const open = await opening;
const tabId = Number((open.text.match(/tab(?:Id)?\D{0,4}(\d+)/i) || [])[1]);

// 2. Read the page as an outline.
await new Promise((r) => setTimeout(r, 1500));
const snap = await cc.call('browser_snapshot', { tabId });
const refOf = (s, re) => (s.split('\n').find((l) => re.test(l)) || '').match(/\[(e\d+)\]/)?.[1];

// 3. Click Star (signed out, GitHub sends it to the login page).
const star = refOf(snap.text, /(link|button) "Star/i) || refOf(snap.text, /Star/);
await cc.call('browser_click', { ref: star, tabId });
await new Promise((r) => setTimeout(r, 2500));
const login = await cc.call('browser_snapshot', { tabId });

// 4. The password field is refused.
const pw = refOf(login.text, /password/i);
await cc.call('browser_type', { ref: pw, text: 'hunter2', tabId });

// 5. Hand the tab to codex with a note; codex reads the tabs.
await cc.call('browser_handoff', { tabId, to: 'codex', note: 'Sign-in page for the star. Wait for the user.' });
await codex.call('browser_tabs', {});

// 5b. What a "Don't allow" answer returns (for the page's branch when a visitor refuses).
const denyWin = ctx.waitForEvent('page', { predicate: (p) => p.url().includes('/prompt.html'), timeout: 15000 });
const denying = cc.call('browser_open', { url: 'https://news.ycombinator.com/' }, 'deny');
await (await denyWin).click('[data-decision="deny"]');
await denying;

// 6. Alt+Shift+P (same storage flag the shortcut sets); codex's next call is refused.
await setLocal({ paused: true });
await new Promise((r) => setTimeout(r, 500));
await codex.call('browser_snapshot', { tabId });

writeFileSync(join(here, '..', 'src', 'data', 'session.json'), JSON.stringify({
  recorded: new Date().toISOString(),
  version: JSON.parse((await import('node:fs')).readFileSync(join(root, 'package.json'), 'utf8')).version,
  question, tabId, star, pw, calls: log,
}, null, 2));
console.log('\nsaved src/data/session.json');
await cc.client.close(); await codex.client.close(); await ctx.close();
rmSync(profile, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true });
