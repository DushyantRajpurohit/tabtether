const $ = (id) => document.getElementById(id);

const STATUS_TEXT = {
  connected: "Connected",
  disconnected: "Waiting for agent",
  "needs-token": "Needs token",
  "bad-token": "Wrong token",
  replaced: "Other browser",
  paused: "Paused",
};

let activeTab = null;

// The agent acting in a tab right now, if any.
function heldBy(locks, tabId) {
  const lock = locks && locks[tabId];
  return lock && lock.until > Date.now() ? lock.client : "";
}

async function render() {
  const local = await chrome.storage.local.get(["token", "port", "paused", "allowEvaluate", "blockedSites", "askNewSites", "askSensitive", "allowedSites", "agentSites"]);
  const sess = await chrome.storage.session.get(["status", "statusDetail", "agentTabs", "activity", "sessions", "tabLocks"]);
  const status = sess.status || (local.token ? "disconnected" : "needs-token");
  // Pausing is the user's stop button, so once paused that is what the pill shows.
  const shown = local.paused && (status === "connected" || status === "disconnected") ? "paused" : status;

  const pill = $("status");
  pill.textContent = STATUS_TEXT[shown] || shown;
  pill.className = "pill " + shown;
  const agents = [...new Set((sess.sessions || []).map((x) => x.client))];
  const detail =
    sess.statusDetail ||
    (shown === "paused"
      ? "Every agent action is refused."
      : status === "disconnected"
        ? "Connects when an agent session starts."
        : status === "connected" && agents.length
          ? `${agents.length === 1 ? "Agent" : `${agents.length} agents`}: ${agents.join(", ")}`
          : "");
  $("statusDetail").textContent = detail;
  $("statusDetail").hidden = !detail;
  $("pairing").hidden = !(status === "needs-token" || status === "bad-token");
  $("takeOverRow").hidden = status !== "replaced";

  $("paused").checked = Boolean(local.paused);
  $("allowEvaluate").checked = Boolean(local.allowEvaluate);
  $("askNewSites").checked = local.askNewSites !== false;
  $("askSensitive").checked = local.askSensitive !== false;
  for (const key of ["blockedSites", "allowedSites"]) {
    if (document.activeElement !== $(key)) $(key).value = (local[key] || []).join("\n");
  }
  if (document.activeElement !== $("agentSites")) {
    $("agentSites").value = Object.entries(local.agentSites || {})
      .filter(([, sites]) => sites.length)
      .map(([agent, sites]) => `${agent}: ${sites.join(" ")}`)
      .join("\n");
  }
  if (document.activeElement !== $("port")) $("port").value = local.port || 47821;

  const shared = activeTab && (sess.agentTabs || []).includes(activeTab.id);
  const scriptable = activeTab && /^https?:/.test(activeTab.url || "");
  let host = "This page";
  try {
    host = new URL(activeTab.url).hostname || host;
  } catch {
    // chrome:// and other internal pages keep the generic label
  }
  $("tabHost").textContent = scriptable ? host : "This page";
  $("tabState").textContent = !scriptable
    ? "Agents can't use browser pages."
    : shared
      ? heldBy(sess.tabLocks, activeTab.id)
        ? `${heldBy(sess.tabLocks, activeTab.id)} is using this tab.`
        : "The agent can use this tab."
      : "The agent cannot see this tab.";
  $("shareTab").textContent = shared ? "Stop sharing" : "Share with agent";
  $("shareTab").disabled = !scriptable;
  $("shareTab").dataset.shared = shared ? "1" : "";

  const list = $("activity");
  list.replaceChildren();
  const items = sess.activity || [];
  if (items.length === 0) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "Nothing yet.";
    list.append(li);
  }
  for (const a of items.slice(0, 20)) {
    const li = document.createElement("li");
    if (!a.ok) li.className = "failed";
    const time = document.createElement("time");
    time.textContent = new Date(a.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const what = document.createElement("span");
    what.className = "what";
    what.textContent = `${a.client ? a.client + " · " : ""}${a.method} ${a.detail || ""}`.trim();
    what.title = a.error ? `${what.textContent}\n${a.error}` : what.textContent;
    li.append(time, what);
    list.append(li);
  }
}

$("takeOver").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "reconnect" });
  render();
});

$("saveToken").addEventListener("click", async () => {
  const token = $("token").value.trim();
  if (!token) return;
  await chrome.storage.local.set({ token });
  $("token").value = "";
});
$("token").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("saveToken").click();
});
$("changeToken").addEventListener("click", async () => {
  await chrome.storage.session.set({ status: "needs-token", statusDetail: "" });
  $("pairing").hidden = false;
  $("token").focus();
});
$("savePort").addEventListener("click", async () => {
  const port = Number($("port").value);
  if (Number.isInteger(port) && port >= 1024 && port <= 65535) await chrome.storage.local.set({ port });
});
$("paused").addEventListener("change", (e) => chrome.storage.local.set({ paused: e.target.checked }));
$("allowEvaluate").addEventListener("change", (e) => chrome.storage.local.set({ allowEvaluate: e.target.checked }));
$("askNewSites").addEventListener("change", (e) => chrome.storage.local.set({ askNewSites: e.target.checked }));
$("askSensitive").addEventListener("change", (e) => chrome.storage.local.set({ askSensitive: e.target.checked }));
const cleanSites = (text) => [
  ...new Set(
    text
      .split(/[\s,]+/)
      .map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, ""))
      .filter(Boolean),
  ),
];
// "claude-code: github.com docs.github.com", one line per agent. Lines without a colon are ignored.
$("agentSites").addEventListener("change", (e) => {
  const agentSites = {};
  for (const line of e.target.value.split("\n")) {
    const at = line.indexOf(":");
    if (at < 1) continue;
    const agent = line.slice(0, at).trim();
    const sites = cleanSites(line.slice(at + 1));
    if (agent && sites.length) agentSites[agent] = [...new Set([...(agentSites[agent] || []), ...sites])];
  }
  chrome.storage.local.set({ agentSites });
});
for (const key of ["blockedSites", "allowedSites"]) {
  $(key).addEventListener("change", (e) => {
    chrome.storage.local.set({ [key]: cleanSites(e.target.value) });
  });
}

// Show the pause shortcut the user actually has (it can be changed in chrome://extensions/shortcuts).
chrome.commands.getAll().then((cmds) => {
  const key = cmds.find((c) => c.name === "toggle-pause")?.shortcut;
  if (key) {
    $("pauseKey").textContent = key;
    $("pauseKeyWrap").hidden = false;
  }
});
$("shareTab").addEventListener("click", async () => {
  if (!activeTab) return;
  const type = $("shareTab").dataset.shared ? "unshare" : "share";
  await chrome.runtime.sendMessage({ type, tabId: activeTab.id });
  render();
});

chrome.storage.onChanged.addListener(() => render());

(async () => {
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  render();
})();
