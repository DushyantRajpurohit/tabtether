// tabtether service worker: connects to the local MCP server and carries out its commands
// in tabs the agent is allowed to use (tabs it opened, or tabs the user shared).

const DEFAULTS = {
  token: "",
  port: 47821,
  allowEvaluate: false,
  paused: false,
  blockedSites: [],
  askNewSites: true, // agents need the user's OK before they read or act on a site for the first time
  askSensitive: true, // and before actions that pay, buy, send, post or delete, even on allowed sites
  allowedSites: [], // sites every agent may use without asking (kept from before per-agent grants; editable)
  agentSites: {}, // agent name -> sites the user chose "Always allow" for, for that agent only
};
const ASK_TIMEOUT_MS = 60_000;
// An agent that acts in a tab holds it until it hands it off, or until it has done nothing there for this long.
const LEASE_MS = 60_000;
// A tab handed to a named agent is kept for that agent this long; after that anyone may take it.
const RESERVE_MS = 10 * 60_000;
const PROTOCOL_VERSION = 2;
// Chrome shows its "is debugging this browser" bar while the extension is attached to any tab.
// Detach when an agent has been quiet this long, so the bar shows only while agents act.
const DETACH_IDLE_MS = 20_000;

let ws = null;
let retryDelay = 1000;
let retryTimer = null;
const attached = new Set();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function settings() {
  return { ...DEFAULTS, ...(await chrome.storage.local.get(Object.keys(DEFAULTS))) };
}

async function session() {
  const s = await chrome.storage.session.get(["agentTabs", "currentTabs", "groupIds", "tabOwners", "tabLocks", "handoffs"]);
  return {
    agentTabs: s.agentTabs || [],
    currentTabs: s.currentTabs || {}, // agent session id -> the tab it used last
    groupIds: s.groupIds || {},
    tabOwners: s.tabOwners || {}, // tab id -> agent that opened it, or "you" if shared
    tabLocks: s.tabLocks || {}, // tab id -> { sid, client, until }: the agent acting in it
    handoffs: s.handoffs || {}, // tab id -> { from, fromSid, toSid, toClient, note, at, until }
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
    if (changes.paused.newValue) for (const req of questions.values()) req.finish("deny");
  }
});

// The server keeps one browser. When a second browser (another Chrome profile, or Brave next to
// Chrome) connects, the server closes the older one with 4002. That browser must then stay off until
// the user asks for it again; reconnecting on its own would knock the other one off, and the two would
// take turns forever, each seeing the agent only part of the time.
const KEEPALIVE_MS = 20_000;
let keepaliveTimer = null;
let connectAttempt = 0;

