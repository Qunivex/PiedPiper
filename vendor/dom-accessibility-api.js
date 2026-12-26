// vendor/dom-accessibility-api.js
// A small, dependency-free port of the W3C "Accessible Name and Description
// Computation" (accname) — just the accessible *name*, which is all PiedPiper needs to
// label custom controls and <div>-based buttons the old heuristic missed.
//
// No network, no model, no build step. Exposes window.PP.a11y.computeAccessibleName.
//
// PRIVACY (hard rule): this NEVER reads the live `.value` a user has typed into a field.
// For button-like inputs it uses the static `value` ATTRIBUTE (the button caption) only,
// never the editable text content of a textbox.
(function () {
  const PP = (window.PP = window.PP || {});

  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const attr = (el, name) => (el && el.getAttribute && el.getAttribute(name)) || "";

  function cssEscape(s) {
    if (window.CSS && CSS.escape) return CSS.escape(s);
    return String(s).replace(/["\\\]]/g, "\\$&");
  }

  // Roles whose name may legitimately come from their own text content (accname's
  // "name from content"). The empty role is included so generic clickable elements that
  // landed in the candidate set (via onclick/jsaction/tabindex/etc.) still get a name.
  const NAME_FROM_CONTENT = new Set([
    "button", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "option",
    "radio", "checkbox", "tab", "treeitem", "switch", "heading", "cell", "gridcell",
    "columnheader", "rowheader", "tooltip", "",
  ]);

  function rootOf(el) {
    return (el.getRootNode && el.getRootNode()) || document;
  }

  function nameFromIdrefs(el, attrName) {
    const ids = attr(el, attrName).trim();
    if (!ids) return "";
    const root = rootOf(el);
    const txt = ids
      .split(/\s+/)
      .map((id) => {
        const n = (root.getElementById && root.getElementById(id)) || document.getElementById(id);
        return n ? nameFromContent(n) : "";
      })
      .join(" ");
    return clean(txt);
  }

  function nameFromContent(el) {
    // An <img>'s alt contributes its text; everything else uses textContent.
    if (el.tagName && el.tagName.toLowerCase() === "img") {
      const alt = attr(el, "alt");
      if (clean(alt)) return clean(alt);
    }
    return clean(el.textContent);
  }

  // Accessible name, in accname precedence order, computed without ever reading a typed
  // value. `role` is the element's resolved role (caller supplies it).
  function computeAccessibleName(el, role) {
    if (!el || !el.getAttribute) return "";

    // 1. aria-labelledby
    const byId = nameFromIdrefs(el, "aria-labelledby");
    if (byId) return byId;

    // 2. aria-label
    const aria = clean(attr(el, "aria-label"));
    if (aria) return aria;

    const tag = el.tagName.toLowerCase();

    // 3. host-language label association (<label for> / wrapping <label>)
    if (el.labels && el.labels.length) {
      const t = clean(Array.prototype.map.call(el.labels, (l) => l.textContent).join(" "));
      if (t) return t;
    } else if (el.id) {
      const root = rootOf(el);
      const lab = (root.querySelector || document.querySelector).call(
        root,
        'label[for="' + cssEscape(el.id) + '"]'
      );
      if (lab) {
        const t = clean(lab.textContent);
        if (t) return t;
      }
    }
    if (el.closest) {
      const wrap = el.closest("label");
      if (wrap) {
        const t = clean(wrap.textContent);
        if (t) return t;
      }
    }

    // 4. <img alt> on the element itself
    const alt = clean(attr(el, "alt"));
    if (alt) return alt;

    // 5. button-like <input>: the `value` ATTRIBUTE is the caption (not typed text)
    if (tag === "input") {
      const type = (attr(el, "type") || "text").toLowerCase();
      if (type === "submit" || type === "button" || type === "reset") {
        const v = clean(attr(el, "value"));
        if (v) return v;
        if (type === "submit") return "Submit";
        if (type === "reset") return "Reset";
      }
    }

    // 6. name from content (buttons, links, headings, menu items, custom controls…)
    if (NAME_FROM_CONTENT.has(role || "")) {
      const t = nameFromContent(el);
      if (t) return t;
    }

    // 7. placeholder / title as a last descriptive resort (still not typed values)
    const ph = clean(attr(el, "placeholder"));
    if (ph) return ph;
    const title = clean(attr(el, "title"));
    if (title) return title;

    return "";
  }

  PP.a11y = { computeAccessibleName };
})();
