# PiedPiper — Upgrade Prompt for Claude Code

> Paste this whole file into Claude Code from inside the PiedPiper repo. It upgrades the
> existing Manifest V3 extension; it does **not** start from scratch.

---

You are upgrading an existing Chrome extension (Manifest V3) called **PiedPiper**. The repo
already works end-to-end. Current architecture (do not relearn it from zero — this is ground
truth):

- `pageReader.js` — content script. `build()` walks the DOM and returns a **flat** array of
  `{ id, role, label, type }`, capped at `MAX_ITEMS = 50`, sorted in-viewport-first. `resolve(id)`
  maps an id back to a live element. A debounced `MutationObserver` rebuilds it.
- `content.js` — orchestrator. Builds a Shadow-DOM UI (`#piedpiper-root`), draws highlight rings
  + numbered badges, and a single character that **docks inside the panel** (`#pp-char-slot`) and
  reparents onto `#pp-traveler` only while pointing. Talks to the background worker.
- `background.js` — service worker. Routes `PP_ASK`/`PP_CONTINUE` to `llmClient`, owns journey memory.
- `journey.js` — per-tab, per-origin goal memory in `chrome.storage.session`, keyed `ppGoal:${tabId}:${origin}`, 15-min idle timeout.
- `llmClient.js` — the only file that calls the network; POSTs to the local Python backend.
- `backend/server.py` — holds the provider key, owns the cacheable system prompt, calls the LLM
  (Groq default, `llama-3.3-70b-versatile`), returns `{ message, steps:[{text, elementId}], goalComplete }`.

## HARD RULES — preserve all of these. Do not regress them.

1. **Guide only.** PiedPiper NEVER clicks, types, submits, fills, or automates. It explains,
   points, and highlights. The user performs every action.
2. **Privacy.** Never read or transmit the *value* a user typed into any field. Read roles and
   labels only. Keep the cover-eyes behavior (`sensitive.js`) and limited mode on auth pages.
   The larger element scan in CHANGE 2 must STILL exclude sensitive fields and never read values.
3. **Token budget.** One backend call returns all steps for the current view. Highlighting and
   walking are local and free. Re-call the LLM ONLY on a user action (submit / Continue) or a real
   navigation — NEVER from a DOM mutation, scroll, or rebuild.
4. **Shadow DOM.** All PiedPiper UI stays inside `#piedpiper-root`'s shadow root with a very high
   z-index, and never appears in the element map.

Implement the following changes. Each lists its goal, the files to touch, and acceptance criteria.

---

## CHANGE 1 — The character is a free-floating agent, not a chat-box occupant

**Goal:** Decouple the character from the panel. It lives on its own always-on-page layer, idles
at a resting spot, walks to elements to point, and returns. The chat panel becomes a separate,
text-only surface.

**Files:** `content.js`, `character.js` (CSS in `PANEL_CSS`).

- Remove the in-panel character slot (`#pp-char-slot`) as the character's home. Mount the character
  permanently on a dedicated fixed layer (reuse/rename `#pp-traveler`) at a high z-index, with
  `pointer-events` enabled only on the character itself (so it's draggable but doesn't block the page).
- Idle behavior: the character rests at a remembered screen position (default bottom-right, offset
  from the panel). On `pointing`, it walks to the target and shows its callout; afterward it walks
  back to its resting spot (not into the panel).
