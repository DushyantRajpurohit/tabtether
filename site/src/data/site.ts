// All visible content for tabtether.dev.
// Assumptions (mirrored in the hand-off message):
// - Production URL is https://tabtether.pages.dev (placeholder until a host is chosen).
// - The replay is a real recorded session (scripts/record-session.mjs). Only the agent's spoken
//   reply is hand-written; the page says so under the replay.

export const site = {
  name: 'tabtether',
  url: 'https://tabtether.pages.dev',
  title: 'tabtether · Give your agent a tab, not your browser',
  description:
    'An MCP server and Chrome extension. Codex, Claude Code, Gemini CLI or Cursor work in your real Chrome, only in their own tabs and on sites you allow.',
  version: '0.5.0',
  repo: 'https://github.com/DushyantRajpurohit/tabtether',
  npm: 'https://www.npmjs.com/package/tabtether',
  registry: 'https://registry.modelcontextprotocol.io/v0/servers?search=tabtether',
  releases: 'https://github.com/DushyantRajpurohit/tabtether/releases/latest',
  author: { name: 'Dushyant Rajpurohit', href: 'https://github.com/DushyantRajpurohit' },
  agents: ['Claude Code', 'Codex CLI', 'Gemini CLI', 'Cursor', 'VS Code', 'Claude Desktop'],
};

/* ---------------- The replay ---------------- */
// A real session, recorded by scripts/record-session.mjs (real server, real extension, a fresh
// headless Chromium, public pages only). Tool calls and outputs are verbatim; long lines are
// trimmed and marked with ⋯; `note` lines are annotations; the agent's reply (`say`) is hand-written.
import session from './session.json';

type Call = (typeof session.calls)[number];
const calls = session.calls as Call[];
const find = (agent: string, tool: string, n = 0) => calls.filter((c) => c.agent === agent && c.tool === tool)[n];
const args = (c: Call) => JSON.stringify(c.args);
const trim = (t: string, max = 96) => (t.length > max ? t.slice(0, max).trimEnd() + ' ⋯' : t);
const lines = (t: string, max?: number) => t.split('\n').map((l) => trim(l, max));

const open = find('claude-code', 'browser_open');
const deny = calls.find((c) => c.note === 'deny')!;
const snapRepo = find('claude-code', 'browser_snapshot', 0);
const click = find('claude-code', 'browser_click');
const snapLogin = find('claude-code', 'browser_snapshot', 1);
const type = find('claude-code', 'browser_type');
const handoff = find('claude-code', 'browser_handoff');
const tabs = find('codex', 'browser_tabs');
const paused = find('codex', 'browser_snapshot');
const size = (t: string) => {
  const tok = Math.round(t.length / 4);
  return `${t.split('\n').length} lines, ~${tok >= 1000 ? Math.round(tok / 1000) + 'k' : Math.round(tok / 10) * 10} tokens`;
};

export const recording = {
  date: new Date(session.recorded).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }),
  version: session.version,
  tabId: session.tabId,
  repoTitle: 'DushyantRajpurohit/tabtether',
  repoUrl: open.args.url as string,
  loginUrl: 'github.com/login?return_to=%2FDushyantRajpurohit%2Ftabtether',
  // The extension's own message, for whichever site the visitor refuses on the page.
  denyText: deny.text.replace(/on [^ ]+\.$/, 'on github.com.'),
  pauseText: paused.text,
};

export type Line = { kind: 'user' | 'tool' | 'out' | 'err' | 'note' | 'say' | 'agent'; text: string; args?: string };
export type Step = { chip: string; title: string; text: string; lines: Line[] };
const out = (t: string, max?: number): Line[] => lines(t, max).map((text) => ({ kind: 'out' as const, text }));

