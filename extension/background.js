// tabtether service worker: connects to the local MCP server and carries out its commands
// in tabs the agent is allowed to use (tabs it opened, or tabs the user shared).

const DEFAULTS = {
  token: "",
  port: 47821,
  allowEvaluate: false,
  paused: false,
  blockedSites: [],
  askNewSites: true, // agents need the user's OK before they read or act on a site for the first time
  allowedSites: [], // sites the user chose "Always allow" for
};
const ASK_TIMEOUT_MS = 60_000;
const PROTOCOL_VERSION = 2;

let ws = null;
let retryDelay = 1000;
let retryTimer = null;
const attached = new Set();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function settings() {
  return { ...DEFAULTS, ...(await chrome.storage.local.get(Object.keys(DEFAULTS))) };
}

async function session() {
  const s = await chrome.storage.session.get(["agentTabs", "currentTabs", "groupIds", "tabOwners"]);
  return {
    agentTabs: s.agentTabs || [],
    currentTabs: s.currentTabs || {}, // agent session id -> the tab it used last
    groupIds: s.groupIds || {},
    tabOwners: s.tabOwners || {}, // tab id -> agent that opened it, or "you" if shared
  };
}

// Several agent sessions can act at once; serialize read-modify-write of the tab state.
let stateLock = Promise.resolve();
function mutate(fn) {
  const run = stateLock.then(async () => {
    const s = await session();
    await fn(s);
    await chrome.storage.session.set(s);
  });
  stateLock = run.catch(() => {});
  return run;
}

// ---------- connection ----------

async function setStatus(status, detail = "") {
  await chrome.storage.session.set({ status, statusDetail: detail });
  await updateBadge();
}

async function updateBadge() {
  const { status } = await chrome.storage.session.get("status");
  const { paused } = await chrome.storage.local.get("paused");
  const badge = paused
    ? ["II", "#b25000"]
    : {
        connected: ["ON", "#1a7f37"],
        "needs-token": ["!", "#bf8700"],
        "bad-token": ["!", "#cf222e"],
      }[status] || ["", "#000000"];
  await chrome.action.setBadgeText({ text: badge[0] });
  await chrome.action.setBadgeBackgroundColor({ color: badge[1] });
  await chrome.action.setTitle({ title: paused ? "tabtether: agents paused" : "tabtether" });
}

// ---------- stop everything ----------

// The keyboard shortcut (Alt+Shift+P by default, changeable in chrome://extensions/shortcuts)
// pauses or resumes every agent without opening the popup.
async function togglePause() {
  const { paused } = await chrome.storage.local.get("paused");
  await chrome.storage.local.set({ paused: !paused });
  await logActivity({ method: paused ? "resumed" : "paused", detail: "Keyboard shortcut", ok: true });
  return !paused;
}

chrome.commands.onCommand.addListener((command) => {
  if (command === "toggle-pause") togglePause();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && "paused" in changes) {
    updateBadge();
    // Pausing also answers any open site question with "Don't allow".
    if (changes.paused.newValue) for (const req of siteRequests.values()) req.finish("deny");
  }
});

async function connect() {
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;
  clearTimeout(retryTimer);
  const s = await settings();
  if (!s.token) {
    await setStatus("needs-token");
    return;
  }
  let sock;
  try {
    sock = new WebSocket(`ws://127.0.0.1:${s.port}`);
  } catch (e) {
    await setStatus("disconnected", String(e.message || e));
    scheduleReconnect();
    return;
  }
  ws = sock;
  sock.onopen = () => sock.send(JSON.stringify({ type: "hello", token: s.token, version: PROTOCOL_VERSION }));
  sock.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.type === "sessions") {
      chrome.storage.session.set({ sessions: Array.isArray(msg.sessions) ? msg.sessions : [] });
      return;
    }
    if (msg.type === "welcome") {
      retryDelay = 1000;
      setStatus("connected");
      return;
    }
    if (typeof msg.id === "number") handle(sock, msg);
  };
  sock.onclose = (ev) => {
    if (ws === sock) ws = null;
    chrome.storage.session.set({ sessions: [] });
    if (ev.code === 4001) {
      setStatus("bad-token", "The server rejected the token. Paste the output of `npx tabtether token`.");
      return; // Do not hammer the server with a token it rejects.
    }
    setStatus("disconnected", ev.code === 4002 ? "Another browser profile took over the connection." : "");
    scheduleReconnect();
  };
  sock.onerror = () => {}; // onclose follows and handles it.
}

