// Injected into agent tabs (extension's isolated world, so page scripts cannot see or tamper with it).
// Defines globalThis.__tt once per document; refs stay stable across snapshots of the same page.
(() => {
  if (globalThis.__tt) return;

  const refOf = new WeakMap();
  const byRef = new Map();
  let nextRef = 1;

  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "META", "LINK", "BR", "WBR"]);
  const INTERACTIVE_ROLES = new Set([
    "button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox",
    "menuitemradio", "option", "textbox", "searchbox", "combobox", "slider", "spinbutton", "treeitem",
  ]);
  const LANDMARK_ROLES = new Set([
    "navigation", "main", "banner", "contentinfo", "complementary", "form", "dialog", "alertdialog", "search", "region",
  ]);
  const TEXT_INPUT_TYPES = new Set(["text", "email", "search", "url", "tel", "number", "password", ""]);

  function clean(s, max) {
    s = (s || "").replace(/\s+/g, " ").trim();
    return s.length > max ? s.slice(0, max - 1) + "…" : s;
  }

  function implicitRole(el) {
    const tag = el.tagName;
    switch (tag) {
      case "A": return el.hasAttribute("href") ? "link" : null;
      case "BUTTON": case "SUMMARY": return "button";
      case "SELECT": return el.multiple || el.size > 1 ? "listbox" : "combobox";
      case "TEXTAREA": return "textbox";
      case "INPUT": {
        const t = (el.type || "text").toLowerCase();
        if (t === "hidden") return null;
        if (t === "checkbox") return "checkbox";
        if (t === "radio") return "radio";
        if (t === "range") return "slider";
        if (["button", "submit", "reset", "image", "file", "color"].includes(t)) return "button";
        if (t === "search") return "searchbox";
        if (t === "password") return "password";
        return "textbox";
      }
      case "NAV": return "navigation";
      case "MAIN": return "main";
      case "HEADER": return el.closest("article, section, aside, main, nav") ? null : "banner";
      case "FOOTER": return el.closest("article, section, aside, main, nav") ? null : "contentinfo";
      case "ASIDE": return "complementary";
      case "FORM": return "form";
      case "DIALOG": return "dialog";
      case "IMG": return "img";
      case "IFRAME": return "iframe";
      case "H1": case "H2": case "H3": case "H4": case "H5": case "H6": return "heading";
      default: return null;
    }
  }

  function roleOf(el) {
    const explicit = (el.getAttribute("role") || "").split(/\s+/)[0];
    if (explicit && explicit !== "presentation" && explicit !== "none") return explicit;
    return implicitRole(el);
  }

  function isTextField(el) {
    if (el.tagName === "TEXTAREA") return true;
    if (el.tagName === "INPUT") return TEXT_INPUT_TYPES.has((el.type || "").toLowerCase());
    return el.isContentEditable;
  }

  function accName(el) {
    let n = el.getAttribute("aria-label");
    if (!n) {
      const ids = el.getAttribute("aria-labelledby");
      if (ids) n = ids.split(/\s+/).map((id) => document.getElementById(id)?.innerText || "").join(" ");
    }
    if (!n && el.labels && el.labels.length) n = [...el.labels].map((l) => l.innerText).join(" ");
    if (!n && el.tagName === "IMG") n = el.getAttribute("alt");
    if (!n && el.tagName === "INPUT" && ["button", "submit", "reset"].includes(el.type)) n = el.value;
    if (!n && isTextField(el)) n = el.getAttribute("placeholder");
    if (!n && !isTextField(el) && el.tagName !== "SELECT") n = el.innerText;
    if (!n) n = el.querySelector?.("img[alt]")?.getAttribute("alt");
    if (!n) n = el.getAttribute("title");
    return clean(n, 100);
  }

  function isVisible(el) {
    if (el.getAttribute("aria-hidden") === "true") return false;
    if (el.checkVisibility) {
      return el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true });
    }
    return el.getClientRects().length > 0;
  }

  function refFor(el) {
    let r = refOf.get(el);
    if (!r) {
      r = "e" + nextRef++;
      refOf.set(el, r);
    }
    byRef.set(r, el);
    return r;
  }

  function isInteractive(el, role) {
    if (role && INTERACTIVE_ROLES.has(role)) return true;
    if (role === "password" || role === "listbox") return true;
    if (el.isContentEditable && el.getAttribute("contenteditable") !== null) return true;
    return false;
  }

  // Divs with onclick or tabindex=0 that act like buttons. Large ones are usually keyboard-scrollable
  // regions (GitHub's README) or app shells, so they are walked as content instead.
  function isClickableContainer(el) {
    if (el === document.body) return false;
    const ti = el.getAttribute("tabindex");
    if (!el.hasAttribute("onclick") && !(ti !== null && Number(ti) >= 0)) return false;
    if (el.scrollHeight > el.clientHeight + 1 && el.clientHeight > 0) return false;
    if (el.querySelector("p, h1, h2, h3, h4, h5, h6, article, section, table, ul, ol")) return false;
    return (el.innerText || "").length <= 200;
  }

  function describe(el, role) {
    const parts = [`[${refFor(el)}] ${role}`];
    const name = accName(el);
    if (name) parts.push(JSON.stringify(name));
    if (role === "password") {
      parts.push(el.value ? "(filled)" : "(empty)");
    } else if (isTextField(el) && !el.isContentEditable) {
      if (el.value) parts.push(`value=${JSON.stringify(clean(el.value, 80))}`);
    } else if (el.tagName === "SELECT") {
      const opts = [...el.options];
      const sel = opts.filter((o) => o.selected).map((o) => clean(o.text, 40));
      parts.push(`value=${JSON.stringify(sel.join(", "))}`);
      const shown = opts.slice(0, 15).map((o) => clean(o.text, 30));
      parts.push(`options: ${shown.join(" | ")}${opts.length > 15 ? ` | …(${opts.length} total)` : ""}`);
    }
    if (role === "checkbox" || role === "radio" || role === "switch") {
      const checked = el.checked ?? el.getAttribute("aria-checked") === "true";
      parts.push(checked ? "checked" : "unchecked");
    }
    const expanded = el.getAttribute("aria-expanded");
    if (expanded) parts.push(expanded === "true" ? "expanded" : "collapsed");
    if (el.getAttribute("aria-selected") === "true") parts.push("selected");
    if (el.disabled || el.getAttribute("aria-disabled") === "true") parts.push("disabled");
    if (role === "link") {
      const href = el.getAttribute("href") || "";
      if (href && !href.startsWith("javascript:")) {
        let short = href;
        try {
          const u = new URL(href, location.href);
          short = u.origin === location.origin ? u.pathname + u.search + u.hash : u.href;
        } catch {}
        parts.push(`→ ${clean(short, 80)}`);
      }
    }
    return parts.join(" ");
  }

  function snapshot(mode, maxChars) {
    byRef.clear();
    const full = mode !== "interactive";
    const lines = [];
    let size = 0;
    let truncated = false;

    function emit(depth, line) {
      if (truncated) return;
      const s = "  ".repeat(depth) + line;
      size += s.length + 1;
      if (size > maxChars) {
        truncated = true;
        return;
      }
      lines.push(s);
    }

    function directText(el) {
      let t = "";
      for (const n of el.childNodes) if (n.nodeType === Node.TEXT_NODE) t += n.textContent;
      return clean(t, 300);
    }

    function children(el) {
      if (el.shadowRoot) return [...el.shadowRoot.children];
      if (el.tagName === "SLOT") return el.assignedElements({ flatten: true });
      return [...el.children];
    }

    function walk(el, depth, textConsumed) {
      if (truncated || SKIP.has(el.tagName)) return;
      if (!isVisible(el)) {
        // display:contents elements report invisible but their children render.
        if (getComputedStyle(el).display !== "contents") return;
        for (const c of children(el)) walk(c, depth, textConsumed);
        return;
      }
      const role = roleOf(el) || (el.isContentEditable && el.hasAttribute("contenteditable") ? "textbox" : null);

      if (role === "iframe") {
        emit(depth, `iframe ${JSON.stringify(clean(el.title || el.name || el.src, 80))} (contents not inspected)`);
        return;
      }
      if (isInteractive(el, role)) {
        emit(depth, describe(el, role));
        if (role === "listbox" || role === "combobox" || el.isContentEditable) return;
        if (["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "SUMMARY"].includes(el.tagName)) return;
        for (const c of children(el)) walk(c, depth + 1, true);
        return;
      }
      if (role === "heading") {
        const level = el.getAttribute("aria-level") || el.tagName.slice(1);
        emit(depth, `heading[${level}] ${JSON.stringify(clean(el.innerText, 150))}`);
        for (const c of children(el)) walk(c, depth + 1, true);
        return;
      }
      if (role && LANDMARK_ROLES.has(role)) {
        const name = clean(el.getAttribute("aria-label") || "", 60);
        const modal = el.getAttribute("aria-modal") === "true" || (el.tagName === "DIALOG" && el.matches(":modal"));
        emit(depth, `${role}${name ? " " + JSON.stringify(name) : ""}${modal ? " (modal)" : ""}:`);
        for (const c of children(el)) walk(c, depth + 1, textConsumed);
        return;
      }
      if (isClickableContainer(el)) {
        emit(depth, describe(el, "clickable"));
        for (const c of children(el)) walk(c, depth + 1, true);
        return;
      }
      if (full && !textConsumed) {
        if (role === "img") {
          const alt = accName(el);
          if (alt) emit(depth, `img ${JSON.stringify(alt)}`);
        } else if (!(el.tagName === "LABEL" && el.control)) {
          // A label tied to a control is already that control's name.
          const t = directText(el);
          if (t) emit(depth, `text ${JSON.stringify(t)}`);
        }
      }
      for (const c of children(el)) walk(c, depth, textConsumed);
    }

    walk(document.body || document.documentElement, 0, false);

    const se = document.scrollingElement || document.documentElement;
    const header =
      `Scroll: ${Math.round(se.scrollTop)} of ${Math.max(0, se.scrollHeight - innerHeight)}px ` +
      `(viewport ${innerWidth}x${innerHeight}). Mode: ${full ? "full" : "interactive"}.`;
    if (truncated) lines.push(`… truncated at ${maxChars} characters. Use mode "interactive", scroll, or raise maxChars.`);
    if (lines.length === 0) lines.push("(no visible content)");
    return header + "\n\n" + lines.join("\n");
  }

  function get(ref) {
    const el = byRef.get(ref);
    if (!el) throw new Error(`Unknown ref ${ref}. Take a new browser_snapshot.`);
    if (!el.isConnected) throw new Error(`Element ${ref} is no longer on the page. Take a new browser_snapshot.`);
    return el;
  }

  function locate(ref) {
    const el = get(ref);
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const rects = [...el.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    const r = rects[0] || el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) throw new Error(`Element ${ref} has no size on screen, so it cannot be clicked.`);
    const x = Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 1);
    const y = Math.min(Math.max(r.top + r.height / 2, 1), innerHeight - 1);
    let warning;
    const hit = document.elementFromPoint(x, y);
    if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) {
      const label = hit.tagName.toLowerCase() + (hit.id ? "#" + hit.id : "") +
        (typeof hit.className === "string" && hit.className ? "." + hit.className.trim().split(/\s+/)[0] : "");
      warning = `Warning: another element (${label}) was on top of ${ref} at the click point; the click may have hit it instead.`;
    }
    return { x, y, warning };
  }

  function domClick(ref) {
    get(ref).click();
  }

  function focusForTyping(ref, clear) {
    const el = ref ? get(ref) : document.activeElement;
    if (!el || el === document.body) throw new Error("Nothing has focus. Give a ref for the field to type into.");
    if (el.tagName === "INPUT" && el.type === "password") {
      throw new Error("That is a password field. For safety the agent may not type into it: ask the user to fill it in.");
    }
    if (ref) {
      el.scrollIntoView({ block: "center", behavior: "instant" });
      el.focus();
    }
    if (clear) {
      if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
        try {
          el.select();
        } catch {
          // Some input types (number, email) do not support select(); setSelectionRange fails too.
        }
      } else if (el.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
    return { hadValue: Boolean(el.value || (el.isContentEditable && el.textContent)) };
  }

  function activeIsPassword() {
    const el = document.activeElement;
    return Boolean(el && el.tagName === "INPUT" && el.type === "password");
  }

  function scrollableAncestor(el) {
    for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (/(auto|scroll|overlay)/.test(s.overflowY + s.overflowX) &&
          (n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1)) return n;
    }
    return document.scrollingElement || document.documentElement;
  }

  function scroll(ref, direction, amount) {
    if (ref) {
      get(ref).scrollIntoView({ block: "center", behavior: "instant" });
    } else {
      const root = document.scrollingElement || document.documentElement;
      const vertical = direction === "up" || direction === "down";
      let target = root;
      const rootCanScroll = vertical ? root.scrollHeight > innerHeight + 1 : root.scrollWidth > innerWidth + 1;
      if (!rootCanScroll) {
        const center = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
        if (center) target = scrollableAncestor(center);
      }
      const dist = (vertical ? (target === root ? innerHeight : target.clientHeight)
                             : (target === root ? innerWidth : target.clientWidth)) * amount;
      const sign = direction === "up" || direction === "left" ? -1 : 1;
      target.scrollBy({ top: vertical ? sign * dist : 0, left: vertical ? 0 : sign * dist, behavior: "instant" });
    }
    const se = document.scrollingElement || document.documentElement;
    return `Page at ${Math.round(se.scrollTop)} of ${Math.max(0, se.scrollHeight - innerHeight)}px.`;
  }

  function getText(maxChars) {
    const t = (document.body?.innerText || "").replace(/\n{3,}/g, "\n\n").trim();
    return t.length > maxChars ? t.slice(0, maxChars) + `\n… truncated at ${maxChars} characters.` : t;
  }

  async function waitFor(text, gone, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const present = (document.body?.innerText || "").includes(text);
      if (present !== gone) return true;
      if (Date.now() > deadline) {
        throw new Error(`Timed out after ${timeoutMs / 1000}s waiting for ${JSON.stringify(text)} to ${gone ? "disappear" : "appear"}.`);
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  globalThis.__tt = { snapshot, locate, domClick, focusForTyping, activeIsPassword, scroll, getText, waitFor };
})();
