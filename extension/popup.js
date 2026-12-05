const $ = (id) => document.getElementById(id);

const STATUS_TEXT = {
  connected: "Connected",
  disconnected: "Waiting for agent",
  "needs-token": "Needs token",
  "bad-token": "Wrong token",
};

let activeTab = null;

async function render() {
  const local = await chrome.storage.local.get(["token", "port", "paused", "allowEvaluate", "blockedSites"]);
  const sess = await chrome.storage.session.get(["status", "statusDetail", "agentTabs", "activity", "sessions"]);
  const status = sess.status || (local.token ? "disconnected" : "needs-token");

  const pill = $("status");
  pill.textContent = STATUS_TEXT[status] || status;
  pill.className = "pill " + status;
  const agents = [...new Set((sess.sessions || []).map((x) => x.client))];
  const detail =
    sess.statusDetail ||
    (status === "disconnected"
      ? "The extension connects when an agent starts the tabtether MCP server."
      : status === "connected" && agents.length
        ? `${agents.length === 1 ? "Agent" : `${agents.length} agents`}: ${agents.join(", ")}`
        : "");
  $("statusDetail").textContent = detail;
  $("statusDetail").hidden = !detail;
  $("pairing").hidden = !(status === "needs-token" || status === "bad-token");

  $("paused").checked = Boolean(local.paused);
  $("allowEvaluate").checked = Boolean(local.allowEvaluate);
  if (document.activeElement !== $("blockedSites")) $("blockedSites").value = (local.blockedSites || []).join("\n");
  if (document.activeElement !== $("port")) $("port").value = local.port || 47821;

  const shared = activeTab && (sess.agentTabs || []).includes(activeTab.id);
  const scriptable = activeTab && /^https?:/.test(activeTab.url || "");
  $("tabState").textContent = !scriptable
    ? "Agents cannot use this kind of page."
    : shared
      ? "The agent can use this tab."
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
$("blockedSites").addEventListener("change", (e) => {
  const blockedSites = e.target.value
    .split(/\s+/)
    .map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
    .filter(Boolean);
  chrome.storage.local.set({ blockedSites });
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