function scheduleReconnect() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(connect, retryDelay);
  // Connecting to a closed localhost port fails instantly and costs nothing, so retry often:
  // agents start their tabtether server only when a session begins.
  retryDelay = Math.min(retryDelay * 2, 2_000);
}

function reconnect() {
  retryDelay = 1000;
  if (ws) {
    const old = ws;
    ws = null;
    old.onclose = null;
    old.close();
  }
  connect();
}

chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
chrome.alarms.create("tabtether-reconnect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "tabtether-reconnect") connect();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.token || changes.port)) reconnect();
});
connect();

// ---------- activity log ----------

async function logActivity(entry) {
  const { activity = [] } = await chrome.storage.session.get("activity");
  activity.unshift({ t: Date.now(), ...entry });
  await chrome.storage.session.set({ activity: activity.slice(0, 50) });
}

function summarize(method, p) {
  if (p.url) return p.url;
  if (p.action) return p.action;
  if (p.ref) return p.ref + (p.text !== undefined ? ` ← ${JSON.stringify(p.text.slice(0, 40))}` : "");
  if (p.text !== undefined) return JSON.stringify(p.text.slice(0, 40));
  if (p.key) return p.key;
  if (p.expression) return p.expression.slice(0, 60);
  return "";
}

// ---------- tabs the agent may use ----------

function hostBlocked(url, list) {
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  return list.some((p) => {
    p = p.trim().toLowerCase().replace(/^\*\./, "");
    return p && (host === p || host.endsWith("." + p));
  });
}

// ---------- asking before new sites ----------

