# PiedPiper — Roadmap: from MVP to a cross-app help layer

*From a Chrome-only guide to a single "help brain" that works on the web, in VS Code,
and on any native desktop app — backed by a knowledge base that actually solves problems.*

---

## 0. The one idea that unlocks everything you asked for

Your MVP already has the right bones. The thing worth seeing clearly is this:

> **The "element map" (`{ id, role, label, type }`) is a surface-agnostic contract.**
> The browser DOM is just *one* way to produce it. Operating-system accessibility
> trees produce the **exact same shape** — `role` and `label` are literally what
> Windows UI Automation and macOS's Accessibility API expose.

That means VS Code, AWS's native tools, Finder, Notes, Snowflake's desktop client —
every target you mentioned — are **not rewrites**. They are new *adapters* that feed the
same backend the same JSON. Your prompt, your journey memory, your privacy rules, and
(soon) your knowledge base get written **once** and reused on every surface.

Hold onto that. The rest of this document is mostly a consequence of it.

What the MVP does well and must not lose:

- **Clean three-part split**: eyes (`pageReader`) → brain (`server.py`) → hands (highlights/character).
- **Guide-only**. It never clicks or types. *This is the product*, not a limitation.
- **Privacy model**: never reads typed values, covers eyes on secure fields, limited mode on auth pages.
- **Token discipline**: one call returns all steps; DOM work is free; re-calls only on user action.

Everything below preserves all four.

---

## 1. Performance tweaks (do these first — cheap, and you said it needs them)

These are grounded in your actual code (`pageReader.js`, `content.js`, `server.py`).

### 1.1 The MutationObserver is doing far more work than correctness requires

In `pageReader.js` you observe the whole document (`childList + subtree + attributes`) and,
on every debounced fire, run a full `document.querySelectorAll(SELECTOR)` and rebuild the
map. On heavy SPAs (Gmail, the AWS console, Snowsight) the DOM mutates constantly, so you
re-scan the entire tree over and over — for a map you only actually *consume* at ask time
(`ask()` calls `PP.pageReader.build()` fresh).

- **Biggest win — build lazily.** You don't need a periodically-rebuilt map for correctness;
  you rebuild on submit anyway. Keep the observer only for *highlight upkeep* and "did the
  targets change," and move the expensive scan to **on-demand** (on ask, on continue, on a
  real navigation). If you keep a background rebuild, gate it behind `requestIdleCallback`
  and skip it entirely while the panel is idle/minimized and no task is active.
- **Kill forced reflows.** `getComputedStyle()` + `getBoundingClientRect()` per candidate is a
  synchronous layout thrash across potentially thousands of nodes. Order checks cheapest-first
  (`el.offsetParent === null` rejects most hidden nodes with no reflow), and use an
  **`IntersectionObserver`** for in-viewport detection instead of measuring every node.
- **Narrow the attribute filter** further and debounce longer (600–800 ms) when no task is active.

### 1.2 Throttle scroll/resize repaint to one update per frame

`content.js` wires `scroll` (capture) + `resize` straight to `positionHighlights()` /
`repositionTraveler()`, each calling `getBoundingClientRect()`. On a long page this fires
hundreds of times a second and competes with the host page. Coalesce with
`requestAnimationFrame` (set a `pending` flag, do the work once per frame, clear it).

### 1.3 Backend: cache, stream, and right-size the model

- **Response cache** in `server.py`: key on `hash(elementMap + goal + url)`. Re-tapping
  Continue or re-asking the same screen should return instantly without a provider round-trip.
- **Stream the reply** (or at least render `message` before `steps`) so the first words appear
  fast. Perceived latency is most of the felt slowness.
- **Tiered models**: default simple asks to a fast small model (e.g. `llama-3.1-8b-instant`)
  and only escalate to the 70B model when the question or page is complex. You keep the
  system prompt byte-identical either way, so caching still holds.

### 1.4 Fewer, better elements beat more elements

Quality of the 50-item map drives both speed *and* answer accuracy. Dedupe near-identical
labels, drop offscreen landmarks, and do a cheap keyword pre-filter against the user's goal
so the most relevant elements survive the cap. Smaller map = faster, cheaper, more accurate.

---

## 2. The architecture pivot — one brain, many eyes

Today, "eyes" and "hands" live inside the Chrome extension and the brain is `server.py`. To
reach VS Code and native apps, **promote the backend to the single brain**, and make every
surface a thin adapter that does two things: *produce an element map* and *render guidance*.