async function connect() {
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;
  clearTimeout(retryTimer);
  // Browser start calls this several times at once. Only the latest call may open a socket: a second
  // one from this same browser would make the server close the first as if another browser took over.
  const attempt = ++connectAttempt;
  const { replaced } = await chrome.storage.session.get("replaced");
  const s = await settings();
  if (replaced || attempt !== connectAttempt) return;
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
      scheduleLockCleanup();
      return;
    }
    if (msg.type === "welcome") {
      retryDelay = 1000;
      // Traffic on the socket keeps the service worker alive; without it the browser stops an idle
      // worker after about 30 seconds and the connection drops until the next alarm. The server
      // ignores messages without an id.
      clearInterval(keepaliveTimer);
      keepaliveTimer = setInterval(() => {
        if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type: "ping" }));
      }, KEEPALIVE_MS);
      setStatus("connected");
      return;
    }
    if (typeof msg.id === "number") handle(sock, msg);
  };
  sock.onclose = (ev) => {
    if (ws !== sock) return; // a newer socket has taken its place
    ws = null;
    clearInterval(keepaliveTimer);
    chrome.storage.session.set({ sessions: [] });
    if (ev.code === 4001) {
      setStatus("bad-token", "The server rejected the token. Paste the output of `npx tabtether token`.");
      return; // Do not hammer the server with a token it rejects.
    }
    if (ev.code === 4002) {
      chrome.storage.session.set({ replaced: true });
      setStatus("replaced", "Your agent is connected to another browser.");
      return;
    }
    setStatus("disconnected", "");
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

async function reconnect() {
  retryDelay = 1000;
  await chrome.storage.session.set({ replaced: false });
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
  if (Array.isArray(p.files)) return p.files.map((f) => f.name).join(", ");
  if (p.url) return p.url;
  if (p.action) return p.action;
  if (p.to || p.note) return [p.to && `to ${p.to}`, p.note && JSON.stringify(p.note.slice(0, 40))].filter(Boolean).join(" ");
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

// A grant belongs to whoever it was given to, so a tab handed to another agent does not carry it over:
//   "Always allow"         -> that agent (by name), kept across restarts     (local agentSites)
//   "Allow for this session" -> that one agent session, until it exits        (session sessionSites)
//   sharing a tab yourself -> every agent, until Chrome closes                (session approvedSites)
// plus the "every agent" list in settings (local allowedSites).
const addSite = (list = [], site) => (list.includes(site) ? list : [...list, site]);

async function approveSite(site, how, who) {
  if (how === "always" && who?.client) {
    const { agentSites = {} } = await chrome.storage.local.get("agentSites");
    agentSites[who.client] = addSite(agentSites[who.client], site);
    await chrome.storage.local.set({ agentSites });
  } else if (how === "session" && who?.id) {
    const { sessionSites = {} } = await chrome.storage.session.get("sessionSites");
    sessionSites[who.id] = addSite(sessionSites[who.id], site);
    await chrome.storage.session.set({ sessionSites });
  } else {
    const { approvedSites = [] } = await chrome.storage.session.get("approvedSites");
    await chrome.storage.session.set({ approvedSites: addSite(approvedSites, site) });
  }
}

async function siteApproved(url, s, who) {
  if (hostBlocked(url, s.allowedSites)) return true;
  if (who?.client && hostBlocked(url, s.agentSites?.[who.client] || [])) return true;
  const { approvedSites = [], sessionSites = {} } = await chrome.storage.session.get(["approvedSites", "sessionSites"]);
  if (hostBlocked(url, approvedSites)) return true;
  return Boolean(who?.id) && hostBlocked(url, sessionSites[who.id] || []);
}

// Open questions to the user, each in its own small window: may this agent use a site
// (kind "site"), may it take this sensitive action ("action"), may it upload these files ("upload").
const questions = new Map(); // request id -> pending question

// Waits until the user allows the site for this agent, or throws. Calls from one session for the
// same site share one question; another agent gets its own.
async function ensureSiteAllowed(url, s, who) {
  if (!s.askNewSites) return;
  const site = siteOf(url);
  if (!site || (await siteApproved(url, s, who))) return;
  let req = [...questions.values()].find((r) => r.kind === "site" && r.site === site && r.sid === (who?.id || ""));
  if (!req) req = await askUser({ kind: "site", site, client: who?.client || "An agent", sid: who?.id || "" });
  const decision = await req.promise;
  if (decision === "deny") throw new Error(`The user did not allow the agent on ${site}.`);
  if (decision === "timeout") {
    throw new Error(`tabtether asked the user whether the agent may use ${site} and got no answer within ${ASK_TIMEOUT_MS / 1000}s. Ask the user to allow it, then try again.`);
  }
}

// Asks the user about one action (a sensitive click, an upload). Resolves if allowed, else throws.
async function confirmAction({ kind, site, client, what, detail }) {
  const req = await askUser({ kind, site: site || "this page", client: client || "An agent", what, detail });
  const decision = await req.promise;
  const doing = kind === "upload" ? "upload those files" : what;
  if (decision === "deny") throw new Error(`The user did not allow the agent to ${doing}. Do not try another way to do it; ask the user.`);
  if (decision === "timeout") {
    throw new Error(`tabtether asked the user whether the agent may ${doing} and got no answer within ${ASK_TIMEOUT_MS / 1000}s. Ask the user, then try again.`);
  }
}

const DECISION_WORDS = { once: "allowed", always: "always allowed", deny: "not allowed", timeout: "no answer" };

async function askUser({ kind, site, client, sid = "", what = "", detail = "" }) {
  const id = crypto.randomUUID();
  let resolve;
  const req = { id, kind, site, client, sid, windowId: null, promise: new Promise((r) => (resolve = r)) };
  req.finish = async (decision) => {
    if (!questions.has(id)) return;
    questions.delete(id);
    clearTimeout(req.timer);
    const allowed = decision === "once" || (decision === "always" && kind === "site");
    if (kind === "site" && allowed) await approveSite(site, decision === "always" ? "always" : "session", { id: sid, client });
    const about = kind === "site" ? site : `${what} on ${site}`;
    await logActivity({ method: kind === "site" ? "site" : "asked", client, detail: `${about}: ${DECISION_WORDS[decision] || decision}`, ok: allowed });
    resolve(allowed ? "allow" : decision === "always" ? "deny" : decision);
    if (req.windowId != null) chrome.windows.remove(req.windowId).catch(() => {});
  };
  questions.set(id, req);
  req.timer = setTimeout(() => req.finish("timeout"), ASK_TIMEOUT_MS);

  const width = 380;
  const height = kind === "site" ? 360 : 400;
  const at = await chrome.windows.getLastFocused().catch(() => null);
  const url = chrome.runtime.getURL(`prompt.html?${new URLSearchParams({ id, kind, site, client, what, detail, seconds: String(ASK_TIMEOUT_MS / 1000) })}`);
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
  for (const req of questions.values()) if (req.windowId === windowId) req.finish("deny");
});

async function addAgentTab(tab, owner) {
  await mutate(async (s) => {
    if (!s.agentTabs.includes(tab.id)) s.agentTabs.push(tab.id);
    if (owner.id) {
      s.currentTabs[owner.id] = tab.id;
      s.tabLocks[tab.id] = { sid: owner.id, client: owner.client, until: Date.now() + LEASE_MS };
    }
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
    delete s.tabLocks[tabId];
    delete s.handoffs[tabId];
  });
  detach(tabId);
  choosers.delete(tabId);
  if (ungroup) chrome.tabs.ungroup(tabId).catch(() => {});
}

chrome.tabs.onRemoved.addListener((tabId) => removeAgentTab(tabId, false));

// ---------- one agent acts in a tab at a time ----------

function busyError(tabId, lock, now) {
  const secs = Math.max(1, Math.ceil((lock.until - now) / 1000));
  return new Error(
    `Tab ${tabId} is in use by ${lock.client} (session ${lock.sid}). You can still read it, but not act in it ` +
      `until ${lock.client} hands it off with browser_handoff, or after ${secs}s without activity from them. ` +
      `Wait and try again, or open your own tab.`,
  );
}

const isTarget = (h, who) => who && h.toSid === who.id;

// Takes the tab for the agent about to act in it. Returns the handoff note, if another agent left one.
async function claimTab(tabId, who) {
  if (!who?.id) return undefined;
  let note;
  await mutate(async (s) => {
    const now = Date.now();
    const lock = s.tabLocks[tabId];
    if (lock && lock.sid !== who.id && lock.until > now) throw busyError(tabId, lock, now);
    const h = s.handoffs[tabId];
    if (h) {
      if (h.toSid && h.until > now && !isTarget(h, who)) {
        throw new Error(`Tab ${tabId} was handed to ${h.toClient} (session ${h.toSid}) by ${h.from}. Only they can act in it for now; you can still read it.`);
      }
      if (h.fromSid !== who.id) note = `${h.from} handed this tab to you${h.note ? `: "${h.note}"` : "."}`;
      delete s.handoffs[tabId];
    }
    s.tabLocks[tabId] = { sid: who.id, client: who.client, until: now + LEASE_MS };
  });
  return note;
}

// Locks and reservations of agents that have exited are dropped. Wait a few seconds first:
// when the hub changes, agents reconnect one by one and the list is briefly incomplete.
let lockCleanupTimer = null;
function scheduleLockCleanup() {
  clearTimeout(lockCleanupTimer);
  lockCleanupTimer = setTimeout(async () => {
    const { sessions = [], status } = await chrome.storage.session.get(["sessions", "status"]);
    if (status !== "connected") return;
    const live = new Set(sessions.map((x) => x.id));
    await mutate(async (s) => {
      for (const [id, lock] of Object.entries(s.tabLocks)) if (!live.has(lock.sid)) delete s.tabLocks[id];
      for (const h of Object.values(s.handoffs)) {
        if (h.toSid && !live.has(h.toSid)) h.toSid = h.toClient = null;
      }
    });
    // "Allow for this session" ends with the session.
    const { sessionSites = {} } = await chrome.storage.session.get("sessionSites");
    const kept = Object.fromEntries(Object.entries(sessionSites).filter(([sid]) => live.has(sid)));
    if (Object.keys(kept).length !== Object.keys(sessionSites).length) await chrome.storage.session.set({ sessionSites: kept });
  }, 5_000);
}

async function resolveTab(p, s, { askSite = true, act = false } = {}) {
  const sid = p.session?.id;
  const { agentTabs, currentTabs } = await session();
  const tabId = p.tabId ?? currentTabs[sid];
  if (tabId == null) {
    throw new Error(
      agentTabs.length
        ? "You have no current tab (it was closed or handed off). Pass a tabId from browser_tabs, or use browser_open."
        : "No agent tab yet. Use browser_open first.",
    );
  }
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
  if (askSite) await ensureSiteAllowed(tab.url || tab.pendingUrl || "", s, p.session);
  if (act) {
    const note = await claimTab(tabId, p.session);
    if (note) p.__note = note;
    lastAct = { tabId, client: p.session?.client || "agent", at: Date.now() };
  }
  await mutate(async (st) => {
    if (sid) st.currentTabs[sid] = tabId;
    // Reading keeps the agent's hold on a tab it is using.
    const lock = st.tabLocks[tabId];
    if (lock && lock.sid === sid && lock.until > Date.now()) lock.until = Date.now() + LEASE_MS;
  });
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

// Polls until check() is true or the time is up. Never throws: callers report the page as it is.
async function waitUntil(check, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // A check that throws (say, the tab was closed) ends the wait.
    if (await check().catch(() => true)) return true;
    await sleep(100);
  }
  return false;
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

const detachTimers = new Map(); // tab id -> timer that detaches once the agent is quiet
let detachIdleMs = DETACH_IDLE_MS; // the e2e test shortens this through storage
chrome.storage.local.get("detachIdleMs").then((v) => { if (v.detachIdleMs) detachIdleMs = v.detachIdleMs; });
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && "detachIdleMs" in changes) detachIdleMs = changes.detachIdleMs.newValue || DETACH_IDLE_MS;
});
const choosers = new Map(); // tab id -> { backendNodeId, multiple, at }: a file chooser the page opened
const pendingDownloads = new Map(); // download url -> { tabId, at }, from Page.downloadWillBegin

