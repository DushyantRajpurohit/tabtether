# tabtether design

## Brief
- **Subject:** tabtether, a Chrome extension plus an MCP server. It lets any AI agent (Codex, Gemini CLI, Cursor, Claude Code) act in the tabs a person allows, in their real Chrome.
- **Audience:** developers who run coding agents and want them to browse as they do.
- **Job of the UI:** the toolbar icon says "an agent is attached" at a glance. The popup answers three questions in under 3 s:
  1. Is an agent connected?
  2. Can it see this tab?
  3. How do I stop it?

## Logo concepts

| | Concept | Signature | Anchor | Orig | Fit | Feas | Port. (low = good) |
|---|---|---|---|---|---|---|---|
| A | **Tethered tab** (name/etymology): a Chrome tab silhouette whose cord runs down to a small node, the agent on a leash | The cord reads as both "connection" and "restraint", the product's two promises | The name *tab·tether*, and the cyan "agent" tab group the extension really creates | 3 | 5 | 5 | 2 |
| B | **Cursor in a tab** (the profession's material): an arrow pointer inside a tab | Shows that the agent clicks | That clicks are real (trusted) events | 2 | 3 | 5 | 4 (every automation tool) |
| C | **The group chip** (system): the rounded "agent" tab-group label as the mark | Identical to what the user sees in the tab strip | `chrome.tabGroups` titled "agent", colored cyan | 4 | 4 | 4 | 3 (generic Chrome UI) |

**Pick: A, colored by C.** Only this concept carries both halves of the name. The tab-group cyan ties the icon to what actually appears in the browser when an agent is acting.

```
Idea:        the tab an agent may use, on a cord you hold
Metaphor:    a tether: attached, but with a limit
Signature:   the status dot in the popup "breathes" while an agent is attached, the cord made alive
Emotion:     calm control, like a macOS System Settings pane
Motion verb: settle like a switch (short spring, no bounce past 2 px)
Screenshot:  the popup in dark mode: Connected, two agents, Pause switch in reach
```

## Icon system
- **App tile, 48 and 128 px:** an Apple continuous-corner squircle (superellipse, n = 5). It has a vertical cyan gradient, `#3fd4e6` to `#0b8ea4`, and a white glyph: a tab silhouette with the cord curling from its foot to a node. Per Chrome Web Store guidance, the 128 px icon holds 96 px of art inside 16 px of transparent padding.
- **Toolbar, 16 and 32 px:** the same tile, filling the canvas. The glyph is simplified to the tab, a thicker cord and the node, so it reads at 16 px on light and dark toolbars and under the green **ON** badge.

## Popup system (Apple, macOS System Settings grammar)

### Palette (light / dark)
| Role | Light | Dark |
|---|---|---|
| ground (grouped background) | `#f2f2f7` | `#1c1c1e` |
| card | `#ffffff` | `#2c2c2e` |
| ink | `#1d1d1f` | `#f5f5f7` |
| muted | `#6e6e73` | `#98989d` |
| line (hairline) | `rgba(60,60,67,.16)` | `rgba(235,235,245,.12)` |
| accent (tint, text-safe) | `#0b7a8c` | `#5ad4e6` |
| status: green / orange / red | `#248a3d` / `#b25000` / `#d70015` | `#30d158` / `#ff9f0a` / `#ff453a` |

The light and dark values are Apple's accessible system colors. Accent is the brand cyan, darkened in light mode so its text passes AA on white (≥ 4.5:1).

### Type
The system stack, so the popup gets SF Pro on macOS and Segoe UI Variable on Windows, with no remote fonts: `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`.

| Role | Size / weight | Leading | Tracking |
|---|---|---|---|
| Title | 15 / 600 | — | −0.01em |
| Body rows | 13 / 400 | 1.38 | −0.003em |
| Section headers | 12 / 600, sentence case, muted | — | — |
| Footnotes | 11.5 / 400 | — | — |

Mono (log, fields): `ui-monospace, "SF Mono", "Cascadia Mono", Consolas`.

### Grid and shape
- 360 px wide, 14 px outer gutter, 12 px inside rows. Rows are at least 36 px tall, larger than the 24 px tap-target rule.
- Hairlines are inset to the text start, as in iOS.
- One radius rule: containers 10 px, fields 7 px, controls are capsules.

### Material
- The header is sticky and translucent (`backdrop-filter: saturate(180%) blur(20px)`) over the scrolling groups.
- Its hairline fades in as content scrolls under it. That is driven by a CSS scroll timeline, with no JavaScript scroll listener.

### Motion
- One easing family: spring `cubic-bezier(.32,1.25,.5,1)`, 200–260 ms. Small controls move faster than large ones.
- **Press:** rows and buttons scale to 0.98.
- **Hover:** rows tint with the line color, and buttons shift their tint by about 8%. A color swap is enough for utility controls; the primary controls (switches, the share button) also move: the thumb slides and the button scales.
- **Idle:** the status dot breathes (opacity 1 → .55, 2.4 s) only while connected, so it means "live", and it stops when paused. Under reduced motion, nothing animates.

### Composition (popup, top to bottom)
```
┌ material header ───────────────────────────────┐
│ [tile] tabtether                 ( ● Connected )│
│ 2 agents: codex, claude-code                    │
└─────────────────────────────────────────────────┘
 Pair with your agent            (only when needed)
┌──────────────────────────────── [   Connect  ] ┐
 This tab
┌ news.ycombinator.com                            ┐
│ The agent can use this tab.     [Stop sharing]  │
└─────────────────────────────────────────────────┘
 Agent
┌ Pause agent                              (●──) ┐
│ Refuses every action                            │
│─────────────────────────────────────────────────│
│ Allow JavaScript in pages                (──○) │
└─────────────────────────────────────────────────┘
 Blocked sites
┌ mail.google.com                                 ┐
└ mybank.com                                      ┘
 One domain per line. Subdomains are blocked too.
 Recent actions
┌ 10:42  claude-code · click e16                  ┐
└ 10:41  codex · tabs.open https://github.com/    ┘
 ▸ Connection
```

### Genericness test
- **Would a generic model land here?** For the popup layout, yes: Apple grouped lists are the brief, and that's intended. So the character comes from three specifics:
  - The tethered-tab tile, which no other extension has.
  - The breathing dot, which means "live" rather than decorating.
  - A pill that switches to **Paused** in orange, so the stop state is the loudest thing on screen.
- **Changes made:**
  - No glassmorphism on the groups; only the header is a material, as on macOS.
  - No uppercase tracked section labels: Apple uses sentence case in System Settings.

### Still or moving
The popup is a utility, so it is still at rest, except for the live dot, by decision.

## Positioning (2026-12-05)
**Give your agent a tab, not your browser.** Several agents in one browser is no longer distinctive: other tools ship colour-coded multi-session groups. Scope is what sets tabtether apart. Other tools hand an agent the whole profile, while tabtether starts from nothing: its own tabs, sites you allow, and one key to stop it.

## Site question window
- **Form:** a macOS-style alert in its own 380 × 400 popup window, centred over the last-focused Chrome window.
- **Content:** the app tile, then the title "**claude-code** wants to use / **mybank.com**", with the site on its own line at 17 px. One sentence below says what allowing means.
- **Buttons, stacked full width:**
  1. **Allow until Chrome closes:** filled, the least permanent yes.
  2. **Always allow:** tinted.
  3. **Don't allow:** neutral.
- **No default button.** The window takes focus while the user may be typing elsewhere, so Enter must never approve. Escape and closing the window count as Don't allow.
- **Timeout:** a footnote counts down. No answer in 60 s counts as Don't allow.

## Pause shortcut
- Alt+Shift+P toggles pause for every agent.
- While paused, the badge shows **II** on orange (#b25000) and outranks the connection badge.
- The popup shows the user's actual shortcut as a `kbd` chip in the Pause row.