// The site an approval covers: the hostname without "www.". null for pages that need no approval.
function siteOf(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

async function approveSite(site, always) {
  if (always) {
    const { allowedSites = [] } = await chrome.storage.local.get("allowedSites");
    if (!allowedSites.includes(site)) await chrome.storage.local.set({ allowedSites: [...allowedSites, site] });
  } else {
    const { approvedSites = [] } = await chrome.storage.session.get("approvedSites");
    if (!approvedSites.includes(site)) await chrome.storage.session.set({ approvedSites: [...approvedSites, site] });
  }
}

async function siteApproved(url, s) {
  if (hostBlocked(url, s.allowedSites)) return true;
  const { approvedSites = [] } = await chrome.storage.session.get("approvedSites");
  return hostBlocked(url, approvedSites);
}

const siteRequests = new Map(); // request id -> pending question, one per site at a time

// Waits until the user allows the site, or throws. Several calls for the same site share one question.
async function ensureSiteAllowed(url, s, client) {
  if (!s.askNewSites) return;
  const site = siteOf(url);
  if (!site || (await siteApproved(url, s))) return;
  let req = [...siteRequests.values()].find((r) => r.site === site);
  if (!req) req = await askAboutSite(site, client || "An agent");
  const decision = await req.promise;
  if (decision === "deny") throw new Error(`The user did not allow the agent on ${site}.`);
  if (decision === "timeout") {
    throw new Error(`tabtether asked the user whether the agent may use ${site} and got no answer within ${ASK_TIMEOUT_MS / 1000}s. Ask the user to allow it, then try again.`);
  }
}

async function askAboutSite(site, client) {
  const id = crypto.randomUUID();
  let resolve;
  const req = { id, site, client, windowId: null, promise: new Promise((r) => (resolve = r)) };
  req.finish = async (decision) => {
    if (!siteRequests.has(id)) return;
    siteRequests.delete(id);
    clearTimeout(req.timer);
    if (decision === "once" || decision === "always") await approveSite(site, decision === "always");
    await logActivity({ method: "site", client, detail: `${site}: ${{ once: "allowed once", always: "always allowed", deny: "not allowed", timeout: "no answer" }[decision]}`, ok: decision === "once" || decision === "always" });
    resolve(decision === "once" || decision === "always" ? "allow" : decision);
    if (req.windowId != null) chrome.windows.remove(req.windowId).catch(() => {});
  };
  siteRequests.set(id, req);
  req.timer = setTimeout(() => req.finish("timeout"), ASK_TIMEOUT_MS);

  const width = 380;
  const height = 360;
  const at = await chrome.windows.getLastFocused().catch(() => null);
  const url = chrome.runtime.getURL(`prompt.html?${new URLSearchParams({ id, site, client, seconds: String(ASK_TIMEOUT_MS / 1000) })}`);
  try {
    const win = await chrome.windows.create({
      url,
      type: "popup",
      width,
      height,
      focused: true,
      ...(at && at.width ? { left: Math.round(at.left + (at.width - width) / 2), top: Math.round(at.top + 90) } : {}),
    });
    req.windowId = win.id;
  } catch {
    req.finish("deny");
  }
  return req;
}

chrome.windows.onRemoved.addListener((windowId) => {
  for (const req of siteRequests.values()) if (req.windowId === windowId) req.finish("deny");
});

async function addAgentTab(tab, owner) {
  await mutate(async (s) => {
    if (!s.agentTabs.includes(tab.id)) s.agentTabs.push(tab.id);
    if (owner.id) s.currentTabs[owner.id] = tab.id;
    s.tabOwners[tab.id] = owner.client;
    // One "agent" group per window, so the user can see at a glance which tabs agents control.
    let groupId = s.groupIds[tab.windowId];
    try {
      if (groupId === undefined) throw new Error("no group yet");
      await chrome.tabs.group({ tabIds: [tab.id], groupId });
    } catch {
      try {
        groupId = await chrome.tabs.group({ tabIds: [tab.id], createProperties: { windowId: tab.windowId } });
        await chrome.tabGroups.update(groupId, { title: "agent", color: "cyan" });
        s.groupIds[tab.windowId] = groupId;
      } catch {
        // Grouping is cosmetic; popups and app windows cannot hold groups.
      }
    }
  });
}

async function removeAgentTab(tabId, ungroup) {
  await mutate(async (s) => {
    s.agentTabs = s.agentTabs.filter((id) => id !== tabId);
    for (const [sid, id] of Object.entries(s.currentTabs)) if (id === tabId) delete s.currentTabs[sid];
    delete s.tabOwners[tabId];
  });
  if (attached.has(tabId)) {
    attached.delete(tabId);
    chrome.debugger.detach({ tabId }).catch(() => {});
  }
  if (ungroup) chrome.tabs.ungroup(tabId).catch(() => {});
}

chrome.tabs.onRemoved.addListener((tabId) => removeAgentTab(tabId, false));

async function resolveTab(p, s, { askSite = true } = {}) {
  const sid = p.session?.id;
  const { agentTabs, currentTabs } = await session();
  const tabId = p.tabId ?? currentTabs[sid];
  if (tabId == null) throw new Error("No agent tab yet. Use browser_open first.");
  if (!agentTabs.includes(tabId)) {
    throw new Error(`Tab ${tabId} is not shared with the agent. Use browser_open, or ask the user to share it from the tabtether popup.`);
  }
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    await removeAgentTab(tabId, false);
    throw new Error(`Tab ${tabId} was closed.`);
  }
  if (hostBlocked(tab.url || tab.pendingUrl || "", s.blockedSites)) {
    throw new Error(`The user has blocked the agent on ${new URL(tab.url).hostname}.`);
  }
  if (askSite) await ensureSiteAllowed(tab.url || tab.pendingUrl || "", s, p.session?.client);
  if (sid && currentTabs[sid] !== tabId) await mutate(async (st) => void (st.currentTabs[sid] = tabId));
  return tab;
}

async function pageInfo(tabId, note) {
  const t = await chrome.tabs.get(tabId);
  return { tabId, title: t.title || "", url: t.url || t.pendingUrl || "", ...(note ? { note } : {}) };
}

function checkUrl(url, s) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`Not an absolute URL: ${url}`);
  }
  if (!["http:", "https:"].includes(u.protocol) && url !== "about:blank") {
    throw new Error("Only http and https URLs can be opened.");
  }
  if (hostBlocked(url, s.blockedSites)) throw new Error(`The user has blocked the agent on ${u.hostname}.`);
}

// Resolves once a navigation started by `start` finishes loading (or none starts within 3s, e.g. same-page links).
function navigateAndWait(tabId, start, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    let sawLoading = false;
    const finish = (err) => {
      clearTimeout(hardTimer);
      clearTimeout(idleTimer);
      chrome.tabs.onUpdated.removeListener(listener);
      err ? reject(err) : resolve();
    };
    const listener = (id, info) => {
      if (id !== tabId) return;
      if (info.status === "loading") sawLoading = true;
      if (info.status === "complete" && sawLoading) finish();
    };
    const hardTimer = setTimeout(() => finish(), timeoutMs);
    const idleTimer = setTimeout(() => {
      if (!sawLoading) finish();
    }, 3000);
    chrome.tabs.onUpdated.addListener(listener);
    Promise.resolve()
      .then(start)
      .catch((e) => finish(e));
  });
}

