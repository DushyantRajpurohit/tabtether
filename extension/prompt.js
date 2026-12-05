// The "may this agent use this site?" question. No button is focused at first, so a stray
// Enter typed into another window can never answer it. Escape means "Don't allow".
const q = new URLSearchParams(location.search);
const id = q.get("id");
const site = q.get("site") || "this site";
const agent = q.get("client") || "An agent";
let seconds = Number(q.get("seconds")) || 60;

document.getElementById("agent").textContent = agent;
document.getElementById("site").textContent = site;
document.title = `${agent} wants to use ${site}`;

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