async function attach(tabId) {
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (e) {
    if (!/already attached/i.test(String(e.message))) {
      throw new Error(`Could not attach to tab ${tabId}: ${e.message}`);
    }
  }
  attached.add(tabId);
  // File choosers become events instead of native dialogs (which would hang the agent), and
  // downloads report which tab started them.
  await chrome.debugger.sendCommand({ tabId }, "Page.enable").catch(() => {});
  await chrome.debugger.sendCommand({ tabId }, "Page.setInterceptFileChooserDialog", { enabled: true }).catch(() => {});
}

async function cdp(tabId, method, params = {}) {
  if (!attached.has(tabId)) await attach(tabId);
  clearTimeout(detachTimers.get(tabId));
  detachTimers.set(tabId, setTimeout(() => detach(tabId), detachIdleMs));
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

function detach(tabId) {
  clearTimeout(detachTimers.get(tabId));
  detachTimers.delete(tabId);
  if (!attached.has(tabId)) return;
  attached.delete(tabId);
  chrome.debugger.detach({ tabId }).catch(() => {});
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (method === "Page.fileChooserOpened" && params.backendNodeId) {
    choosers.set(source.tabId, { backendNodeId: params.backendNodeId, multiple: params.mode === "selectMultiple", at: Date.now() });
  } else if (method === "Page.downloadWillBegin") {
    pendingDownloads.set(params.url, { tabId: source.tabId, at: Date.now() });
  }
});

