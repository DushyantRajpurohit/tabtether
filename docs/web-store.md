# Chrome Web Store listing

Everything the Chrome Web Store developer dashboard asks for, ready to paste. Submitting needs a
developer account (one-time US$5 fee) and is done by the maintainer.

Upload: `tabtether-extension-<version>.zip` from the latest GitHub Release (the `extension/` folder, zipped).

## Store listing

**Name:** tabtether

**Summary (132 characters max):**
Give your AI agent a tab, not your browser. Codex, Claude Code, Cursor and Gemini CLI work only in tabs and sites you allow.

**Description:**

tabtether lets AI coding agents (Claude Code, Codex CLI, Gemini CLI, Cursor, VS Code and any other MCP client) work in your real, signed-in Chrome, but only inside a fence you can see.

- Only its own tabs. The agent uses tabs it opened and tabs you share from the popup. They sit in a cyan "agent" tab group.
- Only sites you allow. The first time an agent wants a site, a small window asks you. Allow it until Chrome closes, always, or not at all.
- It asks before it pays, sends or deletes. Buttons like Pay, Place order, Send, Post and Delete wait for your OK, even on allowed sites. Uploads always ask and list the files.
- Never your passwords. The agent cannot type into password fields.
- One shortcut stops everything. Alt+Shift+P pauses every agent from any window.
- You see who did what. The popup logs every action with the agent's name.

The extension works with the tabtether MCP server, which runs on your computer (npm i -g tabtether). There are no accounts, no analytics and no remote servers: page content goes only to the local server and from there to the agent you connected.

Open source (MIT): https://github.com/DushyantRajpurohit/tabtether
Website and setup guide: https://tabtether.pages.dev

**Category:** Developer Tools
**Language:** English

**Screenshots (1280×800):** the site question, the sensitive-action question, the popup (light and dark), an agent tab group next to the user's own tabs.

## Privacy practices

**Single purpose:** Let the user's own AI agent, running on the same computer, read and act in browser tabs the user allows.

**Permission justifications:**

| Permission | Why |
|---|---|
| debugger | Sends real mouse and keyboard input, takes screenshots and fills file inputs in agent tabs. Chrome's "is debugging" bar shows while it is in use, and the extension detaches 20 s after the agent stops. |
| scripting | Reads an outline of the page (headings, text, buttons, fields) in agent tabs. |
| Host permission `<all_urls>` | The user decides site by site which sites the agent may use; the extension cannot know them in advance. It asks before each new site. |
| tabs | Opens agent tabs and reads their URL and title. |
| tabGroups | Keeps agent tabs in a visible "agent" group. |
| downloads | Tells the agent where a file downloaded in an agent tab was saved. The user's own downloads are never listed. |
| storage | Settings, allowed and blocked sites, the pairing token, and the recent-actions log. |
| alarms | Reconnects to the local server every 30 s, since agents start it only when a session begins. |

**Remote code:** No. All code ships in the package.

**Data usage (dashboard checkboxes):** The extension handles *website content* only to pass it to the local tabtether server on 127.0.0.1, at the user's request. It is not sold, not used for anything unrelated to the single purpose, not used for creditworthiness, and not sent to the developer.

**Privacy policy URL:** https://tabtether.pages.dev/privacy/