### 2.1 Freeze a stable contract (you're ~90% there)

**Inbound** `POST /guide`:

```jsonc
{
  "surface": "web | vscode | desktop",   // NEW
  "app":     "aws-console",               // NEW: which app/site, drives knowledge + heuristics
  "title":   "S3 buckets",
  "context": "https://… | file:///… | window title",
  "elementMap": [ { "id": "e1", "role": "button", "label": "Create bucket", "type": "…" } ],
  "goal": "...", "progress": "...", "question": "..."
}
```

**Outbound** (unchanged): `{ message, steps: [{ text, elementId|null }], goalComplete }`.

Adding `surface` + `app` is the whole API change. Everything else is reuse.

### 2.2 The surface adapter table

| Surface | "Eyes" — build the element map | "Hands" — render guidance |
|---|---|---|
| **Web** *(you have this)* | DOM / a11y tree (`pageReader.js`) | Shadow-DOM highlight rings + walking character |
| **VS Code** | Extension API: open editors, Explorer tree, Problems panel, Command Palette, Source Control | Editor decorations + `reveal` + small webview character |
| **Native desktop** | OS a11y tree: **UIA** (Windows) / **AXUIElement** (macOS) / AT-SPI2 (Linux) | Transparent click-through overlay drawing rings/badges at reported bounds |

### 2.3 Picture

```mermaid
flowchart TB
    subgraph adapters["Eyes / Hands — thin adapters"]
      W[Web extension<br/>DOM a11y]
      V[VS Code extension<br/>workbench APIs]
      D[Desktop agent<br/>UIA / AXUIElement]
    end
    subgraph brain["Brain — write once, shared"]
      B[server.py contract]
      P[System prompt + privacy policy]
      K[Knowledge base / retrieval]
      J[Journey memory]
    end
    W -- elementMap+goal --> B
    V -- elementMap+goal --> B
    D -- elementMap+goal --> B
    B --> P --> L[LLM provider]
    B --> K
    B --> J
    L -- message+steps --> B
    B -- guidance --> W & V & D
```

The payoff: your privacy rules (no values, cover-eyes, limited mode) become **policy in the
brain**, enforced once for every surface instead of re-implemented three times.

---

## 3. Surface 1 — squeeze the web you already reach (AWS, Snowflake)

Because the **AWS Console, Snowflake (Snowsight), and `vscode.dev` all run in the browser**,
your *current* extension already loads on them today. What's missing is **app-awareness**:
generic "click Settings" guidance is much weaker than guidance that knows "this is the AWS
IAM console."

- **Site profiles**: detect the app by hostname (`console.aws.amazon.com`, `app.snowflake.com`),
  stamp the request with `app`, and load app-specific knowledge + element heuristics.
- This is the on-ramp to the knowledge base (§5) — and it's a few days of work for a big jump
  in usefulness on exactly the apps you named.

---

## 4. Surface 2 — a VS Code companion extension

Desktop VS Code is Electron, but it is **not a browser tab**, so your content script can't
reach it. The answer is a small **VS Code extension** that acts as a PiedPiper adapter. VS
Code in 2026 gives you rich, guide-friendly hooks:

- **Chat Participant API** — register `@piedpiper`; the user asks inside VS Code's own chat.
- **Language Model Tool API** — editor-aware reads (open the Problems panel, find a symbol,
  reveal a file). PiedPiper stays guide-only: it *reveals and decorates*, never edits.
- **Eyes** = the workbench (open editors, Explorer, Problems, Command Palette, Source Control).
  **Hands** = editor decorations + `reveal` + a tiny webview character.
- **Fastest path to a presence inside VS Code**: expose your brain as an **MCP server** the
  user adds to VS Code agent mode. Lower effort than a full extension; good first beachhead.
- Guardrail: highlight the gutter / line / command — **never type into the editor.**

---

## 5. The knowledge base — turning "points at buttons" into "solves my problem"

This is the heart of *"more like a knowledge base that can help people solve these issues,"*
and it's the single highest-leverage feature in this document. Put real weight here.

**The gap today:** PiedPiper only knows what's on the current screen. It can say "click
Resume," but not *"your Snowflake warehouse is suspended — that's why the query hung; resume
it here, and turn on auto-resume so it doesn't recur."* The first is navigation; the second
is **help**.

### 5.1 Shape of the layer

