// content.js — orchestrator.
// Content script (isolated world). Builds the Shadow-DOM UI, drives the free-floating
// character, draws highlights, and talks to the background worker. It NEVER performs
// page actions — it only reads, points, highlights, and OBSERVES the user's own actions.
(function () {
  const PP = (window.PP = window.PP || {});
  if (window.__piedPiperLoaded) return;
  window.__piedPiperLoaded = true;

  const HOST_ID = "piedpiper-root";
  const CHAR_W = 64, CHAR_H = 72;
  const FILE_HINT = "Your computer's file picker will open — choose your file there, and I'll pick up once it's selected. 📁";

  // ---- state ----
  let built = false;
  let enabled = true;
  let limitedMode = false;
  let busy = false;
  let sensitiveActive = false;
  let autoContinueTimer = null;
  let errorTimer = null;
  let lastAskUrl = "";
  let lastErrorText = "";
  let savedGoal = null;
  let currentSteps = [];
  let activeHighlights = [];
  let walkTimer = null;
  let advanceCleanup = null;
  let advanceTimer = null;
  let rafPending = false;

  // character (free-floating layer)
  let pointing = false;
  let pointTarget = null;
  let charPos = { left: 0, top: 0 };
  let restPos = { left: 0, top: 0 };

  // ---- dom refs ----
  let host, shadow, panel, fab, overlayLayer, bubbleInner, inputEl, continueWrap;
  let traveler, charMount, callout, hintChip, errorOffer;

  const PANEL_CSS = `
:host, * { box-sizing: border-box; }
#pp-overlay { position: fixed; inset: 0; pointer-events: none; z-index: 1; }

/* the character lives here permanently — its own always-on-page layer */
#pp-traveler {
  position: fixed; top: 0; left: 0; width: ${CHAR_W}px; height: ${CHAR_H}px;
  pointer-events: auto; cursor: grab; touch-action: none;
  z-index: 6; transition: transform .55s cubic-bezier(.22,.61,.36,1); will-change: transform;
}
#pp-traveler.pp-dragging { cursor: grabbing; transition: none; }
#pp-charmount { width: 100%; height: 100%; }
#pp-callout {
  position: absolute; left: ${CHAR_W / 2}px; bottom: ${CHAR_H + 8}px; transform: translateX(-50%);
  width: max-content; max-width: 210px; background: #fff; color: #1f1640; pointer-events: none;
  border: 1px solid rgba(108,92,231,.35); border-radius: 12px; padding: 7px 11px;
  font: 600 12.5px/1.35 system-ui, -apple-system, sans-serif; text-align: center;
  box-shadow: 0 8px 22px rgba(31,22,64,.28);
}
#pp-callout::after {
  content: ""; position: absolute; left: 50%; bottom: -7px; transform: translateX(-50%);
  border: 7px solid transparent; border-top-color: #fff;
}
#pp-traveler.pp-below #pp-callout { bottom: auto; top: ${CHAR_H + 8}px; }
#pp-traveler.pp-below #pp-callout::after { bottom: auto; top: -7px; border-top-color: transparent; border-bottom-color: #fff; }

.pp-ring {
  position: absolute; top: 0; left: 0; border-radius: 10px;
  border: 3px solid #6c5ce7; box-shadow: 0 0 0 3px rgba(108,92,231,.25), 0 0 18px rgba(108,92,231,.5);
  background: rgba(108,92,231,.08); transition: transform .15s ease, width .15s ease, height .15s ease;
}
.pp-badge {
  position: absolute; top: 0; left: 0; width: 24px; height: 24px; border-radius: 50%;
  background: #6c5ce7; color: #fff; font: 700 13px/24px system-ui, sans-serif;
  text-align: center; box-shadow: 0 2px 6px rgba(0,0,0,.3);
}

#pp-panel {
  position: fixed; right: 18px; bottom: 18px; width: 304px; max-width: calc(100vw - 24px);
  background: #ffffff; color: #1f1640; border-radius: 16px; pointer-events: auto;
  box-shadow: 0 12px 40px rgba(31,22,64,.28), 0 2px 8px rgba(0,0,0,.12);
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; z-index: 4;
  overflow: hidden; border: 1px solid rgba(108,92,231,.18);
}
#pp-header {
  display: flex; align-items: center; gap: 8px; padding: 9px 10px 9px 14px;
  background: linear-gradient(135deg, #6c5ce7, #8a7bf0); color: #fff; cursor: grab; user-select: none;
}
#pp-header.pp-dragging { cursor: grabbing; }
#pp-title { font-weight: 700; font-size: 14px; flex: 1; letter-spacing: .2px; }
#pp-header-btns { display: flex; gap: 4px; }
#pp-header-btns button {
  width: 26px; height: 26px; border: 0; border-radius: 8px; cursor: pointer;
  background: rgba(255,255,255,.18); color: #fff; font-size: 14px; line-height: 1;
}
#pp-header-btns button:hover { background: rgba(255,255,255,.32); }

#pp-body { padding: 12px 14px 6px; }
#pp-bubble {
  min-height: 56px; max-height: 320px; overflow-y: auto;
  background: #f3f1fe; border: 1px solid rgba(108,92,231,.16); border-radius: 12px;
  padding: 9px 11px; font-size: 13px; line-height: 1.42;
}
.pp-msg { margin: 0 0 4px; }
.pp-steps { margin: 6px 0 2px; padding-left: 20px; }
.pp-step { margin: 4px 0; cursor: default; border-radius: 6px; padding: 2px 4px; }
.pp-step[data-has="1"] { cursor: pointer; }
.pp-step[data-has="1"]:hover { background: rgba(108,92,231,.12); }
.pp-step.pp-active { background: rgba(108,92,231,.18); font-weight: 600; }
.pp-step.pp-complete { opacity: .6; }
.pp-check { color: #1c8c4a; font-weight: 700; }
.pp-tag { display:inline-block; margin-left:6px; font-size:10px; color:#6c5ce7; opacity:.85; }
.pp-note { margin-top: 6px; padding: 6px 9px; background: #fff7e6; border: 1px solid #ffe0a3; border-radius: 9px; font-size: 12px; color: #7a5b00; }
.pp-done { margin-top: 8px; padding: 7px 9px; background: #e9f9ef; border: 1px solid #bfe8cf; border-radius: 9px; font-size: 12.5px; color: #176b3a; font-weight: 600; }

#pp-error-offer { margin: 0 14px 8px; padding: 8px 10px; background: #fdecef; border: 1px solid #f6c2cc; border-radius: 10px; font-size: 12.5px; color: #8a1f33; display: flex; gap: 8px; align-items: center; }
#pp-error-offer .pp-err-text { flex: 1; }
#pp-error-offer button { border: 0; border-radius: 8px; cursor: pointer; padding: 5px 9px; font-weight: 700; font-size: 12px; }
#pp-err-yes { background: #6c5ce7; color: #fff; }
#pp-err-no { background: transparent; color: #8a1f33; padding: 5px 4px; }

#pp-hint { margin: 0 14px 8px; padding: 7px 10px; background: #eef0ff; border: 1px dashed rgba(108,92,231,.4); border-radius: 10px; font-size: 12px; color: #4a3f8f; cursor: pointer; }
#pp-hint:hover { background: #e6e9ff; }

#pp-continue-wrap { padding: 0 14px 4px; }
#pp-continue {
  width: 100%; border: 0; border-radius: 10px; cursor: pointer; padding: 9px 10px;
  background: #ffd166; color: #4a3a00; font-weight: 700; font-size: 13px;
}
#pp-continue:hover { background: #ffc94d; }

#pp-input-row { display: flex; gap: 7px; padding: 8px 14px 14px; }
#pp-input {
  flex: 1; border: 1px solid rgba(108,92,231,.35); border-radius: 10px; padding: 9px 11px;
  font-size: 13px; color: #1f1640; background: #fff; outline: none;
}
#pp-input:focus { border-color: #6c5ce7; box-shadow: 0 0 0 3px rgba(108,92,231,.16); }
#pp-send {
  border: 0; border-radius: 10px; cursor: pointer; width: 42px; background: #6c5ce7; color: #fff;
  font-size: 15px; font-weight: 700;
}
#pp-send:hover { background: #5b4bd6; }
#pp-foot { padding: 0 14px 10px; font-size: 10.5px; color: #8a82a8; }

#pp-fab {
  position: fixed; right: 18px; bottom: 18px; width: 54px; height: 54px; border-radius: 50%;
  background: linear-gradient(135deg, #6c5ce7, #8a7bf0); color: #fff; pointer-events: auto;
  display: flex; align-items: center; justify-content: center; font-size: 24px; cursor: pointer;
  box-shadow: 0 8px 22px rgba(31,22,64,.35); z-index: 4; user-select: none;
}
[hidden] { display: none !important; }
`;

  // ---------- helpers ----------
  const storageGet = (keys) => new Promise((r) => chrome.storage.local.get(keys, r));
  const storageSet = (obj) => new Promise((r) => chrome.storage.local.set(obj, r));
  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));

  function sendBg(msg) {
    const withUrl = Object.assign({ url: location.href }, msg);
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(withUrl, (res) => {
          const e = chrome.runtime.lastError;
          if (e) return reject(new Error(e.message));
          resolve(res);
        });
      } catch (e) {
        reject(e);
      }
    });
  }
  function truncate(s, n) {
    s = String(s || "");
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
  }
  function isElemVisible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getClientRects();
    return r.length > 0 && r[0].width > 1 && r[0].height > 1;
  }

  function isExcludedPage() {
    if (location.protocol !== "http:" && location.protocol !== "https:") return true;
    if (!document.body) return true;
    return false;
  }

  // Auth/login detection — limited (hands-off) mode. Requires the password field to be
  // the page's PRIMARY form, so a settings page with a stray change-password widget
  // doesn't get wrongly locked down.
  function detectAuthPage() {
    const h = location.hostname.toLowerCase();
    if (/(^|\.)accounts\.google\.com$/.test(h)) return true;
    if (/(^|\.)(login|signin|sign-in|auth|sso)\./.test(h)) return true;
    const pw = document.querySelector('input[type="password"]');
    if (!pw || !isElemVisible(pw)) return false;
    const sel = "input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea, select";
    const form = pw.closest("form") || document.body;
    const formFields = Array.prototype.filter.call(form.querySelectorAll(sel), isElemVisible);
    const pageFields = Array.prototype.filter.call(document.querySelectorAll(sel), isElemVisible);
    // Primary credential form only: small, AND it holds essentially all of the page's
    // fields — so a big settings page with a stray change-password form isn't locked down.
    return formFields.length > 0 && formFields.length <= 4 && formFields.length >= pageFields.length - 1;
  }

  // ---------- free-floating character ----------
  const setState = (name) => PP.character.setState(name);

  function defaultRest() {
    // Resting spot: just left of the bottom-right panel, fully on-screen.
    const left = Math.max(12, window.innerWidth - 304 - 18 - CHAR_W - 16);
    const top = Math.max(12, window.innerHeight - CHAR_H - 22);
    return { left, top };
  }
  function clampPos(p) {
    return {
      left: clamp(p.left, 6, window.innerWidth - CHAR_W - 6),
      top: clamp(p.top, 6, window.innerHeight - CHAR_H - 6),
    };
  }
  function setCharXY(left, top, animate) {
    charPos = { left, top };
    if (!animate) traveler.style.transition = "none";
    traveler.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    if (!animate) {
      void traveler.offsetWidth; // commit the jump before re-enabling transitions
      traveler.style.transition = "";
    }
  }

  // Pick a spot beside the target that stays on-screen and clears the chat panel.
  function placeBeside(er) {
    const gap = 12, m = 8;
    const vw = window.innerWidth, vh = window.innerHeight;
    const panelR = panel && !panel.hidden ? panel.getBoundingClientRect() : null;
    const cy = er.top + er.height / 2 - CHAR_H / 2;
    const cx = er.left + er.width / 2 - CHAR_W / 2;
    const cands = [
      { x: er.left - CHAR_W - gap, y: cy },
      { x: er.right + gap, y: cy },
      { x: cx, y: er.top - CHAR_H - gap },
      { x: cx, y: er.bottom + gap },
    ];
    const fits = (p) => {
      if (p.x < m || p.y < m || p.x > vw - CHAR_W - m || p.y > vh - CHAR_H - m) return false;
      if (panelR) {
        const clear = p.x + CHAR_W < panelR.left || p.x > panelR.right || p.y + CHAR_H < panelR.top - 46 || p.y > panelR.bottom;
        if (!clear) return false;
      }
      return true;
    };
    let pick = cands.find(fits);
    if (!pick) pick = { x: clamp(cands[0].x, m, vw - CHAR_W - m), y: clamp(cy, m, vh - CHAR_H - m) };
    return { x: pick.x, y: pick.y, below: pick.y < 92 };
  }

  // Walk over to an element and show a callout telling the user what to do there.
  function pointAt(el, text) {
    pointTarget = el;
    pointing = true;
    callout.textContent = truncate(text || "Use this 👇", 130);
    callout.hidden = false;
    const pos = placeBeside(el.getBoundingClientRect());
    traveler.classList.toggle("pp-below", pos.below);
    setState("walking");
    setCharXY(pos.x, pos.y, true);
    clearTimeout(walkTimer);
    walkTimer = setTimeout(() => setState("pointing"), 560);
  }

  // Keep the character beside its target as the page scrolls/resizes; if the target
  // detaches mid-flow, walk back to rest rather than hover over nothing.
  function followTarget(animate) {
    if (!pointing || !pointTarget) return;
    if (!pointTarget.isConnected || !isElemVisible(pointTarget)) {
      returnToRest();
      return;
    }
    const pos = placeBeside(pointTarget.getBoundingClientRect());
    traveler.classList.toggle("pp-below", pos.below);
    setCharXY(pos.x, pos.y, animate);
  }

  // Send the character home to its remembered resting spot and idle.
  function returnToRest() {
    pointing = false;
    pointTarget = null;
    clearTimeout(walkTimer);
    if (callout) callout.hidden = true;
    if (traveler) traveler.classList.remove("pp-below");
    setState("walking");
    setCharXY(restPos.left, restPos.top, true);
    walkTimer = setTimeout(() => setState("idle"), 560);
  }

  // ---------- highlights ----------
  function drawHighlight(el, number) {
    const ring = document.createElement("div");
    ring.className = "pp-ring";
    const badge = document.createElement("div");
    badge.className = "pp-badge";
    badge.textContent = String(number);
    overlayLayer.appendChild(ring);
    overlayLayer.appendChild(badge);
    activeHighlights.push({ el, ring, badge });
    positionHighlights();
  }
  function positionHighlights() {
    for (const h of activeHighlights) {
      if (!h.el || !h.el.isConnected) continue;
      const r = h.el.getBoundingClientRect();
      h.ring.style.transform = `translate(${r.left - 4}px, ${r.top - 4}px)`;
      h.ring.style.width = r.width + 8 + "px";
      h.ring.style.height = r.height + 8 + "px";
      h.badge.style.transform = `translate(${r.left - 10}px, ${r.top - 10}px)`;
    }
  }
  function clearHighlights() {
    detachAdvance();
    activeHighlights.forEach((h) => {
      h.ring.remove();
      h.badge.remove();
    });
    activeHighlights = [];
  }

  // ---------- bubble / steps ----------
  function bubbleSet(html) {
    bubbleInner.innerHTML = html;
  }

  // Renders message + numbered steps. All text goes through textContent so neither the
  // page nor the LLM can inject markup.
  function say(message, steps) {
    const parts = [];
    if (message) parts.push('<div class="pp-msg"></div>');
    if (steps && steps.length) {
      parts.push('<ol class="pp-steps">');
      steps.forEach((s, i) => {
        const has = s.elementId || s.text ? ' data-has="1"' : "";
        parts.push(`<li class="pp-step" data-idx="${i}"${has}><span class="pp-step-text"></span></li>`);
      });
      parts.push("</ol>");
    }
    bubbleSet(parts.join(""));
    if (message) {
      const m = bubbleInner.querySelector(".pp-msg");
      if (m) m.textContent = message;
    }
    if (steps && steps.length) {
      const lis = bubbleInner.querySelectorAll(".pp-step .pp-step-text");
      steps.forEach((s, i) => {
        if (!lis[i]) return;
        lis[i].textContent = s.text;
        if (s.elementId) {
          const tag = document.createElement("span");
          tag.className = "pp-tag";
          tag.textContent = "👉 show me";
          lis[i].after(tag);
        }
      });
      bubbleInner.querySelectorAll('.pp-step[data-has="1"]').forEach((li) => {
        li.addEventListener("click", () => highlightStep(parseInt(li.getAttribute("data-idx"), 10)));
      });
    }
  }

  function setActiveStep(idx) {
    bubbleInner.querySelectorAll(".pp-step").forEach((li) => {
      li.classList.toggle("pp-active", parseInt(li.getAttribute("data-idx"), 10) === idx);
    });
  }
  function markStepComplete(idx) {
    const li = bubbleInner.querySelector(`.pp-step[data-idx="${idx}"]`);
    if (!li || li.querySelector(".pp-check")) return;
    li.classList.add("pp-complete");
    const c = document.createElement("span");
    c.className = "pp-check";
    c.textContent = " ✓";
    li.appendChild(c);
  }
  function appendNote(text) {
    const n = document.createElement("div");
    n.className = "pp-note";
    n.textContent = text;
    bubbleInner.appendChild(n);
  }

  // Resolve a step's target: id first, then fuzzy label fallback (CHANGE 3).
  function resolveStep(step) {
    if (!step) return null;
    let el = step.elementId ? PP.pageReader.resolve(step.elementId) : null;
    if (!el) el = PP.pageReader.resolveByLabel(step.label || step.text);
    return el;
  }

  // Is the next action a native file picker we can't see into? Point + hand off.
  function isFilePicker(el, text) {
    if (el.matches && el.matches('input[type="file"]')) return true;
    const hay = (clean(text) + " " + clean(el.getAttribute && el.getAttribute("aria-label"))).toLowerCase();
    if (/(select|choose|upload|browse|attach)[^.]*\bfiles?\b|\bfiles?\b[^.]*(select|choose|upload|browse)|drag and drop|drop .*here/.test(hay)) {
      return !!document.querySelector('input[type="file"]');
    }
    return false;
  }

  function highlightStep(idx) {
    const step = currentSteps[idx];
    if (!step) return;
    setActiveStep(idx);
    clearHighlights();

    const el = resolveStep(step);
    if (!el) {
      setState("talking"); // nothing to point at — just narrate this step
      return;
    }
    try {
      el.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
    } catch (_) {}
    drawHighlight(el, idx + 1);

    if (isFilePicker(el, step.text)) {
      pointAt(el, FILE_HINT);
      if (!bubbleInner.querySelector(".pp-note")) appendNote(FILE_HINT);
    } else {
      pointAt(el, step.text);
    }
    attachAdvance(el, idx);
  }

  // Highlight EVERY step target at once for a bird's-eye view (CHANGE 7).
  function showAllSteps() {
    clearHighlights();
    let n = 0;
    currentSteps.forEach((s) => {
      const el = resolveStep(s);
      if (el) drawHighlight(el, ++n);
    });
    if (!n) {
      setState("talking");
      return;
    }
    positionHighlights();
    setState("talking");
    if (!bubbleInner.querySelector(".pp-note")) {
      appendNote("Here's everything at once — click a step to walk through it one at a time.");
    }
  }

  // ---------- auto-advance (observe the user, never automate) ----------
  function detachAdvance() {
    if (advanceCleanup) {
      try { advanceCleanup(); } catch (_) {}
      advanceCleanup = null;
    }
    if (advanceTimer) {
      clearTimeout(advanceTimer);
      advanceTimer = null;
    }
  }

  function attachAdvance(el, idx) {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    const isField =
      tag === "textarea" ||
      tag === "select" ||
      el.isContentEditable === true ||
      (tag === "input" && !["button", "submit", "reset", "image", "checkbox", "radio", "file"].includes(type));
    const evt = isField ? "change" : "click";
    const handler = () => {
      advanceCleanup = null; // the {once} listener already removed itself
      markStepComplete(idx);
      advanceTimer = setTimeout(() => advanceFrom(idx, 0), 450);
    };
    el.addEventListener(evt, handler, { once: true, passive: true });
    advanceCleanup = () => el.removeEventListener(evt, handler);
  }

  function advanceFrom(fromIdx, attempt) {
    advanceTimer = null;
    for (let j = fromIdx + 1; j < currentSteps.length; j++) {
      if (!currentSteps[j].elementId && !currentSteps[j].text) continue;
      if (resolveStep(currentSteps[j])) {
        highlightStep(j);
        return;
      }
      // Next target isn't on the page yet — a later step in a same-page flow (e.g. the
      // YouTube upload modal revealing Title/Publish after file selection) may still be
      // rendering. Wait a few times for it to appear before concluding. All local — no
      // LLM calls — so this stays token-free.
      if ((attempt || 0) < 4) {
        advanceTimer = setTimeout(() => advanceFrom(fromIdx, (attempt || 0) + 1), 700);
        return;
      }
    }
    onStepsComplete();
  }

  // ---------- task completion ----------
  const REENGAGE_LINES = [
    "All set — it was a pleasure helping. What would you like to do next?",
    "Done! I'm glad I could help. What else can I do for you?",
    "That's everything for this one ✅ I'm here whenever you're ready for the next task.",
    "Nicely done. Happy to help with whatever you'd like to tackle next.",
  ];
  let reengageIdx = Math.floor(Math.random() * REENGAGE_LINES.length);
  const reengageLine = () => REENGAGE_LINES[reengageIdx++ % REENGAGE_LINES.length];

  function appendDone(text) {
    if (bubbleInner.querySelector(".pp-done")) return;
    const done = document.createElement("div");
    done.className = "pp-done";
    done.textContent = text;
    bubbleInner.appendChild(done);
  }

  function finishTask() {
    savedGoal = null;
    if (continueWrap) continueWrap.hidden = true;
    sendBg({ type: "PP_CLEAR_GOAL" }).catch(() => {});
    returnToRest();
  }

  function onStepsComplete() {
    clearHighlights();
    bubbleInner.querySelectorAll(".pp-step").forEach((li) => li.classList.remove("pp-active"));
    // Page changed while finishing steps → a multi-page hop; let the navigation path
    // carry the goal forward instead of wrapping up here.
    if (!limitedMode && location.href !== lastAskUrl) {
      returnToRest();
      return;
    }
    appendDone(reengageLine());
    finishTask();
  }

  // ---------- chat flow ----------
  async function onSubmit() {
    const q = inputEl.value.trim();
    if (!q || busy) return;
    dismissHint();
    if (sensitiveActive) return say("Let's keep that private 🙈 — finish the secure field first, then ask me.", []);
    if (limitedMode) return say("This looks like a sign-in page, so I'm staying hands-off. Sign in first, then ask me anything 🙂", []);
    const cfg = await storageGet(["enabled"]);
    if (cfg.enabled === false) return say("I'm switched off right now. Flip me back on in settings ⚙", []);
    inputEl.value = "";
    await ask({ type: "PP_ASK", question: q });
  }

  async function onContinue() {
    if (busy) return;
    if (limitedMode) return say("Once you're signed in, tap me again and I'll pick up where we left off.", []);
    continueWrap.hidden = true;
    await ask({ type: "PP_CONTINUE", question: "" });
  }

  function clearConversation() {
    clearHighlights();
    currentSteps = [];
    savedGoal = null;
    continueWrap.hidden = true;
    if (errorOffer) errorOffer.hidden = true;
    if (inputEl) inputEl.value = "";
    returnToRest();
    sendBg({ type: "PP_CLEAR_GOAL" }).catch(() => {});
    say("Fresh start — what would you like to do here? 🙂", []);
  }

  async function ask({ type, question }) {
    if (busy) return;
    busy = true;
    lastAskUrl = location.href;
    clearHighlights();
    continueWrap.hidden = true;
    if (errorOffer) errorOffer.hidden = true;
    setState("thinking");
    bubbleSet('<div class="pp-msg">Thinking…</div>');

    const goalHint = question || savedGoal || "";
    const elementMap = limitedMode ? [] : PP.pageReader.build({ goal: goalHint, question });
    let res;
    try {
      res = await sendBg({ type, payload: { question, pageTitle: document.title, elementMap } });
    } catch (_) {
      busy = false;
      returnToRest();
      return say("Hmm, I couldn't reach my brain just now. Try again in a moment.", []);
    }
    busy = false;

    if (!res || !res.ok) {
      returnToRest();
      const code = res && res.error ? res.error.code : "";
      if (code === "NO_KEY") {
        say("My Python backend has no API key yet 🙂", [{ text: "Add PP_API_KEY to backend/.env, then restart the backend." }]);
        return sendBg({ type: "PP_OPEN_OPTIONS" }).catch(() => {});
      }
      if (code === "BACKEND_DOWN") {
        say("I can't reach my Python backend.", [{ text: "Start it with: python backend/server.py — then try again." }]);
        return sendBg({ type: "PP_OPEN_OPTIONS" }).catch(() => {});
      }
      return say((res && res.error && res.error.message) || "Something went sideways. Try again?", []);
    }

    savedGoal = res.goal || null;
    renderReply(res.reply || {});
  }

  function renderReply(reply) {
    setState("talking");
    currentSteps = Array.isArray(reply.steps) ? reply.steps : [];
    say(reply.message || "Here's how:", currentSteps);

    if (reply.goalComplete) {
      appendDone(reengageLine());
      finishTask();
      return;
    }
    // Point at the first step that resolves to a live element — by id, or by label if
    // the model described the target in text instead of giving an id (CHANGE 3).
    const idx = currentSteps.findIndex((s) => resolveStep(s));
    if (idx >= 0) highlightStep(idx);
    else setTimeout(() => returnToRest(), 2200);
  }

  // ---------- proactive error help (CHANGE 7) ----------
  function scheduleErrorCheck() {
    clearTimeout(errorTimer);
    errorTimer = setTimeout(maybeOfferErrorHelp, 1200);
  }
  function detectErrorText() {
    // Conservative: only role=alert / aria-live=assertive surfaces. Read visible text
    // only — never field values.
    for (const n of document.querySelectorAll('[role="alert"], [aria-live="assertive"]')) {
      if (n.closest("#piedpiper-root") || !isElemVisible(n)) continue;
      const t = clean(n.textContent);
      if (t.length > 2 && t.length < 300) return t;
    }
    return "";
  }
  function maybeOfferErrorHelp() {
    if (!enabled || limitedMode || sensitiveActive || busy || !errorOffer) return;
    const t = detectErrorText();
    if (!t || t === lastErrorText) return;
    lastErrorText = t;
    errorOffer._text = t;
    errorOffer.querySelector(".pp-err-text").textContent = "Looks like something went wrong here — want me to help?";
    errorOffer.hidden = false;
    setState("talking");
  }
  function onErrorHelp() {
    const t = errorOffer._text || "";
    errorOffer.hidden = true;
    const q = `I'm seeing this message on the page: "${truncate(t, 160)}". How do I resolve it?`;
    ask({ type: savedGoal ? "PP_CONTINUE" : "PP_ASK", question: q });
  }

  // ---------- sensitive / navigation hooks ----------
  function onSensitiveEnter() {
    sensitiveActive = true;
    PP.pageReader.pause();
    clearHighlights();
    setState("covering-eyes");
  }
  function onSensitiveLeave() {
    sensitiveActive = false;
    if (!limitedMode) PP.pageReader.resume();
    setState("idle");
  }
  function onSpaNavigate() {
    clearHighlights();
    returnToRest();
    lastErrorText = "";
    scheduleErrorCheck();
    if (savedGoal && !limitedMode) maybeAutoContinue();
  }
  async function onBfcacheRestore() {
    clearHighlights();
    await restoreGoal();
  }

  function maybeAutoContinue() {
    clearTimeout(autoContinueTimer);
    autoContinueTimer = setTimeout(() => {
      if (busy || sensitiveActive || limitedMode || !savedGoal) return;
      if (location.href === lastAskUrl) return;
      ask({ type: "PP_CONTINUE", question: "" });
    }, 900);
  }

  // ---------- journey restore ----------
  async function restoreGoal() {
    try {
      const res = await sendBg({ type: "PP_GET_GOAL" });
      if (res && res.ok && res.goal) {
        savedGoal = res.goal;
        continueWrap.hidden = false;
        shadow.getElementById("pp-continue").textContent = "▶ Continue: " + truncate(res.goal, 34);
        if (!limitedMode) {
          if (res.sameOrigin) {
            say("Picking up where we left off — “" + truncate(res.goal, 60) + "”…", []);
            maybeAutoContinue();
          } else {
            say("Looks like you came here to “" + truncate(res.goal, 60) + "” — tap Continue and I'll help on this page 🙂", []);
          }
        }
        return true;
      }
    } catch (_) {}
    return false;
  }

  // ---------- minimize + drag + position memory ----------
  // Minimize collapses the PANEL to the FAB; the floating character stays visible.
  function setMinimized(min) {
    panel.hidden = min;
    fab.hidden = !min;
    persistUI({ min });
  }
  function setMinimizedSilent(min) {
    panel.hidden = min;
    fab.hidden = !min;
  }

  let uiState = { left: null, top: null, min: false };
  async function restoreUI() {
    const got = await storageGet(["ppUI", "ppChar"]);
    if (got.ppUI) uiState = Object.assign(uiState, got.ppUI);
    if (uiState.left != null && uiState.top != null) applyPosition(uiState.left, uiState.top);
    setMinimizedSilent(!!uiState.min);

    restPos = clampPos(got.ppChar && got.ppChar.left != null ? got.ppChar : defaultRest());
    setCharXY(restPos.left, restPos.top, false);
    setState("idle");
  }
  function persistUI(patch) {
    uiState = Object.assign(uiState, patch || {});
    storageSet({ ppUI: uiState });
  }
  function applyPosition(left, top) {
    panel.style.left = left + "px";
    panel.style.top = top + "px";
    panel.style.right = "auto";
    panel.style.bottom = "auto";
  }

  // Panel drag (by its header) — independent of the character.
  function initPanelDrag(header) {
    let dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
    header.addEventListener("pointerdown", (e) => {
      if (e.target.closest("#pp-header-btns")) return;
      dragging = true;
      header.classList.add("pp-dragging");
      const r = panel.getBoundingClientRect();
      ox = r.left; oy = r.top; sx = e.clientX; sy = e.clientY;
      header.setPointerCapture(e.pointerId);
    });
    header.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const w = panel.offsetWidth, h = panel.offsetHeight;
      applyPosition(
        clamp(ox + (e.clientX - sx), 4, window.innerWidth - w - 4),
        clamp(oy + (e.clientY - sy), 4, window.innerHeight - h - 4)
      );
    });
    const end = () => {
      if (!dragging) return;
      dragging = false;
      header.classList.remove("pp-dragging");
      const r = panel.getBoundingClientRect();
      persistUI({ left: Math.round(r.left), top: Math.round(r.top) });
    };
    header.addEventListener("pointerup", end);
    header.addEventListener("pointercancel", end);
  }

  // Character drag — independent of the panel; sets a new remembered resting spot.
  function initCharDrag() {
    let dragging = false, moved = false, sx = 0, sy = 0, ox = 0, oy = 0;
    traveler.addEventListener("pointerdown", (e) => {
      dragging = true;
      moved = false;
      ox = charPos.left; oy = charPos.top; sx = e.clientX; sy = e.clientY;
      traveler.classList.add("pp-dragging");
      traveler.setPointerCapture(e.pointerId);
    });
    traveler.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
      const p = clampPos({ left: ox + dx, top: oy + dy });
      charPos = p;
      traveler.style.transform = `translate(${Math.round(p.left)}px, ${Math.round(p.top)}px)`;
    });
    const end = () => {
      if (!dragging) return;
      dragging = false;
      traveler.classList.remove("pp-dragging");
      if (moved) {
        pointing = false;
        pointTarget = null;
        clearTimeout(walkTimer);
        callout.hidden = true;
        traveler.classList.remove("pp-below");
        restPos = { ...charPos };
        storageSet({ ppChar: restPos });
        setState("idle");
      }
    };
    traveler.addEventListener("pointerup", end);
    traveler.addEventListener("pointercancel", end);
  }

  // ---------- first-run hint ----------
  async function maybeShowHint() {
    const got = await storageGet(["ppSeen"]);
    if (got.ppSeen || !hintChip) return;
    hintChip.hidden = false;
  }
  function dismissHint() {
    if (hintChip && !hintChip.hidden) hintChip.hidden = true;
    storageSet({ ppSeen: true });
  }

  // ---------- build UI ----------
  function buildUI() {
    host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText = "all: initial; position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483647; pointer-events: none;";
    (document.documentElement || document.body).appendChild(host);
    shadow = host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = PANEL_CSS;
    shadow.appendChild(style);

    overlayLayer = document.createElement("div");
    overlayLayer.id = "pp-overlay";

    panel = document.createElement("div");
    panel.id = "pp-panel";
    panel.innerHTML = `
      <div id="pp-header">
        <span id="pp-title">PiedPiper</span>
        <div id="pp-header-btns">
          <button id="pp-showall" title="Show all steps at once">⊞</button>
          <button id="pp-clear" title="Start over (clear this task)">↺</button>
          <button id="pp-settings" title="Settings">⚙</button>
          <button id="pp-min" title="Minimize">—</button>
        </div>
      </div>
      <div id="pp-body"><div id="pp-bubble"><div id="pp-bubble-inner"></div></div></div>
      <div id="pp-error-offer" hidden><span class="pp-err-text"></span><button id="pp-err-yes">Yes</button><button id="pp-err-no">No</button></div>
      <div id="pp-hint" hidden>💡 Try: “help me upload a video”</div>
      <div id="pp-continue-wrap" hidden><button id="pp-continue">▶ Continue</button></div>
      <div id="pp-input-row">
        <input id="pp-input" type="text" placeholder="What do you want to do here?" autocomplete="off" spellcheck="false" />
        <button id="pp-send" title="Ask PiedPiper">➤</button>
      </div>
      <div id="pp-foot">I only guide — I never click or type for you.</div>`;

    fab = document.createElement("div");
    fab.id = "pp-fab";
    fab.hidden = true;
    fab.title = "Open PiedPiper";
    fab.textContent = "🧭";

    shadow.appendChild(overlayLayer);
    shadow.appendChild(panel);
    shadow.appendChild(fab);

    // The character lives on its own fixed layer at all times (free-floating).
    traveler = document.createElement("div");
    traveler.id = "pp-traveler";
    charMount = document.createElement("div");
    charMount.id = "pp-charmount";
    callout = document.createElement("div");
    callout.id = "pp-callout";
    callout.hidden = true;
    traveler.appendChild(charMount);
    traveler.appendChild(callout);
    shadow.appendChild(traveler);
    const d0 = defaultRest(); // place it sensibly before restoreUI loads the saved spot
    restPos = d0;
    setCharXY(d0.left, d0.top, false);

    bubbleInner = shadow.getElementById("pp-bubble-inner");
    inputEl = shadow.getElementById("pp-input");
    continueWrap = shadow.getElementById("pp-continue-wrap");
    hintChip = shadow.getElementById("pp-hint");
    errorOffer = shadow.getElementById("pp-error-offer");

    // wire events
    shadow.getElementById("pp-send").addEventListener("click", onSubmit);
    inputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        onSubmit();
      }
    });
    shadow.getElementById("pp-min").addEventListener("click", () => setMinimized(true));
    fab.addEventListener("click", () => setMinimized(false));
    shadow.getElementById("pp-settings").addEventListener("click", () => sendBg({ type: "PP_OPEN_OPTIONS" }).catch(() => {}));
    shadow.getElementById("pp-clear").addEventListener("click", clearConversation);
    shadow.getElementById("pp-showall").addEventListener("click", showAllSteps);
    shadow.getElementById("pp-continue").addEventListener("click", onContinue);
    shadow.getElementById("pp-err-yes").addEventListener("click", onErrorHelp);
    shadow.getElementById("pp-err-no").addEventListener("click", () => { errorOffer.hidden = true; });
    hintChip.addEventListener("click", () => {
      inputEl.value = "help me upload a video";
      inputEl.focus();
      dismissHint();
    });
    initPanelDrag(shadow.getElementById("pp-header"));
    initCharDrag();

    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("pp:locationchange", onSpaNavigate);
    window.addEventListener("pageshow", (e) => { if (e.persisted) onBfcacheRestore(); });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && (activeHighlights.length || pointing)) {
        clearHighlights();
        bubbleInner.querySelectorAll(".pp-step.pp-active").forEach((li) => li.classList.remove("pp-active"));
        returnToRest();
      }
    });
  }

  // rAF-throttled: keep highlights + the pointing character glued to their targets,
  // coalesced to one update per frame.
  function onViewportChange() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      positionHighlights();
      if (pointing) followTarget(false);
    });
  }

  // Called by the page reader's MutationObserver (no rebuild) — reposition + watch for
  // dynamically-rendered error surfaces.
  function onMutate() {
    onViewportChange();
    scheduleErrorCheck();
  }

  // ---------- boot ----------
  function onStorageChanged(changes, area) {
    if (area !== "local" || !changes.enabled) return;
    enabled = changes.enabled.newValue !== false;
    if (enabled && !built) boot();
    else if (host) host.style.display = enabled ? "" : "none";
  }

  async function boot() {
    if (built) {
      if (host) host.style.display = "";
      return;
    }
    if (isExcludedPage()) return;
    built = true;

    limitedMode = detectAuthPage();
    buildUI();
    PP.character.mount(charMount);
    setState("idle");

    PP.sensitive.start({ onEnter: onSensitiveEnter, onLeave: onSensitiveLeave });
    if (!limitedMode) PP.pageReader.start(onMutate);

    await restoreUI();

    const restored = await restoreGoal();
    if (limitedMode) {
      say("Sign in first, then I can help 🙂", [
        { text: "This looks like a login page, so I'm in safe mode — I read no fields and send nothing out here." },
      ]);
    } else if (!restored) {
      say("Hi! I'm PiedPiper 👋 Tell me what you'd like to do on this page and I'll point the way — you stay in control.", []);
      maybeShowHint();
    }
    if (!limitedMode) scheduleErrorCheck();
  }

  function start() {
    chrome.storage.onChanged.addListener(onStorageChanged);
    storageGet(["enabled"]).then((cfg) => {
      enabled = cfg.enabled !== false;
      if (enabled) boot();
    });
  }

  start();
})();
