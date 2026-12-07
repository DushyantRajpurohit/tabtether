// The "may this agent use this site?" question. No button is focused at first, so a stray
// Enter typed into another window can never answer it. Escape means "Don't allow".
const q = new URLSearchParams(location.search);
const id = q.get("id");
const kind = q.get("kind") || "site";
const site = q.get("site") || "this site";
const agent = q.get("client") || "An agent";
const what = q.get("what") || "";
const detail = q.get("detail") || "";
let seconds = Number(q.get("seconds")) || 60;

const $ = (x) => document.getElementById(x);
$("agent").textContent = agent;
$("site").textContent = site;
if (kind === "site") {
  document.title = `${agent} wants to use ${site}`;
} else {
  // A single action on a site the agent may already use: allow it this once, or not at all.
  $("verb").textContent = `wants to ${what} on`;
  document.title = `${agent} wants to ${what} on ${site}`;
  $("always").remove();
  document.querySelector('[data-decision="once"]').textContent = kind === "upload" ? "Upload" : "Allow this once";
  if (kind === "upload") {
    $("explain").textContent = "The site gets a copy of these files. That cannot be undone.";
    const list = $("files");
    for (const line of detail.split("\n").filter(Boolean)) {
      const li = document.createElement("li");
      li.textContent = line;
      list.append(li);
    }
    list.hidden = false;
  } else {
    $("explain").textContent = `${detail} tabtether asks before actions like this, even on sites you allowed.`;
  }
}

let answered = false;
async function answer(decision) {
  if (answered) return;
  answered = true;
  await chrome.runtime.sendMessage({ type: "site-decision", id, decision }).catch(() => {});
  window.close();
}

for (const b of document.querySelectorAll("[data-decision]")) {
  b.addEventListener("click", () => answer(b.dataset.decision));
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") answer("deny");
});

const countdown = document.getElementById("countdown");
function tick() {
  countdown.textContent = `No answer in ${seconds} s counts as Don't allow.`;
  seconds = Math.max(0, seconds - 1);
}
tick();
setInterval(tick, 1000);

// Ping the service worker while open: it keeps the worker alive, and closes this window if the
// question was already settled (for example by pausing all agents).
async function ping() {
  const r = await chrome.runtime.sendMessage({ type: "site-pending", id }).catch(() => null);
  if (!r || !r.ok) window.close();
}
setInterval(ping, 15_000);
