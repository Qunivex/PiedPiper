// mainWorldHook.js — runs in the page's MAIN world (declared in manifest).
//
// A content script in the isolated world cannot see the page's own calls to
// history.pushState / replaceState. So this tiny shim runs in the page world, wraps
// those methods, and fires a DOM CustomEvent on window. The isolated content script
// listens for "pp:locationchange" (window events cross the isolated/main boundary
// because both worlds share the same DOM EventTarget).
//
// This only signals "the URL changed so rebuild the LOCAL element map." It never
// triggers an LLM call.
(function () {
  if (window.__ppHistoryHooked) return;
  window.__ppHistoryHooked = true;

  const fire = function () {
    try {
      window.dispatchEvent(new CustomEvent("pp:locationchange"));
    } catch (e) {}
  };

  for (const name of ["pushState", "replaceState"]) {
    const orig = history[name];
    if (typeof orig !== "function") continue;
    history[name] = function () {
      const result = orig.apply(this, arguments);
      fire();
      return result;
    };
  }

  window.addEventListener("popstate", fire);
})();