// After a click or key press: give the page a moment, and if that started a load, wait for it.
async function settle(tabId) {
  await sleep(250);
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t || t.status === "complete") return;
    await sleep(150);
  }
}

// ---------- page script and DevTools protocol ----------

async function page(tabId, fn, args = []) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["page.js"] });
  const [r] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (fn, args) => {
      const err = (e) => ({ ok: false, e: String((e && e.message) || e) });
      try {
        return Promise.resolve(globalThis.__tt[fn](...args)).then((v) => ({ ok: true, v }), err);
      } catch (e) {
        return err(e);
      }
    },
    args: [fn, args],
  });
  const out = r && r.result;
  if (!out) throw new Error("The page script did not return. The page may have navigated away.");
  if (!out.ok) throw new Error(out.e);
  return out.v;
}

async function cdp(tabId, method, params = {}) {
  if (!attached.has(tabId)) {
    try {
      await chrome.debugger.attach({ tabId }, "1.3");
    } catch (e) {
      if (!/already attached/i.test(String(e.message))) {
        throw new Error(`Could not attach to tab ${tabId}: ${e.message}`);
      }
    }
    attached.add(tabId);
  }
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

chrome.debugger.onDetach.addListener(async (source, reason) => {
  attached.delete(source.tabId);
  // Pressing "Cancel" on Chrome's "is debugging this browser" bar is the user's stop button.
  if (reason === "canceled_by_user") {
    await chrome.storage.local.set({ paused: true });
    await logActivity({ method: "paused", detail: "Debugging bar cancelled by the user", ok: true });
  }
});

const MODIFIERS = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Cmd: 4, Shift: 8 };
const KEYS = {
  Enter: { code: "Enter", vk: 13, text: "\r" },
  Tab: { code: "Tab", vk: 9 },
  Escape: { code: "Escape", vk: 27 },
  Backspace: { code: "Backspace", vk: 8 },
  Delete: { code: "Delete", vk: 46 },
  ArrowUp: { code: "ArrowUp", vk: 38 },
  ArrowDown: { code: "ArrowDown", vk: 40 },
  ArrowLeft: { code: "ArrowLeft", vk: 37 },
  ArrowRight: { code: "ArrowRight", vk: 39 },
  Home: { code: "Home", vk: 36 },
  End: { code: "End", vk: 35 },
  PageUp: { code: "PageUp", vk: 33 },
  PageDown: { code: "PageDown", vk: 34 },
  Space: { key: " ", code: "Space", vk: 32, text: " " },
};
const EDIT_COMMANDS = { a: "selectAll", c: "copy", v: "paste", x: "cut", z: "undo", y: "redo" };

async function pressKey(tabId, combo) {
  const parts = combo.split("+").map((s) => s.trim()).filter(Boolean);
  let keyName = parts.pop();
  if (keyName === undefined) throw new Error(`Bad key: ${combo}`);
  let modifiers = 0;
  for (const m of parts) {
    const bit = MODIFIERS[m.charAt(0).toUpperCase() + m.slice(1).toLowerCase()];
    if (bit === undefined) throw new Error(`Unknown modifier ${m} in ${combo}`);
    modifiers |= bit;
  }
  if (keyName === " ") keyName = "Space";
  let def = KEYS[keyName];
  if (!def && /^F([1-9]|1[0-2])$/.test(keyName)) def = { code: keyName, vk: 111 + Number(keyName.slice(1)) };
  if (!def) {
    if ([...keyName].length !== 1) throw new Error(`Unknown key ${keyName}. Use a single character or a name like Enter, Tab, ArrowDown.`);
    const ch = keyName;
    const upper = ch.toUpperCase();
    const shifted = modifiers & 8 ? upper : ch;
    def = {
      key: shifted,
      code: /[a-z]/i.test(ch) ? "Key" + upper : /\d/.test(ch) ? "Digit" + ch : "",
      vk: /[a-z\d]/i.test(ch) ? upper.charCodeAt(0) : 0,
      text: shifted,
    };
  }
  const key = def.key || keyName;
  const shortcut = modifiers & (1 | 2 | 4);
  const text = shortcut ? undefined : def.text;
  const commands = shortcut && EDIT_COMMANDS[key.toLowerCase()] ? [EDIT_COMMANDS[key.toLowerCase()]] : undefined;
  const base = { modifiers, key, code: def.code, windowsVirtualKeyCode: def.vk, nativeVirtualKeyCode: def.vk };
  await cdp(tabId, "Input.dispatchKeyEvent", {
    ...base,
    type: text ? "keyDown" : "rawKeyDown",
    ...(text ? { text, unmodifiedText: text } : {}),
    ...(commands ? { commands } : {}),
  });
  await cdp(tabId, "Input.dispatchKeyEvent", { ...base, type: "keyUp" });
}

