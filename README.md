# <img src="docs/logo.svg" width="36" height="36" align="top" alt=""> tabtether

**Give your agent a tab, not your browser.**

**Website: [tabtether.pages.dev](https://tabtether.pages.dev)**, with a replay of a real recorded session.

tabtether lets any MCP agent (Codex CLI, Gemini CLI, Cursor, VS Code, Claude Code, or your own) work in your real, signed-in Chrome, but only in the tabs and on the sites you hand it. You can see that fence, and one shortcut stops every agent.

![tabtether demo: Chrome asks whether claude-code may use news.ycombinator.com; once allowed, the agent reads the page as an outline and clicks; refusals for unshared tabs, unallowed sites and password fields; Alt+Shift+P pauses every agent](docs/demo.gif)

[![tabtether MCP server](https://glama.ai/mcp/servers/DushyantRajpurohit/tabtether/badges/score.svg)](https://glama.ai/mcp/servers/DushyantRajpurohit/tabtether)

tabtether is a Chrome extension plus a small MCP server. It does not launch a separate headless browser with an empty profile, and it does not hand the agent your whole profile either.

```
agent ──MCP (stdio)──> tabtether server ──WebSocket 127.0.0.1──> extension ──> your tabs
```

## What the agent can reach

Most ways of letting an agent into your signed-in browser give it everything: every tab, every site, every cookie. tabtether starts from nothing and you add to it.

- **Only its own tabs.** The agent can touch tabs it opened and tabs you share from the popup, nothing else. They sit in a cyan "agent" tab group, so you can see the fence.
- **Only sites you allow.** The first time an agent wants to use a site, Chrome asks you: *claude-code wants to use github.com*. Allow it for this agent session, always allow it for this agent, or don't. The answer belongs to the agent that asked: another agent, even one handed the same tab, gets its own question. No answer in 60 seconds counts as no. The agent's call simply waits for your answer.

  <img src="docs/site-question.png" width="740" alt="The question tabtether shows in its own window: claude-code wants to use mybank.com, with Allow for this session, Always allow and Don't allow">

- **One shortcut stops everything.** <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> pauses every agent at once from any Chrome window, and the toolbar badge turns orange. Press it again to resume. Change the keys in `chrome://extensions/shortcuts`.
- **It asks before it pays, sends or deletes.** Even on a site you allowed, a click on a button like *Pay*, *Place order*, *Send*, *Post* or *Delete*, or submitting a form with card details, opens the same kind of question: *claude-code wants to click "Place order" on amazon.com*. Uploads always ask, and list the files. Plain links never ask. It is a label check, so name a site in **Blocked sites** if it must be off limits entirely.
- **Never your passwords.** The agent cannot type into password fields. Running JavaScript in pages is off unless you allow it, and you can block sites outright.
- **You see who did what.** Run Codex in one terminal and Claude Code in another: both work in the same Chrome, each with its own current tab, and the popup logs every action with the agent's name.
- **Page content is untrusted.** Everything the agent reads comes back marked as untrusted, and pressing **Cancel** on Chrome's "is debugging this browser" bar pauses all agents.

## Why it is pleasant to use

- **Cheap, exact page reads.** `browser_snapshot` returns a compact outline of headings, text and interactive elements with refs (`[e12] button "Save"`). A Hacker News front page is about 3k tokens. Screenshots are there when layout matters.
- **Real input.** Clicks and keys go through the DevTools protocol, so the page receives trusted events. That matters for React apps and sites that ignore synthetic clicks.
- **Your session.** The agent sees pages as you do, signed in, so it can work on your GitHub notifications or your team's dashboard without a separate login.

## Setup

**1. Load the extension (about 30 seconds).** It isn't on the Chrome Web Store yet, so Chrome loads it from a folder:

```sh
npm i -g tabtether
tabtether extension
```

That puts the extension in `~/.tabtether/extension` and prints the pairing token. Then open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick that folder. After an update, run `tabtether extension` again and click the reload arrow on the tabtether card.

No npm? Download `tabtether-extension-<version>.zip` from the [latest release](https://github.com/DushyantRajpurohit/tabtether/releases/latest), unzip it, and load that folder instead. (The tests run on Chrome, Edge and Brave.)

**2. Add the server to your agent.** All of these run the same command.

Claude Code:

```sh
claude mcp add tabtether -- npx -y tabtether
```

> **Windows:** wrap the command in `cmd /c` (`claude mcp add tabtether -- cmd /c npx -y tabtether`). If `npx` is slow on your machine, it can miss the agent's startup timeout. In that case, install once with `npm i -g tabtether` and use `cmd /c tabtether` as the command. It starts in a couple of seconds instead of `npx`'s registry check.

Codex CLI (`~/.codex/config.toml`):

```toml
[mcp_servers.tabtether]
command = "npx"
args = ["-y", "tabtether"]
```

Gemini CLI (`~/.gemini/settings.json`), Cursor (`~/.cursor/mcp.json`), Claude Desktop and most other clients:

```json
{
  "mcpServers": {
    "tabtether": { "command": "npx", "args": ["-y", "tabtether"] }
  }
}
```

VS Code (`.vscode/mcp.json`):

```json
{
  "servers": {
    "tabtether": { "type": "stdio", "command": "npx", "args": ["-y", "tabtether"] }
  }
}
```

**3. Pair them once.** Paste the token `tabtether extension` printed (or run `tabtether token` again) into the tabtether popup in Chrome. The badge turns green (**ON**) whenever an agent session is running.

Then ask your agent something like *"open my GitHub notifications and summarize what needs a reply"*.

## Tools

| Tool | What it does |
|---|---|
| `browser_open` | Open a URL in a new agent tab |
| `browser_tabs` | List the tabs the agent may use, who is acting in each, and the connected agents |
| `browser_navigate` | Load a URL, or go back, forward or reload |
| `browser_snapshot` | Page outline with element refs (`interactive` or `full` mode) |
| `browser_click` | Click an element by ref (left, right, middle, double) |
| `browser_type` | Type into a field by ref; optionally clear first and press Enter |
| `browser_press_key` | Keys and combinations: `Enter`, `Escape`, `Control+a`, `Shift+Tab` |
| `browser_scroll` | Scroll the page or an inner scroll area, or bring a ref into view |
| `browser_screenshot` | PNG of the viewport, or JPEG of the full page |
| `browser_get_text` | Visible text of the page |
| `browser_wait_for` | Wait for text to appear or disappear, or for a few seconds |
| `browser_evaluate` | Run JavaScript in the page (off until you allow it in the popup) |
| `browser_upload` | Choose files for a file input, or for a file chooser a click opened; asks you first and names the files |
| `browser_downloads` | Files that agent tabs downloaded (never your own), with where each was saved |
| `browser_close` | Close an agent tab |
| `browser_handoff` | Let go of a tab so another agent can carry on, optionally to a named agent with a note |

## How several sessions share one browser

Each agent session starts its own `tabtether` process. The first one listens on `127.0.0.1:47821`, and the extension connects to it. Later sessions find the port taken and join that first process, which relays their commands. If the first session ends, a remaining one takes over the port within a second or two, and the extension reconnects to it.

One browser is connected at a time. If you load the extension in a second browser or profile, the newest one gets the agent and the other shows "Other browser"; press **Use this browser** in its popup to switch back.

### Handing a tab from one agent to another

Any agent can read any agent tab, but only one acts in it at a time. The agent that opens a tab, or clicks, types, scrolls or navigates in one, holds it. Another agent that tries to act there gets a clear refusal naming who has it.

When an agent is done, it calls `browser_handoff`. The page stays exactly as it was, with your logins, form contents and scroll position:

```
browser_handoff { "to": "codex", "note": "Cart is filled. Check out with the saved card." }
```

With `to`, the tab is kept for that agent for up to 10 minutes. Use a name, or a session id when two agents share a name; `browser_tabs` lists both. Without `to`, any agent may take it. The note arrives with the next agent's first action in the tab.

The tab is handed over, but the first agent's site permissions are not. Before the next agent can read or act on the page, it needs its own OK for that site, so a long run across several agents never drifts onto a site you approved for someone else. Tabs you share yourself are the exception: sharing allows the tab's site for every agent until Chrome closes.

A hold also ends after 60 seconds without activity, or a few seconds after its agent exits, so a crashed agent never locks a tab for good. The popup shows which agent is using the tab you are on.

## The popup

Click the toolbar icon to see which agents are connected, share or stop sharing the current tab, pause every agent, edit the sites agents may use without asking (for every agent, or per agent) and the sites they may never use, and read the log of recent actions. It follows your system's light or dark mode.

<img src="docs/popup.png" width="740" alt="The tabtether popup in light mode, connected to codex and claude-code, and in dark mode with every agent paused">

## Security model

- The server listens on `127.0.0.1` only. It accepts the extension from a `chrome-extension://` origin, and other agent sessions only with no Origin header, which browsers always send. Both must present the pairing token. A web page that opens `ws://127.0.0.1:47821` gets nowhere.
- The token lives in `~/.tabtether/token`. Delete the file to rotate it.
- The extension never acts on a tab outside the agent's set. You can see that set in the tab group and in the popup.
- With **Ask before new sites** on (the default), the extension will not read or act on a page until you have allowed its site. An approval covers only the agent that asked: *Allow for this session* ends when that agent session exits, and *Always allow* is kept for that agent name. Sharing a tab allows its site for every agent until Chrome closes. A click that leads to a new site is fine; the next read of that page asks first.
- With **Ask before sensitive actions** on (the default), clicks on buttons labelled to pay, buy, send, post or delete, and Enter in a form with card fields, wait for your OK, once per action. Uploads always ask, whatever the settings.
- The site question opens in its own window with no button focused, so a stray Enter typed elsewhere cannot answer it.
- The page script runs in the extension's isolated world, so page scripts cannot see or tamper with it.
- Prompt injection is still the main risk of letting an agent read the web while you are signed in. Site approval limits where an injected instruction can send the agent, but a site you allowed can still contain one. Block sensitive sites (mail, banking) in the popup, and keep the agent's tabs to the task.

## Limitations

- Iframes from the page's own site are read and acted in like the page. Iframes from other sites (embedded payment forms, videos, ads) are listed but not read.
- Chrome shows its "is debugging this browser" bar while an agent clicks, types or uploads, and for 20 seconds after; tabtether then lets go so the bar goes away. Its Cancel button pauses every agent.
- The sensitive-action check reads button labels, so it can miss a button with an unusual label. It asks; it does not guarantee.
- The end-to-end tests run on Chrome (Chromium), Edge and Brave. Firefox has no equivalent of the DevTools protocol access tabtether uses, so it is not supported.

## Development

```sh
npm install
npx playwright-core install chromium   # browser for the end-to-end test
npm test                               # builds, then drives a real Chromium with the extension
TABTETHER_E2E_BROWSER=msedge node test/e2e.mjs                 # the same on Edge (or a path to brave.exe)
node test/real-sites.mjs https://news.ycombinator.com/   # snapshot sizes on real sites
```

To release, bump the version in `package.json`, `extension/manifest.json` and both places in `server.json`, commit, then push a tag such as `git tag v0.3.0 && git push origin v0.3.0`. The `publish` workflow runs the tests, publishes to npm through trusted publishing, attaches the extension zip to a GitHub Release, and lists the version in the official MCP Registry, with no tokens stored anywhere.

To use a local build in an agent, point the config at `node /path/to/tabtether/dist/index.js` in place of `npx -y tabtether`.

## Roadmap

- Chrome Web Store listing
- Reading iframes from other sites, each behind its own site question

## License

MIT