chrome.debugger.onDetach.addListener(async (source, reason) => {
  attached.delete(source.tabId);
  clearTimeout(detachTimers.get(source.tabId));
  detachTimers.delete(source.tabId);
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

// ---------- downloads started in agent tabs ----------

let lastAct = null; // { tabId, client, at }: the agent action most recently started

// A download belongs to an agent tab if DevTools saw that tab start it, or if it began right after
// an agent acted in a tab (downloads started before the debugger attached). The user's own
// downloads are never listed to agents.
chrome.downloads.onCreated.addListener(async (item) => {
  const now = Date.now();
  let tabId = null;
  const seen = pendingDownloads.get(item.url) || pendingDownloads.get(item.finalUrl);
  if (seen && now - seen.at < 30_000) tabId = seen.tabId;
  else if (lastAct && now - lastAct.at < 10_000) tabId = lastAct.tabId;
  pendingDownloads.delete(item.url);
  if (tabId == null) return;
  const { agentTabs, tabLocks, tabOwners } = await session();
  if (!agentTabs.includes(tabId)) return;
  const client = tabLocks[tabId]?.client || (lastAct?.tabId === tabId ? lastAct.client : tabOwners[tabId]) || "agent";
  const { downloads = [] } = await chrome.storage.session.get("downloads");
  downloads.unshift({ id: item.id, tabId, client, at: now });
  await chrome.storage.session.set({ downloads: downloads.slice(0, 30) });
  await logActivity({ method: "download", client, detail: item.finalUrl || item.url, ok: true });
});

async function agentDownloads(since = 0, tabId) {
  const { downloads = [] } = await chrome.storage.session.get("downloads");
  const out = [];
  for (const d of downloads) {
    if (d.at < since || (tabId != null && d.tabId !== tabId)) continue;
    const [item] = await chrome.downloads.search({ id: d.id });
    if (!item) continue;
    out.push({
      id: item.id,
      tabId: d.tabId,
      client: d.client,
      url: item.finalUrl || item.url,
      file: item.filename || "",
      state: item.state, // in_progress, interrupted, complete
      error: item.error || "",
      bytes: item.bytesReceived,
      total: item.totalBytes,
      danger: item.danger && item.danger !== "safe" && item.danger !== "accepted" ? item.danger : "",
      startedAt: item.startTime,
    });
  }
  return out;
}

// After a click or key press: what it started that the agent should know about.
async function sideEffects(tabId, since) {
  const notes = [];
  const chooser = choosers.get(tabId);
  if (chooser && chooser.at >= since) {
    notes.push("A file chooser opened. Use browser_upload without a ref to choose the files (the user is asked first), or press Escape to cancel.");
  }
  await sleep(300);
  for (const d of await agentDownloads(since, tabId)) {
    const name = d.file ? d.file.split(/[\\/]/).pop() : d.url;
    notes.push(`Started a download: ${name} (${d.state.replace("_", " ")}). browser_downloads shows its progress and where it was saved.`);
  }
  return notes.join("\n");
}

// ---------- asking before sensitive actions ----------

async function confirmIfSensitive(tab, info, p, s) {
  if (!info || !s.askSensitive) return;
  await confirmAction({ kind: "action", site: siteOf(tab.url || "") || "this page", client: p.session?.client, what: info.what, detail: info.reason });
}

// ---------- commands from the server ----------

const METHODS = {
  async "tabs.list"(p) {
    const { agentTabs, currentTabs, tabOwners, tabLocks, handoffs } = await session();
    const sid = p.session?.id;
    const currentTab = currentTabs[sid];
    const now = Date.now();
    const out = [];
    for (const id of agentTabs) {
      const t = await chrome.tabs.get(id).catch(() => null);
      if (!t) continue;
      const lock = tabLocks[id] && tabLocks[id].until > now ? tabLocks[id] : null;
      const h = handoffs[id];
      out.push({
        tabId: id,
        title: t.title || "",
        url: t.url || t.pendingUrl || "",
        current: id === currentTab,
        owner: tabOwners[id] || "",
        heldBy: lock ? { client: lock.client, sid: lock.sid, mine: lock.sid === sid, secondsLeft: Math.ceil((lock.until - now) / 1000) } : null,
        handoff: h
          ? { from: h.from, note: h.note || "", to: h.toSid && h.until > now ? h.toClient : null, toYou: Boolean(h.toSid && h.until > now && h.toSid === sid) }
          : null,
      });
    }
    return out;
  },

  async "sessions.list"(p) {
    const { sessions = [] } = await chrome.storage.session.get("sessions");
    return { you: p.session || null, sessions };
  },

  async "tabs.handoff"(p, s) {
    const tab = await resolveTab(p, s, { askSite: false });
    const who = p.session || { id: "", client: "agent" };
    let target = null;
    if (p.to) {
      const { sessions = [] } = await chrome.storage.session.get("sessions");
      const want = String(p.to).trim().toLowerCase();
      const byId = sessions.filter((x) => x.id.toLowerCase() === want);
      const matches = byId.length ? byId : sessions.filter((x) => x.client.toLowerCase() === want);
      const others = matches.filter((x) => x.id !== who.id);
      const list = sessions.map((x) => `${x.client} (${x.id})`).join(", ") || "none";
      if (others.length === 0) {
        throw new Error(matches.length ? "You cannot hand a tab to yourself." : `No connected agent called "${p.to}". Connected agents: ${list}.`);
      }
      if (others.length > 1) {
        throw new Error(`Several agents are called "${p.to}". Give a session id instead: ${others.map((x) => x.id).join(", ")}.`);
      }
      target = others[0];
    }
    await mutate(async (st) => {
      const now = Date.now();
      const lock = st.tabLocks[tab.id];
      if (lock && lock.sid !== who.id && lock.until > now) throw busyError(tab.id, lock, now);
      delete st.tabLocks[tab.id];
      if (st.currentTabs[who.id] === tab.id) delete st.currentTabs[who.id];
      st.handoffs[tab.id] = {
        from: who.client,
        fromSid: who.id,
        toSid: target ? target.id : null,
        toClient: target ? target.client : null,
        note: p.note ? String(p.note).slice(0, 1000) : "",
        at: now,
        until: now + RESERVE_MS,
      };
    });
    return { ...(await pageInfo(tab.id)), to: target ? `${target.client} (${target.id})` : null };
  },

  async "tabs.open"(p, s) {
    checkUrl(p.url, s);
    await ensureSiteAllowed(p.url, s, p.session);
    const tab = await chrome.tabs.create({ url: "about:blank", active: true });
    await addAgentTab(tab, p.session || { id: "", client: "agent" });
    // Let the blank page finish first: its own "loading"/"complete" events would otherwise
    // be taken for the real page's, and the call would return while the tab is still blank.
    await waitUntil(async () => (await chrome.tabs.get(tab.id)).status === "complete", 2_000);
    await navigateAndWait(tab.id, () => chrome.tabs.update(tab.id, { url: p.url }));
    // Slow servers can take longer than navigateAndWait's 3 s to start loading.
    await waitUntil(async () => {
      const t = await chrome.tabs.get(tab.id);
      return t.url !== "about:blank" && t.status === "complete";
    }, 30_000);
    return pageInfo(tab.id);
  },

  async "tabs.close"(p, s) {
    const tab = await resolveTab(p, s, { askSite: false, act: true });
    await removeAgentTab(tab.id, false);
    await chrome.tabs.remove(tab.id);
    return {};
  },

  async navigate(p, s) {
    // Leaving a site needs no approval; reading the next one does (resolveTab asks on the next call).
    const tab = await resolveTab(p, s, { askSite: false, act: true });
    if (p.url) {
      checkUrl(p.url, s);
      await ensureSiteAllowed(p.url, s, p.session);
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
    const tab = await resolveTab(p, s, { act: true });
    const info = await page(tab.id, "clickInfo", [p.ref]);
    if (info.fileInput) {
      throw new Error(`${p.ref} is a file input. Use browser_upload with ref ${p.ref} to choose files; the user is asked first.`);
    }
    await confirmIfSensitive(tab, info.sensitive, p, s);
    const since = Date.now();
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
    const effects = await sideEffects(tab.id, since);
    return pageInfo(tab.id, [loc.warning, effects].filter(Boolean).join("\n"));
  },

  async type(p, s) {
    const tab = await resolveTab(p, s, { act: true });
    const { hadValue } = await page(tab.id, "focusForTyping", [p.ref ?? null, p.clear !== false]);
    await guardPassword(tab.id);
    if (p.text) await cdp(tab.id, "Input.insertText", { text: p.text });
    else if (p.clear !== false && hadValue) await pressKey(tab.id, "Backspace");
    if (p.submit) {
      await confirmIfSensitive(tab, await page(tab.id, "enterInfo"), p, s);
      const since = Date.now();
      await pressKey(tab.id, "Enter");
      await settle(tab.id);
      return pageInfo(tab.id, await sideEffects(tab.id, since));
    }
    return pageInfo(tab.id);
  },

  async pressKey(p, s) {
    const tab = await resolveTab(p, s, { act: true });
    if ([...p.key].length === 1 || /^Shift\+.$/i.test(p.key)) await guardPassword(tab.id);
    if (/(^|\+)(Enter|Space| )$/i.test(p.key)) await confirmIfSensitive(tab, await page(tab.id, "enterInfo", [p.key]), p, s);
    const since = Date.now();
    await pressKey(tab.id, p.key);
    await settle(tab.id);
    return pageInfo(tab.id, await sideEffects(tab.id, since));
  },

  async upload(p, s) {
    const tab = await resolveTab(p, s, { act: true });
    const files = Array.isArray(p.files) ? p.files : [];
    if (!files.length) throw new Error("Give at least one file.");
    let target;
    if (p.ref) {
      const input = await page(tab.id, "fileInputFor", [p.ref]);
      target = { multiple: input.multiple, mark: input.mark };
    } else {
      const c = choosers.get(tab.id);
      if (!c || Date.now() - c.at > 5 * 60_000) {
        throw new Error("No file chooser is open in this tab. Give the ref of the file input (or the button next to it) from browser_snapshot.");
      }
      target = { multiple: c.multiple, backendNodeId: c.backendNodeId };
    }
    if (files.length > 1 && !target.multiple) throw new Error("This file input takes one file. Upload one at a time.");
    const names = files.map((f) => `${f.name} (${f.size < 1024 ? f.size + " B" : Math.round(f.size / 1024) + " KB"})`);
    // Uploads always ask, whatever the settings: a file sent to a site cannot be taken back.
    await confirmAction({
      kind: "upload",
      site: siteOf(tab.url || "") || "this page",
      client: p.session?.client,
      what: `upload ${files.length === 1 ? "a file" : files.length + " files"}`,
      detail: names.join("\n"),
    });
    let nodeId;
    try {
      if (target.mark) {
        await cdp(tab.id, "DOM.getDocument", { depth: -1, pierce: true });
        const search = await cdp(tab.id, "DOM.performSearch", { query: `[data-tabtether-upload="${target.mark}"]`, includeUserAgentShadowDOM: false });
        const found = search.resultCount
          ? await cdp(tab.id, "DOM.getSearchResults", { searchId: search.searchId, fromIndex: 0, toIndex: 1 })
          : { nodeIds: [] };
        await cdp(tab.id, "DOM.discardSearchResults", { searchId: search.searchId }).catch(() => {});
        nodeId = found.nodeIds[0];
        if (!nodeId) throw new Error("The file input left the page. Take a new browser_snapshot.");
        await cdp(tab.id, "DOM.setFileInputFiles", { files: files.map((f) => f.path), nodeId });
      } else {
        await cdp(tab.id, "DOM.setFileInputFiles", { files: files.map((f) => f.path), backendNodeId: target.backendNodeId });
        choosers.delete(tab.id);
      }
    } finally {
      if (target.mark) await page(tab.id, "unmarkUpload", [target.mark]).catch(() => {});
    }
    await settle(tab.id);
    return { ...(await pageInfo(tab.id)), count: files.length };
  },

  async downloads(p, s) {
    if (p.tabId != null) await resolveTab(p, s, { askSite: false });
    const waitMs = Math.min(Math.max(Number(p.waitSeconds) || 0, 0), 60) * 1000;
    if (waitMs) {
      await waitUntil(async () => (await agentDownloads(0, p.tabId)).every((d) => d.state !== "in_progress"), waitMs);
    }
    return { downloads: await agentDownloads(0, p.tabId) };
  },

  async scroll(p, s) {
    const tab = await resolveTab(p, s, { act: true });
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
    const tab = await resolveTab(p, s, { act: true });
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
    const result = await fn(params, s);
    // A note left by the agent that handed this tab over rides along with the first action.
    if (params.__note && result && typeof result === "object") {
      result.note = [result.note, params.__note].filter(Boolean).join("\n");
    }
    reply = { id, result };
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
      // Sharing a tab is consent for its site, for every agent, until Chrome closes.
      const site = siteOf(tab.url || "");
      if (site) await approveSite(site, "shared");
      // Sharing a tab here means the user wants the agent in this browser.
      if ((await chrome.storage.session.get("replaced")).replaced) await reconnect();
    } else if (msg.type === "unshare") {
      await removeAgentTab(msg.tabId, true);
    } else if (msg.type === "reconnect") {
      await reconnect();
    } else if (msg.type === "site-decision") {
      const req = questions.get(msg.id);
      if (req && ["once", "always", "deny"].includes(msg.decision)) await req.finish(msg.decision);
    } else if (msg.type === "site-pending") {
      // The question window pings while open, which also keeps this service worker awake.
      sendResponse({ ok: questions.has(msg.id) });
      return;
    }
    sendResponse({ ok: true });
  })().catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
  return true;
});