export const steps: Step[] = [
  {
    chip: 'Ask',
    title: 'You ask in plain words.',
    text: 'Here Claude Code is told to star tabtether\u2019s own repo. Codex is open in a second terminal, in the same Chrome.',
    lines: [{ kind: 'user', text: 'open the tabtether repo on GitHub and star it' }],
  },
  {
    chip: 'Site question',
    title: 'A new site? Chrome asks you first.',
    text: 'The agent\u2019s call waits for your answer. No button is focused, so a stray Enter can\u2019t approve it. These buttons work: try one.',
    lines: [
      { kind: 'tool', text: open.tool, args: args(open) },
      { kind: 'note', text: `# Chrome asks: ${session.question}` },
    ],
  },
  {
    chip: 'Its own tab',
    title: 'It works in its own tab.',
    text: 'You allowed github.com for this agent session. The tab joins the cyan agent group; your mail and your bank stay to the left of it, out of reach.',
    lines: out(open.text, 88),
  },
  {
    chip: 'Outline',
    title: 'It reads an outline, marked untrusted.',
    text: 'browser_snapshot returns every heading and control with a ref, under a banner telling the agent the page is data, not instructions. This whole repo page is about 6k tokens.',
    lines: [
      { kind: 'tool', text: snapRepo.tool, args: args(snapRepo) },
      ...out(snapRepo.text.split('\n').slice(0, 1).join('\n')),
      ...out(snapRepo.text.split('\n').slice(2, 3).join('\n'), 200),
      { kind: 'note', text: `# ${size(snapRepo.text)}, excerpt in the browser pane` },
    ],
  },
  {
    chip: 'Click',
    title: 'Clicks are real clicks.',
    text: 'It clicks Star through the DevTools protocol, so GitHub gets a trusted event. Signed out, GitHub sends it to the sign-in page.',
    lines: [{ kind: 'tool', text: click.tool, args: args(click) }, ...out(click.text, 88)],
  },
  {
    chip: 'Refused',
    title: 'Never your passwords.',
    text: 'It reads the sign-in form and tries the password field. Refused, with a message telling it to ask you instead.',
    lines: [
      { kind: 'tool', text: snapLogin.tool, args: args(snapLogin) },
      { kind: 'note', text: `# ${size(snapLogin.text)}` },
      { kind: 'tool', text: type.tool, args: args(type) },
      { kind: 'err', text: type.text },
    ],
  },
  {
    chip: 'Reply',
    title: 'So it asks you.',
    text: 'The agent reports back in your terminal. Every action it took is also in the popup\u2019s log, under its name.',
    lines: [{ kind: 'say', text: 'GitHub wants you signed in to star it, and I can\u2019t type passwords. Sign in on that tab and I\u2019ll finish.' }],
  },
  {
    chip: 'Handoff',
    title: 'Pass the tab to another agent.',
    text: 'browser_handoff holds the tab for codex, page and all, with a note. Codex sees it the next time it lists its tabs.',
    lines: [
      { kind: 'tool', text: handoff.tool, args: args(handoff) },
      ...out(handoff.text.split('\n')[0]),
      { kind: 'agent', text: 'codex, in another terminal' },
      { kind: 'tool', text: tabs.tool, args: args(tabs) },
      ...out(tabs.text, 88),
    ],
  },
  {
    chip: 'Pause',
    title: 'One key stops every agent.',
    text: 'Alt+Shift+P pauses every agent from any Chrome window. Codex\u2019s next call is refused until you press it again.',
    lines: [
      { kind: 'note', text: '# you press Alt+Shift+P' },
      { kind: 'tool', text: paused.tool, args: args(paused) },
      { kind: 'err', text: paused.text },
    ],
  },
];

// What the browser pane shows: real outline lines picked from the two snapshots.
const pick = (t: string, res: RegExp[]) => res.map((re) => t.split('\n').find((l) => re.test(l))).filter(Boolean).map((l) => trim(l!.trim(), 70));
export const outlineRepo = {
  banner: snapRepo.text.split('\n')[2],
  lines: pick(snapRepo.text, [/\[e9\]/, /\[e13\]/, /heading\[1\]/, /\[e24\]/, /\[e105\]/, /\[e106\]/]),
  hit: 'e24',
  total: size(snapRepo.text),
};
export const outlineLogin = {
  lines: pick(snapLogin.text, [/heading\[1\]/, /\[e2\]/, /\[e3\]/, /\[e4\]/, /\[e5\]/, /\[e9\]/]),
  refused: 'e3',
  total: size(snapLogin.text),
};