async function guardPassword(tabId) {
  if (await page(tabId, "activeIsPassword")) {
    throw new Error("Focus is in a password field. For safety the agent may not type there: ask the user to fill it in.");
  }
}

// ---------- commands from the server ----------

const METHODS = {
  async "tabs.list"(p) {
    const { agentTabs, currentTabs, tabOwners } = await session();
    const currentTab = currentTabs[p.session?.id];
    const out = [];
    for (const id of agentTabs) {
      const t = await chrome.tabs.get(id).catch(() => null);
      if (t) out.push({ tabId: id, title: t.title || "", url: t.url || t.pendingUrl || "", current: id === currentTab, owner: tabOwners[id] || "" });
    }
    return out;
  },

  async "tabs.open"(p, s) {
    checkUrl(p.url, s);
    await ensureSiteAllowed(p.url, s, p.session?.client);
    const tab = await chrome.tabs.create({ url: "about:blank", active: true });
    await addAgentTab(tab, p.session || { id: "", client: "agent" });
    await navigateAndWait(tab.id, () => chrome.tabs.update(tab.id, { url: p.url }));
    return pageInfo(tab.id);
  },

  async "tabs.close"(p, s) {
    const tab = await resolveTab(p, s, { askSite: false });
    await removeAgentTab(tab.id, false);
    await chrome.tabs.remove(tab.id);
    return {};
  },

  async navigate(p, s) {
    // Leaving a site needs no approval; reading the next one does (resolveTab asks on the next call).
    const tab = await resolveTab(p, s, { askSite: false });
    if (p.url) {
      checkUrl(p.url, s);
      await ensureSiteAllowed(p.url, s, p.session?.client);
      await navigateAndWait(tab.id, () => chrome.tabs.update(tab.id, { url: p.url }));
    } else if (p.action === "back") {
      await navigateAndWait(tab.id, () => chrome.tabs.goBack(tab.id));
    } else if (p.action === "forward") {
      await navigateAndWait(tab.id, () => chrome.tabs.goForward(tab.id));
    } else {
      await navigateAndWait(tab.id, () => chrome.tabs.reload(tab.id));
    }
    const after = await chrome.tabs.get(tab.id);
    if (hostBlocked(after.url || "", s.blockedSites)) {
      await chrome.tabs.update(tab.id, { url: "about:blank" });
      throw new Error("The page redirected to a site the user has blocked; the tab was cleared.");
    }
    return pageInfo(tab.id);
  },

  async snapshot(p, s) {
    const tab = await resolveTab(p, s);
    const outline = await page(tab.id, "snapshot", [p.mode || "full", p.maxChars || 30_000]);
    return { ...(await pageInfo(tab.id)), outline };
  },

  async click(p, s) {
    const tab = await resolveTab(p, s);
    const loc = await page(tab.id, "locate", [p.ref]);
    const button = p.button || "left";
    const clicks = p.double ? 2 : 1;
    try {
      await cdp(tab.id, "Input.dispatchMouseEvent", { type: "mouseMoved", x: loc.x, y: loc.y });
      for (let i = 1; i <= clicks; i++) {
        await cdp(tab.id, "Input.dispatchMouseEvent", { type: "mousePressed", x: loc.x, y: loc.y, button, clickCount: i });
        await cdp(tab.id, "Input.dispatchMouseEvent", { type: "mouseReleased", x: loc.x, y: loc.y, button, clickCount: i });
      }
    } catch (e) {
      if (button !== "left" || clicks !== 1) throw e;
      await page(tab.id, "domClick", [p.ref]); // Fallback when the debugger cannot attach.
    }
    await settle(tab.id);
    return pageInfo(tab.id, loc.warning);
  },

  async type(p, s) {
    const tab = await resolveTab(p, s);
    const { hadValue } = await page(tab.id, "focusForTyping", [p.ref ?? null, p.clear !== false]);
    await guardPassword(tab.id);
    if (p.text) await cdp(tab.id, "Input.insertText", { text: p.text });
    else if (p.clear !== false && hadValue) await pressKey(tab.id, "Backspace");
    if (p.submit) {
      await pressKey(tab.id, "Enter");
      await settle(tab.id);
    }
    return pageInfo(tab.id);
  },

  async pressKey(p, s) {
    const tab = await resolveTab(p, s);
    if ([...p.key].length === 1 || /^Shift\+.$/i.test(p.key)) await guardPassword(tab.id);
    await pressKey(tab.id, p.key);
    await settle(tab.id);
    return pageInfo(tab.id);
  },

  async scroll(p, s) {
    const tab = await resolveTab(p, s);
    const position = await page(tab.id, "scroll", [p.ref ?? null, p.direction || "down", p.amount ?? 0.8]);
    await sleep(150);
    return { ...(await pageInfo(tab.id)), position };
  },

  async screenshot(p, s) {
    const tab = await resolveTab(p, s);
    // Background tabs do not paint, so bring the tab to the front of its window first.
    if (!tab.active) {
      await chrome.tabs.update(tab.id, { active: true });
      await sleep(300);
    }
    let shot;
    if (p.fullPage) {
      const m = await cdp(tab.id, "Page.getLayoutMetrics");
      const size = m.cssContentSize || m.contentSize;
      shot = await cdp(tab.id, "Page.captureScreenshot", {
        format: "jpeg",
        quality: 75,
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: Math.min(size.width, 4000), height: Math.min(size.height, 16_000), scale: 1 },
      });
      return { ...(await pageInfo(tab.id)), data: shot.data, mimeType: "image/jpeg" };
    }
    shot = await cdp(tab.id, "Page.captureScreenshot", { format: "png" });
    return { ...(await pageInfo(tab.id)), data: shot.data, mimeType: "image/png" };
  },

  async getText(p, s) {
    const tab = await resolveTab(p, s);
    const text = await page(tab.id, "getText", [p.maxChars || 50_000]);
    return { ...(await pageInfo(tab.id)), text };
  },

  async waitFor(p, s) {
    const tab = await resolveTab(p, s);
    const ms = (p.timeoutSeconds ?? 10) * 1000;
    if (p.text) await page(tab.id, "waitFor", [p.text, Boolean(p.gone), ms]);
    else await sleep(ms);
    return pageInfo(tab.id);
  },

  async evaluate(p, s) {
    if (!s.allowEvaluate) {
      throw new Error("Running JavaScript is turned off. The user can allow it in the tabtether popup.");
    }
    const tab = await resolveTab(p, s);
    const r = await cdp(tab.id, "Runtime.evaluate", {
      expression: p.expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
    }
    let value = r.result.value === undefined ? String(r.result.description ?? "undefined") : JSON.stringify(r.result.value, null, 2);
    if (value.length > 50_000) value = value.slice(0, 50_000) + "\n… truncated";
    return { ...(await pageInfo(tab.id)), value };
  },
};