- **Curated playbooks** (plain markdown, in a `knowledge/` folder so non-engineers can write
  them). One file per problem: **problem → likely cause → step-by-step → how to verify it's
  fixed.** Seed set:
  - *AWS*: "S3 Access Denied," "IAM policy won't attach," "EC2 stuck initializing," "billing alarm."
  - *Snowflake*: "warehouse suspended," "role/grant errors," "runaway query cost," "stage/load fails."
  - *VS Code*: "interpreter/venv not found," "extension host crashed," "Git auth," "debugger won't attach."
  - *Generic OS*: printers, network, file permissions, app updates.
- **Ingestion**: chunk playbooks → embed → store. **Recommended local-first stack** (on-brand
  with your privacy story, free, works offline): `sentence-transformers/all-MiniLM-L6-v2`
  (384-dim, fast) into **Chroma** or **`sqlite-vec`** — the "SQLite of vector DBs," zero infra.
  *Optional:* offload embeddings to a hosted endpoint (OpenAI / Voyage / Cohere, or Groq where
  it now exposes one) if you want higher recall and don't mind the network hop.
- **Retrieval at ask time**: embed `question + app + a few salient on-screen labels`, pull
  top-k chunks, and inject them into the **user message** (not the cached system prompt) as a
  `KNOWLEDGE:` block. The model now grounds its steps in real solutions.

### 5.2 The combination *is* the product

> The knowledge base says **what to do**. The live element map says **where it is on this
> exact screen**. Fusing them is the thing nobody else does well — generic chatbots know the
> "what" but can't point; screen-readers know the "where" but not the "what."

### 5.3 It gets smarter over time (your moat)

- **Feedback loop**: 👍/👎 on each answer, logged locally, tells you which playbooks helped and
  where the gaps are — i.e. which playbook to write next.
- **Read on-screen errors** (text and codes, never field values) and feed them to retrieval —
  this alone massively improves answer quality.
- **Team/shared playbooks**: companies author internal runbooks → instant onboarding/support
  tool. (This is a credible commercial wedge.)

---

## 6. Surface 3 — the native desktop agent (the big one you green-lit)

A separate **desktop helper** (system-tray app) that does for native windows what the
extension does for web pages — using the operating system's accessibility tree as its eyes.
This is a genuine new product surface; scope it as its own milestone.

### 6.1 Eyes — read the OS accessibility tree

- **Windows — UI Automation (UIA):** the desktop is the root, app windows are its children;
  walk with `IUIAutomationTreeWalker`, query with `FindFirst`/`FindAll`. Each element exposes
  `Name` (→ your `label`), `ControlType` (→ your `role`), and a bounding rectangle. **That is
  your element map**, verbatim. UIA can read a whole tree in one pass. (Python: `uiautomation`
  / `pywinauto`.) *Start here — it's the friendliest platform.*
- **macOS — Accessibility API (`AXUIElement`):** no single "read the whole tree" call; you read
  attributes per element, but batch them with `AXUIElementCopyMultipleAttributeValues`.
  Reachable from Python via the `ApplicationServices` / `pyobjc` bridge. Requires the user to
  grant **Accessibility** permission (System Settings → Privacy & Security → Accessibility).
- **Linux (later) — AT-SPI2:** works, but per-property reads over D-Bus are slow.

### 6.2 Hands — a transparent overlay

A click-through, always-on-top **overlay window** draws the same highlight ring + numbered
badge + walking character at the screen coordinates UIA/AX report. (Tauri or Electron overlay,
or native.) Same visual language as the web version — it should *feel* like the same PiedPiper.

### 6.3 Brain — unchanged

Same `POST /guide`, with `surface: "desktop"` and `app: "<window/app title>"`. Reuses the
prompt, the knowledge base, journey memory, and privacy policy. No second brain.

### 6.4 Performance reality (important)

Reading a *whole* application tree can take **multiple seconds**. So apply your existing
discipline: read the **foreground window / focused pane only**, cache it, and read **on
demand** (on ask, on focus change) — never continuously. Same one-call-per-action budget as web.

### 6.5 Privacy maps over cleanly

Your no-values rule translates directly: read `Name`/`Role`, never the *value* of secure text
fields (both Windows and macOS flag password fields in the a11y tree). Cover-eyes and limited
mode carry over. The agent must always show **which app it's currently reading** and let the
user pause it per-app from the tray.

### 6.6 Suggested stack