/* ---------------- The fence ---------------- */
export const rules = [
  { title: 'Its own tabs', text: 'It touches tabs it opened and tabs you share from the popup. Nothing else, and you can see the group.' },
  { title: 'Sites you allow', text: 'Allow a site for one agent session, always for that agent, or not at all. A tab handed to another agent does not carry the permission over. Block mail and banking outright.' },
  { title: 'It asks before it pays or sends', text: 'Even on a site you allowed, buttons like Pay, Place order, Send, Post and Delete wait for your OK. Uploads always ask, and name the files.' },
  { title: 'One key stops it', text: 'Alt+Shift+P from any Chrome window. Pressing Cancel on Chrome’s debugging bar pauses agents too.' },
  { title: 'Page content is untrusted', text: 'Everything the agent reads comes back marked as untrusted, so its instructions don’t pass as yours.' },
];

/* ---------------- Tools ---------------- */
export const tools: [string, string][] = [
  ['browser_open', 'Open a URL in a new agent tab'],
  ['browser_tabs', 'The tabs the agent may use, who is acting in each, and the connected agents'],
  ['browser_navigate', 'Load a URL, or go back, forward or reload'],
  ['browser_snapshot', 'Page outline with element refs, interactive or full'],
  ['browser_click', 'Click an element by ref: left, right, middle, double'],
  ['browser_type', 'Type into a field by ref, optionally clear first and press Enter'],
  ['browser_press_key', 'Keys and combinations: Enter, Escape, Control+a, Shift+Tab'],
  ['browser_scroll', 'Scroll the page or an inner area, or bring a ref into view'],
  ['browser_screenshot', 'PNG of the viewport, or JPEG of the full page'],
  ['browser_get_text', 'Visible text of the page'],
  ['browser_wait_for', 'Wait for text to appear or disappear, or for a few seconds'],
  ['browser_evaluate', 'Run JavaScript in the page, off until you allow it'],
  ['browser_upload', 'Choose files for a file input; asks you first and names the files'],
  ['browser_downloads', 'Files that agent tabs downloaded, never your own, and where each was saved'],
  ['browser_close', 'Close an agent tab'],
  ['browser_handoff', 'Let go of a tab so another agent can carry on, with a note'],
];

/* ---------------- Honest limits ---------------- */
export const limits = [
  { title: 'Prompt injection is still the real risk', text: 'Site approval limits where an injected instruction can send the agent, but a site you allowed can still contain one. Keep agent tabs to the task.' },
  { title: 'The sensitive-action check reads labels', text: 'It asks before buttons labelled to pay, send, post or delete, and before card forms are sent. A button with an odd label can slip past, so block sites that must stay off limits.' },
  { title: 'Iframes from other sites stay closed', text: 'Frames from the page’s own site are read and clicked like the page. Embedded frames from other sites, like payment forms and videos, are listed but not read.' },
  { title: 'Chrome shows a debugging bar', text: 'It appears while an agent clicks, types or uploads, and goes away 20 seconds after the agent stops. Its Cancel button pauses every agent.' },
  { title: 'Chromium only', text: 'The tests run on Chrome, Edge and Brave. Firefox gives extensions no DevTools access, so it is not supported.' },
  { title: 'Not on the Web Store yet', text: 'You load the extension from a folder with one command. A store listing is on the way.' },
];

/* ---------------- Setup ---------------- */
export const configs = [
  {
    agent: 'Claude Code',
    file: 'terminal',
    code: 'claude mcp add tabtether -- npx -y tabtether',
    note: 'On Windows: claude mcp add tabtether -- cmd /c npx -y tabtether',
  },
  {
    agent: 'Codex CLI',
    file: '~/.codex/config.toml',
    code: '[mcp_servers.tabtether]\ncommand = "npx"\nargs = ["-y", "tabtether"]',
  },
  {
    agent: 'Gemini CLI · Cursor · Claude Desktop',
    file: '~/.gemini/settings.json, ~/.cursor/mcp.json',
    code: '{\n  "mcpServers": {\n    "tabtether": { "command": "npx", "args": ["-y", "tabtether"] }\n  }\n}',
  },
  {
    agent: 'VS Code',
    file: '.vscode/mcp.json',
    code: '{\n  "servers": {\n    "tabtether": { "type": "stdio", "command": "npx", "args": ["-y", "tabtether"] }\n  }\n}',
  },
];
