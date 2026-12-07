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
        if (t === "file") return "file";
        if (["button", "submit", "reset", "image", "color"].includes(t)) return "button";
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
      if (ids) n = ids.split(/\s+/).map((id) => el.ownerDocument.getElementById(id)?.innerText || "").join(" ");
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
    if (role === "password" || role === "listbox" || role === "file") return true;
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
    } else if (role === "file") {
      const n = el.files ? el.files.length : 0;
      parts.push(n ? `(${n} chosen)` : "(none chosen)");
      if (el.accept) parts.push(`accepts ${clean(el.accept, 60)}`);
      if (el.multiple) parts.push("multiple");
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
          const here = el.ownerDocument.location;
          const u = new URL(href, here.href);
          short = u.origin === here.origin ? u.pathname + u.search + u.hash : u.href;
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
        if (el.ownerDocument.defaultView.getComputedStyle(el).display !== "contents") return;
        for (const c of children(el)) walk(c, depth, textConsumed);
        return;
      }
      const role = roleOf(el) || (el.isContentEditable && el.hasAttribute("contenteditable") ? "textbox" : null);

      if (role === "iframe") {
        // Same-origin frames (and about:blank or srcdoc ones) are read like the page itself.
        // Frames from other sites stay closed: they are a different site the user has not approved here.
        const label = JSON.stringify(clean(el.title || el.name || el.getAttribute("src") || "", 80));
        const doc = frameDoc(el);
        if (doc && doc.body) {
          emit(depth, `iframe ${label}:`);
          walk(doc.body, depth + 1, false);
        } else {
          emit(depth, `iframe ${label} (another site; contents not read)`);
        }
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
    const doc = el.ownerDocument;
    const view = doc.defaultView;
    const lx = Math.min(Math.max(r.left + r.width / 2, 1), view.innerWidth - 1);
    const ly = Math.min(Math.max(r.top + r.height / 2, 1), view.innerHeight - 1);
    // Clicks go to the top-level viewport: add the offset of every frame the element sits in.
    let x = lx;
    let y = ly;
    for (let d = doc; d !== document; ) {
      const fe = d.defaultView.frameElement;
      if (!fe) break;
      const fr = fe.getBoundingClientRect();
      const cs = fe.ownerDocument.defaultView.getComputedStyle(fe);
      x += fr.left + fe.clientLeft + parseFloat(cs.paddingLeft || "0");
      y += fr.top + fe.clientTop + parseFloat(cs.paddingTop || "0");
      d = fe.ownerDocument;
    }
    x = Math.min(Math.max(x, 1), innerWidth - 1);
    y = Math.min(Math.max(y, 1), innerHeight - 1);
    let warning;
    const hit = doc.elementFromPoint(lx, ly);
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
    const el = ref ? get(ref) : deepActive();
    if (!el || el === el.ownerDocument.body) throw new Error("Nothing has focus. Give a ref for the field to type into.");
    if (el.tagName === "INPUT" && el.type === "password") {
      throw new Error("That is a password field. For safety the agent may not type into it: ask the user to fill it in.");
    }
    if (ref) {
      el.scrollIntoView({ block: "center", behavior: "instant" });
      // An element inside a frame takes keyboard focus only once its frames have it.
      const frames = [];
      for (let d = el.ownerDocument; d !== document && d.defaultView.frameElement; d = d.defaultView.frameElement.ownerDocument) {
        frames.unshift(d.defaultView.frameElement);
      }
      for (const fe of frames) fe.focus();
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
        const range = el.ownerDocument.createRange();
        range.selectNodeContents(el);
        const sel = el.ownerDocument.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
    return { hadValue: Boolean(el.value || (el.isContentEditable && el.textContent)) };
  }

  function activeIsPassword() {
    const el = deepActive();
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
    let t = document.body?.innerText || "";
    for (const f of document.querySelectorAll("iframe")) {
      const d = frameDoc(f);
      const inner = d && d.body ? d.body.innerText.trim() : "";
      if (inner) t += `\n\n[iframe ${clean(f.title || f.name || "", 60)}]\n${inner}`;
    }
    t = t.replace(/\n{3,}/g, "\n\n").trim();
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

  // ---------- frames ----------

  function frameDoc(iframe) {
    try {
      return iframe.contentDocument || null; // null for frames from another site
    } catch {
      return null;
    }
  }

  function deepActive() {
    let a = document.activeElement;
    while (a && (a.tagName === "IFRAME" || a.tagName === "FRAME")) {
      const d = frameDoc(a);
      if (!d || !d.activeElement || d.activeElement === d.body) break;
      a = d.activeElement;
    }
    return a;
  }

  // ---------- sensitive actions ----------
  // A heuristic, deliberately narrow: it asks for buttons whose label says they pay, buy, send,
  // post or delete, and for any submit of a form holding card details. Plain links never ask.

  const SENSITIVE = [
    [/^(pay|pay now|pay \S+|make (a )?payment|buy|buy now|buy it now|purchase|place (your |my )?order|complete (your |my )?(order|purchase|payment|checkout)|confirm (and pay|order|purchase|payment|transfer|booking)|book now|subscribe|start (my |your )?(subscription|free trial|trial)|upgrade( now)?|donate|checkout|check out|proceed to (checkout|payment)|transfer|send money|withdraw)\b/i,
      "This looks like it spends or moves money."],
    [/^(send|post|publish|tweet|reply|repost|retweet|comment|post (comment|reply)|send (message|email|invite|request))\b/i,
      "This looks like it sends or posts something in your name."],
    [/^(delete|permanently delete|delete (account|repository|forever)|close (my |your )?account|deactivate|cancel (my |your )?(subscription|account|order|membership)|unsubscribe)\b/i,
      "This looks like it deletes or cancels something."],
  ];
  const CARD_FIELD = 'input[autocomplete^="cc-"], input[name*="card" i][name*="num" i], input[id*="card" i][id*="num" i], input[name*="cvc" i], input[name*="cvv" i], input[autocomplete="cc-csc"]';

  function hasCardFields(form) {
    if (!form) return false;
    if (form.querySelector(CARD_FIELD)) return true;
    // Card fields often live in a payment provider's frame inside the form.
    return [...form.querySelectorAll("iframe")].some((f) => /pay|card|stripe|braintree|adyen|checkout|razorpay/i.test(f.title + " " + f.name + " " + (f.getAttribute("src") || "")));
  }

  function isButtonLike(el) {
    const role = roleOf(el);
    if (el.tagName === "INPUT") return ["submit", "button", "image"].includes((el.type || "").toLowerCase());
    return role === "button" || role === "menuitem" || el.tagName === "BUTTON";
  }

  function isSubmitter(el) {
    if (el.tagName === "BUTTON") return (el.getAttribute("type") || "submit").toLowerCase() === "submit" && Boolean(el.form);
    if (el.tagName === "INPUT") return ["submit", "image"].includes((el.type || "").toLowerCase()) && Boolean(el.form);
    return false;
  }

  function sensitivity(el) {
    if (!el || !isButtonLike(el)) return null;
    const name = accName(el);
    if (name && name.length <= 60) {
      for (const [re, reason] of SENSITIVE) if (re.test(name)) return { what: `click "${name}"`, reason };
    }
    if (isSubmitter(el) && hasCardFields(el.form)) {
      return { what: `submit "${name || "the form"}"`, reason: "This form holds card details." };
    }
    return null;
  }

  function clickInfo(ref) {
    const el = get(ref);
    const fileInput = el.tagName === "INPUT" && (el.type || "").toLowerCase() === "file";
    return { fileInput, sensitive: fileInput ? null : sensitivity(el) };
  }

  // What pressing Enter (or Space) on the focused element would trigger, if it is sensitive.
  function enterInfo(key = "Enter") {
    const el = deepActive();
    if (!el) return null;
    if (isButtonLike(el)) return sensitivity(el);
    if (/space| $/i.test(key)) return null;
    const form = el.form || el.closest?.("form");
    if (!form || !isTextField(el)) return null;
    const submit = form.querySelector('button:not([type]), button[type="submit"], input[type="submit"], input[type="image"]');
    const s = submit && sensitivity(submit);
    if (s) return { what: `submit the form (${s.what.replace(/^(click|submit) /, "")})`, reason: s.reason };
    if (hasCardFields(form)) return { what: "submit the form", reason: "This form holds card details." };
    return null;
  }

  // ---------- uploads ----------

  function fileInputFor(ref) {
    const el = get(ref);
    const isFile = (n) => n && n.tagName === "INPUT" && (n.type || "").toLowerCase() === "file";
    let input = isFile(el) ? el : null;
    if (!input && el.tagName === "LABEL" && isFile(el.control)) input = el.control;
    if (!input) input = el.querySelector?.('input[type="file"]') || null;
    if (!input && isFile(el.closest?.("label")?.control)) input = el.closest("label").control;
    // A button that sits next to a hidden file input, as most upload widgets do.
    for (let n = el.parentElement, i = 0; !input && n && i < 4; n = n.parentElement, i++) {
      const found = n.querySelectorAll('input[type="file"]');
      if (found.length === 1) input = found[0];
    }
    if (!input) {
      throw new Error(`No file input found at ${ref}. If clicking it opens a file chooser, click it with browser_click first, then call browser_upload without a ref.`);
    }
    const mark = Math.random().toString(36).slice(2);
    input.setAttribute("data-tabtether-upload", mark);
    return { multiple: input.multiple, mark };
  }

  function unmarkUpload(mark) {
    const walkDocs = (doc) => {
      doc.querySelectorAll(`[data-tabtether-upload="${mark}"]`).forEach((n) => n.removeAttribute("data-tabtether-upload"));
      for (const f of doc.querySelectorAll("iframe")) {
        const d = frameDoc(f);
        if (d) walkDocs(d);
      }
    };
    walkDocs(document);
  }

  globalThis.__tt = {
    snapshot, locate, domClick, focusForTyping, activeIsPassword, scroll, getText, waitFor,
    clickInfo, enterInfo, fileInputFor, unmarkUpload,
  };
})();