Python core for the eyes (matches your backend; `uiautomation`/`pywinauto` on Windows, `pyobjc`
on macOS) → same local brain → a lightweight overlay for the hands → a tray app to toggle
per-app. Ship **Windows first**, then macOS. A good public reference for the cross-platform
approach is linked in Sources.

---

## 7. Other usefulness upgrades (smaller, high return)

- **Proactive mode (opt-in):** detect error states (a red toast, "Access Denied," a Snowflake
  SQL error code) and offer help unprompted — *"Looks like an IAM error. Want me to walk you
  through it?"* Still guide-only.
- **Verify-the-step:** after the user does a step, confirm the expected change appeared
  (*"✓ warehouse is now Running"*). Turns a list into a guided loop.
- **Voice / TTS** (was deferred): read steps aloud — accessibility win and hands-free.
- **"How did I do X again?" history:** a local, per-app log of solved tasks the user can reopen.
- **Local, opt-in analytics:** which problems recur → where to invest next.

---

## 8. Phased roadmap

Rough effort assumes one focused developer; sequence matters more than the exact numbers.

| Phase | What ships | Why now / depends on | Rough effort |
|---|---|---|---|
| **0 — Perf & polish** | §1 fixes (lazy build, rAF throttle, response cache, streaming, tiered model) | You asked for it; pure win; no dependencies | ~2–4 days |
| **1 — Brain refactor** | `surface`/`app` in the contract, response cache, site-profile hook | Unblocks *every* later surface | ~1 week |
| **2 — Knowledge base v1** | Authoring format, local embed + store, retrieval injection, 15–20 playbooks (AWS/Snowflake/VS Code), 👍/👎 | Biggest usefulness jump; needs Phase 1 | ~1–2 weeks |
| **3 — Web app-awareness** | Site profiles light up AWS + Snowflake with the KB | Cheap once Phases 1–2 land | ~3–4 days |
| **4 — VS Code adapter** | MCP server first, then `@piedpiper` chat participant + decorations | Independent of native; needs Phase 1 | ~1–2 weeks |
| **5 — Native agent (Windows)** | UIA eyes + overlay hands + tray app | The big surface; needs Phase 1 (+ KB ideal) | ~3–4 weeks |
| **6 — Native agent (macOS)** | AXUIElement eyes; reuse overlay + tray | After Windows proves the model | ~2–3 weeks |
| **7 — Proactive + verify + voice** | §7 features, rolling | Ongoing polish | ongoing |

**Dependency spine:** Phase 1 gates 2–6. The knowledge base (Phase 2) is the highest-value
single bet — consider pulling it forward even before VS Code/native if "useful" matters more
than "everywhere." Native desktop (5–6) is the largest single lift.

---

## 9. Risks & guardrails

- **Never break the guide-only promise.** Every new surface will tempt you to "just click it
  for them." Don't. The trust that it *won't* act is the differentiator.
- **Accessibility coverage is uneven.** Canvas apps, custom widgets, and poorly-built Electron
  apps expose thin or wrong a11y data. Need a graceful *"I can't read this screen clearly"*
  fallback — and keep the long-noted screenshot-+-vision path as a last resort only.
- **Native permissions are friction.** macOS Accessibility (and screen-capture for the overlay)
  require explicit grants. Invest in a calm first-run onboarding.
- **Token cost scales with surfaces.** Hold the one-call-per-action discipline everywhere; it's
  what keeps you inside free tiers.
- **Knowledge goes stale.** Playbooks need an owner and a review cadence, or the KB quietly rots.

---

## Sources

- [Cross-platform desktop automation through accessibility APIs — crowecawcaw (May 2026)](https://crowecawcaw.github.io/general/2026/05/30/accessibility-for-computer-use.html)
- [UI Automation overview — Microsoft Learn](https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-msaa)
- [Parsing macOS application UI (AXUIElement) — MacPaw Research](https://research.macpaw.com/publications/how-to-parse-macos-app-ui)
- [Best vector databases for RAG, 2026 — Firecrawl](https://www.firecrawl.dev/blog/best-vector-databases)
- [Top vector databases (Chroma, Qdrant, …) — DataCamp](https://www.datacamp.com/blog/the-top-5-vector-databases)
- [Chat Participant API — VS Code docs](https://code.visualstudio.com/api/extension-guides/ai/chat)
- [Language Model Tool API — VS Code docs](https://code.visualstudio.com/api/extension-guides/ai/tools)
- [MCP developer guide — VS Code docs](https://code.visualstudio.com/api/extension-guides/ai/mcp)
