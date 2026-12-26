// sensitive.js — sensitive-field detection (Feature 5).
// Content script. Attaches its API to window.PP.sensitive (shared across PiedPiper's
// content scripts, invisible to the page).
//
// When a sensitive field is focused, PiedPiper covers its eyes and pauses reading.
// Sensitive fields are NEVER included in the element map or any network call.
(function () {
  const PP = (window.PP = window.PP || {});

  // name / id / placeholder / aria-label matching any of these → sensitive.
  const NAME_RE = /password|passcode|pin|ssn|social|card|cvv|cvc|account|routing|secret|otp/i;

  const SENSITIVE_AUTOCOMPLETE = new Set([
    "current-password",
    "new-password",
    "cc-number",
    "cc-csc",
    "cc-exp",
    "one-time-code",
  ]);

  function attr(el, name) {
    return (el.getAttribute && el.getAttribute(name)) || "";
  }

  function isSensitive(el) {
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toLowerCase();

    // Only data-entry fields can hold sensitive input.
    const isField =
      tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable === true;
    if (!isField) return false;

    if (tag === "input") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      if (type === "password") return true;
    }

    const ac = attr(el, "autocomplete").toLowerCase().trim();
    if (ac && SENSITIVE_AUTOCOMPLETE.has(ac)) return true;

    const hay = [attr(el, "name"), attr(el, "id"), attr(el, "placeholder"), attr(el, "aria-label")].join(" ");
    if (NAME_RE.test(hay)) return true;

    return false;
  }

  function start({ onEnter, onLeave } = {}) {
    document.addEventListener(
      "focusin",
      (e) => {
        if (isSensitive(e.target)) {
          try {
            onEnter && onEnter(e.target);
          } catch (_) {}
        }
      },
      true
    );
    document.addEventListener(
      "focusout",
      (e) => {
        if (isSensitive(e.target)) {
          try {
            onLeave && onLeave(e.target);
          } catch (_) {}
        }
      },
      true
    );
    // Handle the case where a sensitive field is already focused at startup.
    const a = document.activeElement;
    if (a && isSensitive(a)) {
      try {
        onEnter && onEnter(a);
      } catch (_) {}
    }
  }

  PP.sensitive = { isSensitive, start };
})();