- The character is **independently draggable**; persist its position in `chrome.storage.local`
  (separate key from the panel's `ppUI`). The panel is also draggable, as today.
- The speech bubble + numbered steps still render in the panel; the panel may be minimized to the
  FAB while the character remains visible. Minimizing PiedPiper entirely hides both.

**Acceptance:** At rest, the character sits free on the page, never inside the panel. Dragging the
panel does not move the character and vice-versa. Both positions survive a refresh.

---

## CHANGE 2 — Comprehensive perception: see the whole interactive tree, including `<div>`s

**Goal:** "If I ask it to help upload a video on YouTube, it should read the complete tree and be
able to point at everything." Today `build()` is viewport-biased, capped at 50, and skips
non-semantic elements. Fix all three — without sending thousands of nodes (see CHANGE 4 for how
this stays fast).

**Files:** `pageReader.js`, plus a vendored library.

- **Widen the candidate set** beyond native interactive tags to catch custom/`<div>`-based controls.
  Add to the selector / candidate test: `[role]`, `[onclick]`, `[tabindex]:not([tabindex="-1"])`,
  `[draggable="true"]`, `[contenteditable]`, `[jsaction]` (Google/YouTube use this heavily),
  `[aria-haspopup]`, `[aria-expanded]`, `[data-*]` click hooks, and any element whose computed
  `cursor` is `pointer`. Include upload **dropzones** (elements containing or labeling a file input,
  or with dropzone ARIA). YouTube's upload button, the dropzone, and most menu items are custom
  elements / divs — they must appear in the map.
- **Spec-faithful names.** Replace the hand-rolled `labelOf()` accessible-name logic with the W3C
  Accessible Name & Description computation by vendoring **`dom-accessibility-api`** (a small JS
  library — tens of KB, **no model, no download for the user**) as `vendor/dom-accessibility-api.js`
  and using its `computeAccessibleName` / role helpers. If adding it as a module is awkward in this
  no-bundler setup, port its accessible-name algorithm inline. This gives good labels for divs and
  custom elements that the current heuristic misses. Keep the existing value-never-read guarantee.
- **Add a `section` field** to each map item: the nearest landmark or heading context
  (`nav`/`main`/`header`/`footer`/`[role=region]`/closest preceding `h1-3`). This grounds the LLM
  without sending a nested tree. Final item shape: `{ id, role, label, type, section }`.
- **Scan the whole document, not just the viewport.** Drop the hard in-viewport bias for the scan
  itself; in-viewport still wins ties in ranking (CHANGE 4), but offscreen-yet-relevant controls
  (e.g., a Publish button further down the upload flow) must be eligible.
- Still exclude: our own UI, hidden/`aria-hidden`/`display:none`/zero-size elements, and **all
  sensitive fields** (unchanged privacy rule).

**Acceptance:** On YouTube Studio's upload flow, the map includes the Create button, "Upload video",
the dropzone div, "Select files", and the title/visibility/Publish controls — each with a sensible
label and `section`.

---

## CHANGE 3 — Point at ANY step target, even one the model half-named

**Goal:** Every step PiedPiper produces with a target must actually highlight something on screen,
including plain `<div>`s, and including cases where the model's `elementId` is stale or it described
a target by text instead of id.

**Files:** `pageReader.js` (`resolve`), `content.js` (`highlightStep`).

- Keep id-based `resolve(id)` as the primary path.
- Add a **label-fallback resolver**: if `resolve(id)` returns null, fuzzy-match the step's text /
  the model's intended label against the live DOM's accessible names (case-insensitive, trimmed,
  startsWith/contains, then nearest-by-section) and highlight the best match. So even if the element
  wasn't in the capped map or the page re-rendered, PiedPiper still points.
- Highlighting must work for arbitrary elements (the ring already uses `getBoundingClientRect`);
  ensure divs/custom elements scroll into view and get the ring + badge like native controls.

**Acceptance:** Force a stale/missing id and confirm the step still highlights the correct on-page
element by label. A div-based dropzone highlights correctly.

---

## CHANGE 4 — Comprehensive but FAST: on-demand, cached, relevance-ranked

**Goal:** Reading the whole tree must not make it slow ("loading still feels lazy"). Resolve the
tension: scan broadly, then send only what's relevant, computed lazily and cached. No embeddings,
no model download.

**Files:** `pageReader.js`, `content.js`, `backend/server.py`.

- **Build on demand, not continuously.** Only run a full `build()` when the user submits, taps
  Continue, or a real navigation occurs. The `MutationObserver` must NOT trigger rebuilds on its own;
  keep it only to (a) reposition highlights and (b) mark the cached map dirty. Wrap any background
  refresh in `requestIdleCallback`. (This already must never call the LLM — keep that.)
- **Relevance pre-filter (lexical, free).** After the broad scan, rank candidates by a cheap lexical
  score between the user's goal/question and each element's `label`+`section` (token overlap; boost
  in-viewport and interactive roles). Send the top **N (raise the cap to ~100–120)** to the backend,
  not all nodes. This keeps the prompt small and focused even on huge pages. No embedding model.
- **Cheaper visibility checks.** Replace per-node `getComputedStyle` with fast checks first
  (`offsetParent === null`, `getClientRects().length`), and use an `IntersectionObserver` for
  in-viewport detection instead of measuring every node. Batch DOM reads to avoid layout thrash.
- **rAF-throttle** `positionHighlights()` / traveler repositioning on scroll/resize (coalesce to one
  update per frame).
- **Backend response cache** in `server.py`: key on a hash of `(model, elementMap, goal, url)`; return
  the cached reply for identical asks (re-tapping Continue, re-asking) without hitting the provider.
- **Stream / fast-first.** Render `message` as soon as it's available, then the steps. If practical,
  stream the provider response (SSE) so the first words appear fast.
- **Tiered model.** Default simple/short asks to a fast small model (e.g. `llama-3.1-8b-instant`) and
  escalate to `llama-3.3-70b-versatile` for long/complex flows. Keep the system prompt byte-identical
  either way so it stays cacheable. Make both model names configurable in `backend/.env`.

**Acceptance:** On a large page, time-to-first-step is noticeably faster than before; the backend log
shows exactly one `/guide` per user action; re-asking the same screen returns instantly from cache.

---

## CHANGE 5 — Memory and the character survive child pages, popups, and new tabs

**Goal:** "Even if the main page triggers a child page, the memory and the character should still be
there." A task must continue when the flow opens a popup, a new tab, or navigates — until it's done.

**Files:** `background.js`, `journey.js`, `content.js`.

- **Carry the goal to child tabs/popups.** In `background.js`, listen to `chrome.tabs.onCreated`; if
  the new tab has an `openerTabId` with an active goal, copy that goal into the new tab's journey slot
  so the child page resumes the same task. Also handle `window.open` popups the same way.
- **Persist across navigations within a task, even cross-origin.** Today navigating to a different
  origin clears other-origin goals (`clearTabExceptOrigin`). Relax this: a goal that belongs to an
  **active task** persists across that tab's navigations and its child tabs (regardless of origin)
  until `goalComplete`, tab close, or the idle timeout — common in real flows (auth redirects, upload
  CDNs). Preserve isolation between *unrelated* tabs/tasks: never let one task's goal leak into a tab
  that didn't originate from it.
- **Character continuity.** On each content-script injection (load, SPA route change, bfcache
  restore, and on a freshly opened child tab), restore the journey AND re-mount the free-floating
  character at its remembered position, continuing the task (show ▶ Continue or auto-continue per the
  existing debounced rule). The character should feel like it "followed" the user to the new page.
- **Same-origin child frames (optional, if low-risk):** allow reading elements from same-origin
  iframes so widgets hosted in a frame are pointable. Cross-origin iframes remain a known boundary —
  guide to the frame, note the limit.

**Acceptance:** Start a task that opens a popup/new tab; the character appears there and the task
continues without re-asking from scratch. An unrelated tab shows no goal.

---

## CHANGE 6 — Guide the whole task, start to finish (incl. the native file-picker boundary)

**Goal:** Multi-step flows like a YouTube upload are guided continuously, and PiedPiper degrades
gracefully at the one place the browser can't see.

**Files:** `content.js`, `backend/server.py` (prompt/user-message only — keep it cacheable).

- Strengthen end-to-end continuation: after the user completes the visible steps, if the goal isn't
  complete, surface ▶ Continue (already present) and auto-continue on the real view change (already
  present, debounced) so the flow proceeds page-by-page to completion.
- **Native file-dialog boundary.** When the next step is choosing a file (an `input[type=file]` or a
  "Select files / Upload" trigger), point at the trigger and show a clear handoff message:
  *"Your computer's file picker will open — choose your video there, and I'll pick up once it's
  selected."* Resume guidance when focus returns / the upload UI updates. PiedPiper must not attempt
  to drive the OS dialog (it can't, and guide-only forbids it).
- Make sure step targets that only appear later in the flow (Publish, Visibility) are found via the
  CHANGE 2 broad scan + CHANGE 3 fallback resolver.

**Acceptance:** Walk a full YouTube upload: PiedPiper guides Create → Upload video → dropzone →
Select files (with the handoff message) → title → visibility → Publish, across the modal/steps,
keeping memory throughout.

---

## CHANGE 7 — Demo-quality improvements (add these; they make the demo land)

**Files:** `content.js`, `backend/server.py`, `pageReader.js`.

- **Proactive error help (opt-in default-on for demo).** Detect on-page error/alert surfaces
  (`[role=alert]`, `aria-live="assertive"`, visible toasts/banners with error styling) and have the
  character offer: *"Looks like something went wrong here — want me to help?"* Read only the visible
  error text/codes, never field values. Great demo moment.
- **Visible step progress + verification.** As the user performs each highlighted step (you already
  observe their own interaction in `attachAdvance`), check it off (✓) and advance. After the final
  step, confirm the expected change if detectable. Never perform the step for them.
- **"Show me everything" overview.** A button that highlights ALL current step targets at once with
  numbered badges (1…n) for a bird's-eye view, then lets the user walk through one by one. Visually
  strong in a demo.
- **First-run hint chip.** On first load, show a suggestion like *"Try: 'help me upload a video'."*
- **Esc** clears highlights and returns the character to rest.

**Acceptance:** Each is demoable and none of them clicks/types on the user's behalf.

---

## CHANGE 8 — Fixes / hardening to existing functionality

**Files:** across the extension.

- Ensure the larger CHANGE 2 scan still **dedupes** near-identical labels, caps label length (~80),
  and never includes sensitive fields or input values.
- `detectAuthPage()` should not over-trigger limited mode on normal pages that merely contain a
  stray password field; require the password field to be the page's primary form.
- On navigation / SPA route change, reliably clear stale highlights and re-dock/return the character
  (now that it's free-floating, ensure it doesn't get stranded over a removed element).
- Guard all element access with `isConnected` checks; re-resolve by label if a target detaches mid-flow.
- Keep `chrome.runtime.lastError` handling on every `sendMessage`.
- Friendly, non-stack-trace errors for backend down / no key (already present — keep, and cover the
  new streaming path).

---

## New dependency

- Vendor `dom-accessibility-api` (or an inline port of its accessible-name computation) as
  `vendor/dom-accessibility-api.js`. It is plain JS, no network, no model. Update `manifest.json`
  content-script load order so it loads before `pageReader.js`.

## Verification checklist (do these before you finish)

1. **Guide-only intact:** grep the codebase — no `.click()`, `.value =`, `.submit()`, `dispatchEvent`
   of pointer/keyboard events on page elements. PiedPiper only reads, highlights, and observes.
2. **Privacy intact:** confirm no field values are read or sent, even with the wider scan; sensitive
   fields excluded; cover-eyes + limited mode still fire.
3. **Token budget intact:** exactly one `/guide` per submit/Continue/real-nav; zero on DOM mutation,
   scroll, or rebuild (watch the backend log).
4. **Character is free-floating** at rest and never docks inside the panel.
5. **Points at a div:** on YouTube upload, the dropzone div and custom controls highlight correctly.
6. **Memory survives** a popup/new-tab child page and the character reappears there.
7. **Perf:** time-to-first-step on a large page is faster than before; cache returns instant repeats.

Deliver all edited files plus the vendored library, and update `README.md` with the new behaviors
(free-floating character, comprehensive perception, cross-page memory, native file-picker handoff).
