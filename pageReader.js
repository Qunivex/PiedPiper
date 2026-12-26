// pageReader.js — builds the compact, relevance-ranked "element map".
// Content script. Attaches window.PP.pageReader.
//
// CRITICAL: building the map is 100% LOCAL. It NEVER calls the LLM. It runs ONLY on
// demand (when content.js asks, on submit / Continue / real navigation) — never from a
// DOM mutation. The MutationObserver only flags the map dirty and lets content.js keep
// highlights glued to their targets; it does not rebuild on its own.
//
// PERCEPTION: we capture the whole interactive tree across the WHOLE document — native
// controls AND custom/<div>-based ones (role/onclick/jsaction/tabindex/contenteditable/
// aria-* hooks) — then rank by lexical relevance to the user's goal and send only the
// top N. This stays fast on huge pages without embeddings or a model.
//
// PRIVACY: roles and labels only, via the vendored accessible-name computation. We NEVER
// read the VALUE a user typed. Sensitive fields are excluded entirely.
(function () {
  const PP = (window.PP = window.PP || {});

  const MAX_ITEMS = 120; // top-N after relevance ranking (was a flat 60)
  const MAX_LABEL = 80;

  // Everything potentially actionable — not just native controls. Custom apps (YouTube,
  // Google) build buttons/menus/dropzones from <div>s that expose a role / aria / jsaction
  // / onclick / tabindex, so we match those too.
  const SELECTOR = [
    "a[href]", "button", "input", "select", "textarea", "summary", "label",
    "[role]", "[onclick]", "[jsaction]",
    "[aria-label]", "[aria-labelledby]", "[aria-haspopup]", "[aria-expanded]",
    '[draggable="true"]', '[contenteditable=""]', '[contenteditable="true"]',
    '[tabindex]:not([tabindex="-1"])',
    "[data-action]", "[data-toggle]", "[data-href]",
    "h1", "h2", "h3",
  ].join(",");

  const SKIP_INPUT_TYPES = new Set(["hidden"]);
  // Actionable roles that are noise without a name — dropped if unlabeled.
  const LABELLED_ROLES = new Set(["heading", "link", "button", "checkbox", "radio", "menuitem", "tab", "option"]);
  // Landmark / container roles never useful to point AT (their children are captured).
  const DROP_ROLES = new Set(["navigation", "main", "banner", "contentinfo", "complementary", "region", "search", "group", "form", "presentation", "none"]);
  // Roles that get a small relevance boost (a real control beats a heading).
  const INTERACTIVE_ROLES = new Set(["button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "switch", "slider", "option"]);

  let idCounter = 0;
  const idByEl = new WeakMap(); // stable ids across rebuilds (less drift)
  let elById = new Map();
  let lastMap = [];
  let paused = false;
  let dirty = true;

  let observer = null;
  let onMutateCb = null;

  function cssEscape(s) {
    if (window.CSS && CSS.escape) return CSS.escape(s);
    return String(s).replace(/["\\\]]/g, "\\$&");
  }
  function assignId(el) {
    let id = idByEl.get(el);
    if (!id) {
      id = "e" + ++idCounter;
      idByEl.set(el, id);
    }
    return id;
  }
  function tokenize(s) {
    return (String(s || "").toLowerCase().match(/[a-z0-9]+/g)) || [];
  }

  // Cheap-first visibility: getClientRects() rejects display:none/detached without a
  // full style read; we only call getComputedStyle on the survivors.
  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const rects = el.getClientRects();
    if (!rects.length) return false;
    const r = rects[0];
    if (r.width <= 1 || r.height <= 1) return false;
    if (el.closest && el.closest('[aria-hidden="true"]')) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.visibility === "collapse") return false;
    if (parseFloat(cs.opacity) === 0) return false;
    return true;
  }

  function roleOf(el) {
    const explicit = el.getAttribute && el.getAttribute("role");
    if (explicit) return explicit.trim().split(/\s+/)[0];
    const tag = el.tagName.toLowerCase();
    if (tag === "a") return el.getAttribute("href") != null ? "link" : "";
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "input") {
      const t = (el.getAttribute("type") || "text").toLowerCase();
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "range") return "slider";
      if (t === "search") return "searchbox";
      if (t === "file") return "button";
      if (["submit", "button", "image", "reset"].includes(t)) return "button";
      return "textbox";
    }
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (el.isContentEditable) return "textbox";
    return ""; // generic clickable (matched by onclick/jsaction/tabindex/…)
  }

  // Nearest landmark / heading context — grounds the LLM without sending a nested tree.
  function sectionOf(el) {
    const lm = el.closest(
      'main,nav,header,footer,aside,form,section,[role="region"],[role="navigation"],[role="main"],[role="banner"],[role="contentinfo"],[role="search"],[role="complementary"],[role="form"],[role="dialog"]'
    );
    if (lm) {
      const named = (lm.getAttribute("aria-label") || lm.getAttribute("title") || "").trim();
      if (named) return named.slice(0, 40);
      const role = lm.getAttribute("role") || lm.tagName.toLowerCase();
      const word = { nav: "navigation", header: "banner", footer: "contentinfo", aside: "complementary" }[role] || role;
      const heading = headingFor(el);
      return (heading || word).slice(0, 40);
    }
    return (headingFor(el) || "").slice(0, 40);
  }

  // Nearest preceding heading (h1-3) walking up the ancestor/sibling chain.
  function headingFor(el) {
    let node = el;
    let hops = 0;
    while (node && node !== document.body && hops++ < 40) {
      let sib = node.previousElementSibling;
      while (sib) {
        const h = (sib.matches && sib.matches("h1,h2,h3")) ? sib : (sib.querySelector && sib.querySelector("h1,h2,h3"));
        if (h) {
          const t = h.textContent.replace(/\s+/g, " ").trim();
          if (t) return t;
        }
        sib = sib.previousElementSibling;
      }
      node = node.parentElement;
    }
    return "";
  }

  function nameOf(el, role) {
    return (PP.a11y && PP.a11y.computeAccessibleName(el, role)) || "";
  }

  // Should this element be skipped before we even look at it?
  function skip(el) {
    if (el.closest && el.closest("#piedpiper-root")) return true; // our own UI
    const tag = el.tagName.toLowerCase();
    if (tag === "input" && SKIP_INPUT_TYPES.has((el.getAttribute("type") || "text").toLowerCase())) return true;
    const sens = PP.sensitive;
    if (sens && sens.isSensitive && sens.isSensitive(el)) return true; // never read sensitive fields
    return false;
  }

  // Build the map on demand. opts.goal / opts.question steer relevance ranking.
  function build(opts) {
    opts = opts || {};
    if (paused) return lastMap;

    const goalSet = new Set(tokenize((opts.goal || "") + " " + (opts.question || "")));
    const vw = window.innerWidth, vh = window.innerHeight;
    const nodes = document.querySelectorAll(SELECTOR);
    const cands = [];
    const seen = new Set();
    const seenKeys = new Set();

    for (const el of nodes) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (skip(el)) continue;
      if (!isVisible(el)) continue;

      const role = roleOf(el);
      if (DROP_ROLES.has(role)) continue;

      const label = nameOf(el, role).slice(0, MAX_LABEL);
      if (!label && LABELLED_ROLES.has(role)) continue; // unlabeled actionable = noise

      // Collapse identical controls (role + label) — a big token win, no loss of
      // DISTINCT targets. Unlabeled fields have no key and are always kept.
      if (label) {
        const key = role + "|" + label.toLowerCase();
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
      }

      const r = el.getClientRects()[0];
      const inView = r.top < vh && r.bottom > 0 && r.left < vw && r.right > 0;
      const item = { el, role, label, section: sectionOf(el), inView };
      if (el.tagName.toLowerCase() === "input") item.type = (el.getAttribute("type") || "text").toLowerCase();
      item.score = relevance(item, goalSet);
      cands.push(item);
    }

    // In-viewport + interactive still win ties; lexical relevance wins overall. V8's
    // sort is stable, so equal scores keep DOM order.
    cands.sort((a, b) => b.score - a.score);

    const map = [];
    const newElById = new Map();
    for (const c of cands) {
      if (map.length >= MAX_ITEMS) break;
      const id = assignId(c.el);
      c.el.setAttribute("data-pp-id", id);
      newElById.set(id, c.el);
      const item = { id, role: c.role, label: c.label, section: c.section };
      if (c.type) item.type = c.type;
      map.push(item);
    }

    elById = newElById;
    lastMap = map;
    dirty = false;
    return map;
  }

  function relevance(item, goalSet) {
    let s = 0;
    if (goalSet.size) {
      const hay = new Set(tokenize(item.label + " " + item.section));
      for (const t of goalSet) {
        if (hay.has(t)) s += 3;
      }
      const lab = item.label.toLowerCase();
      for (const g of goalSet) {
        if (g.length > 2 && lab.includes(g)) s += 1; // partial / substring
      }
    }
    if (item.inView) s += 2;
    if (INTERACTIVE_ROLES.has(item.role)) s += 1;
    return s;
  }

  // Primary resolver — id from the CURRENT map back to a live, visible element.
  function resolve(id) {
    if (!id) return null;
    let el = elById.get(id);
    if (el && el.isConnected && isVisible(el)) return el;
    el = document.querySelector('[data-pp-id="' + cssEscape(id) + '"]');
    if (el && isVisible(el)) return el;
    return null;
  }

  // Fallback resolver (CHANGE 3) — when an id is stale/missing, fuzzy-match the step's
  // text against live accessible names so PiedPiper still points at the right thing.
  function resolveByLabel(text) {
    const q = String(text || "").toLowerCase().replace(/\s+/g, " ").trim();
    if (!q) return null;
    const qTokens = new Set(tokenize(q));
    let best = null, bestScore = 0;

    for (const el of document.querySelectorAll(SELECTOR)) {
      if (skip(el) || !isVisible(el)) continue;
      const role = roleOf(el);
      if (DROP_ROLES.has(role)) continue;
      const name = nameOf(el, role).toLowerCase().replace(/\s+/g, " ").trim();
      if (!name) continue;

      let s = 0;
      if (name === q) s = 100;
      else if (name.startsWith(q) || q.startsWith(name)) s = 70;
      else if (name.includes(q) || q.includes(name)) s = 50;
      else {
        const nameTokens = new Set(tokenize(name));
        let overlap = 0;
        for (const t of qTokens) if (nameTokens.has(t)) overlap++;
        if (overlap) s = 20 + overlap * 8;
      }
      if (INTERACTIVE_ROLES.has(role)) s += 3; // prefer a real control over a heading
      if (s > bestScore) { bestScore = s; best = el; }
    }
    return bestScore >= 28 ? best : null;
  }

  // The observer never rebuilds; it flags the map stale and lets content.js reposition
  // highlights as the DOM shifts. Rebuilds happen lazily on the next build() call.
  function start(onMutate) {
    onMutateCb = onMutate || null;
    if (!observer) {
      observer = new MutationObserver(() => {
        dirty = true;
        if (onMutateCb) {
          try { onMutateCb(); } catch (_) {}
        }
      });
    }
    observer.observe(document.documentElement || document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "style", "class", "aria-hidden", "disabled", "aria-expanded"],
    });
  }

  function pause() { paused = true; }
  function resume() { paused = false; dirty = true; }

  PP.pageReader = {
    build,
    resolve,
    resolveByLabel,
    getMap: () => lastMap,
    isDirty: () => dirty,
    start,
    pause,
    resume,
  };
})();