async function handle(sock, { id, method, params = {} }) {
  let reply;
  try {
    const s = await settings();
    if (s.paused) throw new Error("The user has paused the agent in the tabtether extension.");
    const fn = METHODS[method];
    if (!fn) throw new Error(`Unknown method ${method}. Update the extension or the server.`);
    reply = { id, result: await fn(params, s) };
    logActivity({ method, client: params.session?.client, detail: summarize(method, params), ok: true });
  } catch (e) {
    const error = String((e && e.message) || e);
    reply = { id, error };
    logActivity({ method, client: params.session?.client, detail: summarize(method, params), ok: false, error });
  }
  if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(reply));
}

// ---------- popup ----------

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg.type === "share") {
      const tab = await chrome.tabs.get(msg.tabId);
      await addAgentTab(tab, { id: "", client: "you" });
      // Sharing a tab is consent for its site, until Chrome closes.
      const site = siteOf(tab.url || "");
      if (site) await approveSite(site, false);
    } else if (msg.type === "unshare") {
      await removeAgentTab(msg.tabId, true);
    } else if (msg.type === "reconnect") {
      reconnect();
    } else if (msg.type === "site-decision") {
      const req = siteRequests.get(msg.id);
      if (req && ["once", "always", "deny"].includes(msg.decision)) await req.finish(msg.decision);
    } else if (msg.type === "site-pending") {
      // The question window pings while open, which also keeps this service worker awake.
      sendResponse({ ok: siteRequests.has(msg.id) });
      return;
    }
    sendResponse({ ok: true });
  })().catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
  return true;
});
