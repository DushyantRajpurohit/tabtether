# tabtether.dev site: design

The extension's own design system (popup, icon, site question) is in `../DESIGN.md`. This file covers the marketing site only.

## Brief
- **Subject:** tabtether, an MCP server plus a Chrome extension. It lets any MCP agent work in the user's real, signed-in Chrome, but only in its own tabs and on sites the user allows. One shortcut pauses every agent.
- **Audience:** developers who already run Claude Code, Codex CLI, Gemini CLI, Cursor or VS Code agents. They are skeptical of anything that touches their browser profile.
- **Job:** in 10 seconds, show what the agent can and can't reach. Then get the visitor to run `npx -y tabtether`, or open GitHub.
- **Mode:** Persuade (impeccable). The scale is a product landing page, so there's no loader and no WebGL. The craft goes into type, layout and one signature moment.
- **Chosen direction:** C, "The transcript", picked by the owner on 2026-12-07 from three comps (A: the question, B: the tab strip).
- **References from the owner:**
  - refero.design: real product screens as the proof, quiet type.
  - motionsites.ai: one hero object that moves.

## Concept card
```
Idea:        watch an agent work in your Chrome, and watch the fence hold
Metaphor:    a session replay: the agent's terminal on the left, your browser on the right
Signature:   the replay is the page's spine. Scrolling advances one REAL recorded session
             (scripts/record-session.mjs: real server + extension, fresh Chromium, public
             pages): ask → site question → its own tab → outline → click Star → refused
             password → reply → handoff to codex → pause. Each caption names the rule.
             It is live: the site question's buttons work (Don't allow shows the real
             deny error, Ask again returns), and Alt+Shift+P or the on-page key pauses it.
Emotion:     calm control: "I can see exactly what it does"
Motion verb: step like a log: lines arrive in order, the browser settles (short spring), nothing floats
Screenshot:  the split mid-session, with the site question over github.com in the browser
             and the browser_open call waiting in the terminal
```

## Concepts considered
| | Concept | Anchor | Orig | Fit | Feas | Port. (low = good) |
|---|---|---|---|---|---|---|
| A | The question as the hero (refero quiet) | The real consent window | 3 | 4 | 5 | 2 |
| B | The tab strip as the object, the page pauses on Alt+Shift+P (motionsites) | The cyan "agent" tab group, the pause key | 4 | 4 | 4 | 2 |
| **C** | **The session replay** | Real tool names, ref outlines, refusals | 3 | 5 | 5 | 1 |

The owner picked C. It shows the whole safety model in order, in the product's own output.

## System

### Palette
| Role | Hex | Use |
|---|---|---|
| ground | `#eef1f2` | page |
| paper | `#ffffff` | browser pane, cards, code chips |
| ink | `#111416` | text |
| muted | `#566067` | secondary text (5.6:1 on ground) |
| line | `#d6dde0` | hairlines |
| term | `#0d1113` | terminal, code blocks, setup band |
| accent | `#0a7183` | text-safe brand cyan (5.2:1 on ground) |
| group | `#12b5cb` | Chrome's cyan tab group. Decoration only, never text on light |
| refuse / pause | `#c4261d` / `#b25000` | the refusal and the paused states |

### Type
- **Geist** 400/500/600 for everything.
- **Geist Mono** 400/500 only for code, tool names and terminal output, never as a "technical" costume.
- Display: h1 `clamp(2.75rem, 1.3rem + 5.6vw, 5.25rem)`, leading .95, tracking −0.045em. h2 `clamp(2rem, 1.4rem + 2.6vw, 3rem)`, tracking −0.04em. Body 17px / 1.55. Small UI 13–14px.

### Grid
- 12 columns, max 1320px, 32px gutters (18px on phones).
- Section rhythm varies: the intro is tight, the replay is long, then 140px / 120px / 96px gaps.

### Shape
- One radius rule: containers 20px, controls 10px, chips and keys are pills.

### Motion
- One ease family: `expo.out` for arrivals, `power3.out` for UI, a spring (`cubic-bezier(.32,1.25,.5,1)`) only for things that settle (the site question, the tab group).
- Terminal lines arrive in order, 6px rise plus fade, 380ms apart.
- **Page transition:** "navigate". A 2px cyan load bar runs across the top while the page dims and lifts 8px, then completes on the new page. This is Chrome's own loading line, the thing the agent's `browser_navigate` triggers.
- **Micro-interactions:**
  - Primary buttons: the label rolls up, in the step-like-a-log verb.
  - Nav: underline draws.
  - Inline links: underlined at rest; the underline thickens.
  - Step chips: a tinted fill slides between the active ones.
- **Idle:** the terminal caret blinks while the replay is on screen. It stops off screen and under reduced motion.

### Composition
```
[logo tabtether]                         Setup  Tools  GitHub [★ GitHub]
┌ h1 Give your agent a tab, not your browser. ┐  lede + [npx -y tabtether  Copy]
└─────────────────────────────────────────────┘  works with: Claude Code · Codex …
┌──────── sticky stage (100svh) ──────────────────────────────────────────┐
│ caption: step n of 9 · rule heading · one sentence      chips 1…9       │
│ ┌ terminal ─────────────┐┌ browser: tabs | agent group | address bar ──┐│
│ │ › prompt              ││  outline with refs / site question / paused ││
│ └───────────────────────┘└─────────────────────────────────────────────┘│
└──────────────────────────────────────────────────────────────────────────┘
 Fence: 5/7 asymmetric. Statement + 4 rules (dl) | real popup screenshot
 Tools: 4/8. Heading + note | all 14 tools as a table
 Limits: two columns of honest text (what it doesn't do yet, the real risk)
 Setup band: dark full-bleed. Three commands + link to /setup
 Footer: name, MIT, GitHub, npm, MCP Registry, colophon
```
- /setup is Read mode: a sticky table of contents plus long-form setup for every agent.
- 404: a terminal with `browser_navigate` refused, and a way home.

### Genericness test
- **Would a generic model land here?** For "dev tool landing", a dark hero with a code block is the default. The changes:
  - Light ground, because the visitor's browser is the subject.
  - The demo is the product's real output format, not invented UI.
  - The replay carries the argument (each step is a rule), so there are no feature cards.
  - No eyebrows, no gradient text, no three-card grid.

### Still or moving
- At rest, the only motion is the terminal caret blinking (CSS steps) while the replay is on screen.
- On first load, the replay's opening step plays on its own: the site question appears.
- Everything else stays still until scrolled or touched. This is a deliberate decision for a product page: `shoot.mjs` reports `idleMotion: false`.

### Content rules for the replay
- Tool calls and output are verbatim from `src/data/session.json`; ⋯ marks a trim.
- Lines starting `#` are annotations (italic, gray), never output.
- Only the agent's reply is hand-written, and the note under the replay says so.
- The em dashes in the terminal are tabtether's own `Title — URL` format, so audit.mjs's dash WARN stays.
- Re-record with `npm run record` after a release that changes tool output.

### QA (2026-12-07, production build, after the real recording)
- audit.mjs: 0 FAIL, 1 WARN (the verbatim dashes above).
- axe: 0 violations (terminal annotations raised to #85919a, 4.9:1). No overflow at 390 px. Skip link first, every focus stop visible.
- Every step plus Don't allow, Ask again and Alt+Shift+P verified at desktop and phone (`.shots/steps.mjs`).
- Home, phone at 4x CPU on slow 4G: LCP 2.1 s (h1), CLS 0.001, 60 fps. Desktop scroll 57 fps.
- Page weight about 218 KB; JS 7 KB gz own code plus GSAP and Lenis.
