# PiedPiper — MVP Build Plan & Claude Code Prompt

A friendly animated character that lives on any web page, understands what's on
the screen, and **helps the user do things themselves** — it explains and points,
it never clicks or automates anything.

---

## TL;DR — the decisions

| Question | Decision | Why |
|---|---|---|
| How does PiedPiper "see" the page? | **Accessibility tree + interactive elements (DOM), not screenshots** | Cheap (plain text → works with free models), fast, and it can point to *real* elements. |
| How does it get onto every site? | **Chrome extension (Manifest V3)** | Only way to work on websites you don't own. |
| What's the "brain"? | **Any OpenAI-compatible LLM. Default = Groq free tier.** Swap by changing API key + base URL + model. | Free to run now, future-proof later. |
| The character? | **Placeholder art, but a full state machine** (idle, walk, think, talk, point, cover-eyes). | Real art drops in later without touching the logic. |
| The golden rule | **Guide only. Never click, type, submit, or automate.** | This is your whole product idea. |
| Remember a goal across pages? | **Per-tab journey memory** — survives refresh, back/forward, and minimize; each tab/site isolated. | Multi-page tasks (log in → compose → send) feel continuous. |
| Token cost | **Minimal by design** — one call returns all steps; following them is free; re-calls only on user action. | Stays comfortably inside free-tier limits. |

---

## 1. Recommendation: DOM vs Visual vs Hybrid

You have three ways for PiedPiper to understand a page. Here's the honest comparison
for *your* case (help-only, free models, must work everywhere):

| Approach | What it is | Cost / Speed | Can point to elements? | Verdict |
|---|---|---|---|---|
| **Screenshots + vision model** | Send an image of the page, let a vision model "look" | Slow, token-heavy, weak on free tiers, sends pixels (privacy) | Hard (must map pixels → element) | ❌ Overkill for MVP |
| **Raw DOM** | Dump the page's HTML | Huge & noisy, blows past free token limits | Yes, but messy | ⚠️ Only if filtered |
| **Accessibility tree + interactive elements** ✅ | The browser's *semantic* view: every button, link, field, heading — with its role + label | Small, plain text, cheap, fast | **Yes, precisely** | ✅ **Recommended** |

### Why the accessibility tree wins

The browser already computes a clean, semantic map of the page — the same one
screen readers use. It lists exactly the things a user **can do** (roles like
`button`, `link`, `textbox`, `checkbox`) along with each element's label. It is:

- **Small & text-based** → fits comfortably in free-model context windows.
- **Fast & cheap** → no images, no giant HTML blobs.
- **Actionable** → because each item maps to a real element, PiedPiper can walk
  over and *highlight* it ("click the **Submit** button — it's right here 👇").
- **Privacy-friendly** → you only read roles and labels, never the values users type.

**The core idea — the "element map."** On each page, build a compact list like this
and send *only this* (plus the user's question) to the LLM:

```json
[
  { "id": "e1", "role": "link",    "label": "My Account" },
  { "id": "e2", "role": "button",  "label": "Pay Bill" },
  { "id": "e3", "role": "textbox", "label": "Search invoices" },
  { "id": "e4", "role": "button",  "label": "Download statement" }
]
```

The LLM answers using these `id`s; the extension highlights the matching real
elements on screen. Clean, cheap, and it works on any site.

> **Future upgrade (not MVP):** add an optional screenshot step *only* for pages
> built on `<canvas>` or weird custom widgets that have no accessibility info.
> Keep the architecture ready for it, but don't build it yet.

---

## 2. Architecture

### Components (Manifest V3 Chrome extension)

```
┌─────────────────────────────────────────────────────────────┐
│  CONTENT SCRIPT  (injected into every page)                   │
│  • Renders PiedPiper UI inside a Shadow DOM (won't break site)│
│  • pageReader.js  → builds the element map (a11y + interactive)│
│  • sensitive.js   → detects password/card/PIN fields          │
│  • character.js   → animated character + state machine        │
│  • Highlights & "points" at elements when guiding             │
└───────────────▲───────────────────────────┬──────────────────┘
                │ {question, url, elementMap} │ {message, steps[]}
                │                             ▼
┌───────────────┴───────────────────────────────────────────────┐
│  BACKGROUND SERVICE WORKER                                      │
│  • llmClient.js → ONE place that calls the LLM                  │
│  • Builds the prompt, sends element map + question, parses JSON │
│  • Reads config (key/baseURL/model) from chrome.storage        │
└───────────────▲────────────────────────────────────────────────┘
                │ reads settings
┌───────────────┴────────────────────────────────────────────────┐
│  OPTIONS PAGE                                                     │
│  • Provider label, Base URL, API Key, Model name                 │
│  • "Test connection" button + on/off toggle                      │
└──────────────────────────────────────────────────────────────────┘
```

### Data flow (one question)

```mermaid
flowchart LR
    U[User types a goal] --> C[Content script grabs element map]
    C --> B[Background worker]
    B --> L[LLM (OpenAI-compatible)]
    L --> B
    B --> C2[Content script]
    C2 --> P[PiedPiper walks, points, shows steps]
    P -.->|user does it themselves| U
```

### File structure for Claude Code to produce

```
piedpiper/
├── manifest.json          # MV3 config, content script on <all_urls>
├── background.js          # service worker; calls LLM
├── content.js             # injects UI, orchestrates everything
├── content.css            # styles (scoped inside Shadow DOM)
├── pageReader.js          # DOM/a11y → element map
├── sensitive.js           # detect sensitive fields → cover eyes
├── character.js           # character render + state machine
├── llmClient.js           # provider-agnostic LLM calls
├── journey.js             # per-tab goal memory (survives refresh/nav/minimize)
├── options.html / options.js  # settings UI
├── assets/piedpiper.svg   # placeholder character art
└── README.md              # how to load & configure
```

### Character state machine (placeholder art, real states)

A single `setState(name)` function swaps the character's look. Triggers:

| State | When | Look (placeholder) |
|---|---|---|
| `idle` | Doing nothing | Gentle bob / breathing |
| `walking` | Moving across screen to an element | Legs move, slides over |
| `thinking` | Waiting for the LLM | "…" bubble, taps chin |
| `talking` | Showing the answer | Mouth moves, speech bubble |
| `pointing` | Indicating an element | Arm points + element highlighted |
| `covering-eyes` | Sensitive field focused | Hands over eyes 🙈 |
| `minimized` | User hid it | Small tab on screen edge |

Keep the *art* behind one render layer so a designer's sprite sheet or Lottie file
can replace the placeholder later without touching any logic.

### Sensitive-field protection (the "close eyes" feature)

This is both adorable **and** a real trust feature. When the focused element looks
sensitive, PiedPiper covers its eyes, stops reading the page, and **never captures
those values** (you don't read input values at all — only labels/roles).

Detect sensitive when the focused field matches any of:

- `input[type="password"]`
- `autocomplete` = `current-password`, `new-password`, `cc-number`, `cc-csc`, `cc-exp`, `one-time-code`
- `name` / `id` / `placeholder` / `aria-label` matching: `password|passcode|pin|ssn|social|card|cvv|cvc|account|routing|secret|otp`

On focus → `covering-eyes` + pause. On blur → back to `idle`.

### LLM layer (swap models by changing config only)

All providers below speak the same **OpenAI-compatible** format, so `llmClient.js`
is the *only* file that touches the network. To change models, the user just edits
the Base URL + API Key + Model in the options page — no code changes.

```js
// llmClient.js — the entire provider contract
POST {baseURL}/chat/completions
Headers: { Authorization: "Bearer {apiKey}", "Content-Type": "application/json" }
Body:    { model, messages, temperature: 0.3, response_format: { type: "json_object" } }
// → read choices[0].message.content, JSON.parse it
```

### Journey memory & token budget (per-tab)

A multi-page goal (e.g. *log in → click Compose → send*) needs PiedPiper to
remember what you're trying to do as the page changes — without burning tokens.

**How memory is scoped.** The goal is stored by the background worker in
`chrome.storage.session`, keyed by **`tabId` + origin**. That means:

- Two different portals (or two tabs) each get their own slot — they never mix.
- It lives in `chrome.storage`, **not** in the service worker's RAM, so it
  survives the worker being suspended, a **page refresh**, **back/forward**, and
  **minimizing** the widget, tab, or window.
- It's cleared on tab close, when the tab navigates to a *different* site, on
  browser restart, and after an **idle timeout** (so a stale goal doesn't resume).

**Store the intent, not element IDs.** Element `data-pp-id`s are reassigned every
time a page is built, so memory holds the *goal + progress* (e.g. "send an email;
signed in already"). After any refresh or navigation, PiedPiper re-reads the page
and re-finds targets fresh by role + label — never points at a stale element.

**Token rules (this is the whole cost model).**

- One LLM call returns the **full step list** for the current page; highlighting and
  walking through those steps is **local DOM work = zero tokens.**
- Rebuilding the element map (on DOM changes) is **local and never calls the LLM.**
- A new call fires **only on a real trigger** — the user asking, or tapping
  "continue" — *not* on raw DOM mutations. (Optional: also on a major navigation,
  heavily debounced.) For "send an email" that's ~1–3 calls for the whole journey.
- Keep the **system prompt byte-identical** every call so providers cache it
  (cached tokens are cheaper and don't count against free-tier limits).
- Cap the element map (~40–60 visible interactive elements, short labels), ask for
  **terse JSON**, and set a low output token cap.

---

## 3. The Claude Code prompt (copy–paste this)

> Paste everything in the box below straight into Claude Code.

```
Build a Chrome extension (Manifest V3) called "PiedPiper".

CONCEPT
PiedPiper is a friendly animated character that appears on EVERY website and helps
the visitor do things on that page. It is a GUIDE, not an automator.
HARD RULE: PiedPiper must NEVER click, type, submit, fill forms, or automate
anything. It only explains, points to elements, and highlights them. The user
always performs the actual actions themselves.

TECH
- Manifest V3. Content script runs on <all_urls>. Background service worker.
- Manifest permissions: "storage" (settings + per-tab journey memory) and "tabs"
  (read sender.tab.id, clean up on tab close); host_permissions: <all_urls>.
  Do NOT request the "cookies" permission — PiedPiper never touches cookies.
- Plain modern JavaScript (no heavy framework). Inject all UI inside a Shadow DOM
  so the host site's CSS can never break it, with a very high z-index.
- The floating UI must be draggable and remember its position; include a minimize
  button.

FEATURE 1 — On-page UI
Render a small floating panel containing:
- The PiedPiper character (see Feature 4).
- A text input with placeholder "What do you want to do here?" + a send button.
- A speech-bubble area that shows PiedPiper's reply: a short friendly message plus
  a numbered list of steps.

FEATURE 2 — Understand the page (DO NOT use screenshots)
Create pageReader.js that builds a compact "element map" of what the user can do.
Walk the DOM for interactive + landmark elements (links, buttons, inputs, selects,
textareas, [role], headings, nav/main landmarks). For each VISIBLE element output:
  { id, role, label, type }
- id: a short id you assign (e.g. "e1"); also stamp it on the real element via a
  data attribute (data-pp-id) so it can be found again to highlight.
- label: the accessible name (aria-label, associated <label>, text content, alt,
  placeholder, or title — best available).
- NEVER read or store the VALUE a user has typed into any field.
Cap the list (~40-60 most relevant, prefer in-viewport; keep labels short) to keep
tokens low. Rebuild on load, on DOM changes (debounced MutationObserver), on SPA
route changes (hook history.pushState/replaceState + listen for popstate), and on
back/forward restore (the pageshow / bfcache event). IMPORTANT: rebuilding the map
is LOCAL and must NEVER trigger an LLM call by itself.

FEATURE 3 — Chat flow
When the user submits a question:
1. Content script collects { question, pageTitle, url, elementMap } PLUS any saved
   journey goal for this tab (see Feature 8), and sends it to the background worker.
2. Background worker (llmClient.js) calls the LLM and returns JSON:
   { "message": string,
     "steps": [ { "text": string, "elementId": string|null } ],
     "goalComplete": boolean }
3. Content script shows the message + numbered steps. For each step with an
   elementId, find the real element (via data-pp-id), scroll it into view, draw a
   highlight outline + a numbered badge, and have PiedPiper "walk" over and point
   to it. Highlight the current step as the user reads. Showing steps and
   highlighting are LOCAL and cost NO further LLM calls. Always resolve elements
   from the CURRENT element map — never a stale id from a previous page.
Use this exact LLM system prompt:
"You are PiedPiper, a friendly, playful on-page guide. You help the user do things
THEMSELVES on the current web page. You NEVER perform actions, click, type, or
automate — you only explain and point. You are given the page title, URL, a list of
elements (each with an id, role, and label), and optionally the user's ongoing GOAL
plus what they have already completed. Answer with a short friendly message and an
ordered list of clear, simple steps. When a step refers to a specific element,
include its id. Only use ids from the provided list; never invent ids. If the goal
cannot be finished on this page yet, give the achievable next step here (for example
'sign in first') instead of refusing. Set goalComplete to true only when the goal is
fully done. Be concise. Respond ONLY as JSON:
{\"message\": string, \"steps\": [{\"text\": string, \"elementId\": string|null}], \"goalComplete\": boolean}"

FEATURE 4 — The character (placeholder art, full state machine)
Create character.js with a single setState(name) function and these states:
idle (gentle bob), walking (slides toward an element), thinking (shown while waiting
for the LLM), talking (shows the reply), pointing (arm out toward a highlighted
element), covering-eyes (hands over eyes), minimized.
Use a SIMPLE placeholder SVG character for now, but keep all art behind one render
layer so a real sprite sheet or Lottie file can replace it later without changing
logic. Animate with CSS where possible.

FEATURE 5 — Sensitive-field protection (privacy + cute)
Create sensitive.js. When the focused element is sensitive, immediately call
setState("covering-eyes"), pause page reading, and never include that field in the
element map or any network call. Sensitive = input[type=password], OR
autocomplete in {current-password,new-password,cc-number,cc-csc,cc-exp,one-time-code},
OR name/id/placeholder/aria-label matching:
password|passcode|pin|ssn|social|card|cvv|cvc|account|routing|secret|otp.
On blur, return to idle.

FEATURE 6 — Settings (swappable LLM)
Create options.html + options.js. Fields saved to chrome.storage.local:
  providerLabel, baseURL, apiKey, model.
Pre-fill defaults for Groq (free):
  baseURL = https://api.groq.com/openai/v1
  model   = llama-3.3-70b-versatile
Add a "Test connection" button and a global on/off toggle.

FEATURE 7 — LLM client (one place, provider-agnostic)
Create llmClient.js. It is the ONLY file that makes network calls. Use the
OpenAI-compatible chat completions format so any provider works by changing config:
  POST {baseURL}/chat/completions
  headers: Authorization: "Bearer {apiKey}", Content-Type: application/json
  body: { model, messages, temperature: 0.3, response_format: {type:"json_object"} }
Parse choices[0].message.content as JSON. Handle errors gracefully and, if the JSON
isn't valid, fall back to showing the raw text as the message.

FEATURE 8 — Journey memory (per-tab; survives refresh / navigation / minimize)
Create journey.js so multi-page tasks (e.g. log in, then compose, then send) continue.
- Store the goal in chrome.storage.session, keyed by `${tabId}:${origin}` (the
  background worker knows tabId from sender.tab.id). Do NOT keep it only in the
  service worker's RAM — storage is what survives suspension, refresh, and back/forward.
- Save the GOAL plus a short progress note (e.g. "send an email; signed in"). Store
  INTENT, never element ids (ids are reassigned on every page build).
- On every content-script injection (load, refresh, navigation, bfcache restore),
  ask the background for this tab's saved goal and restore the widget + state.
- Continue the journey on a new page by DEFAULT only when the user taps a "Continue"
  button (cheapest). Optionally auto-continue on a real navigation, heavily debounced.
  NEVER continue/re-call on raw DOM mutations.
- Clear the goal when: goalComplete is true; the tab is closed (chrome.tabs.onRemoved);
  the tab navigates to a different origin; the browser restarts; or an idle timeout
  passes (e.g. 15 minutes).
- Isolation: every tab and every site keeps its own goal and must never read another's.

FEATURE 9 — Token-minimal LLM usage (keep this strict)
- One LLM call returns ALL steps for the current page; walking/highlighting them is
  local and costs nothing.
- Re-call the LLM ONLY on a user action (submit or "Continue"); optionally also on a
  real navigation, heavily debounced. NEVER call it when the MutationObserver fires.
- Keep the system prompt byte-identical on every call so the provider can cache it;
  put only the changing data (page + goal) in the user message.
- Cap the element map (~40-60 items, short labels), request terse JSON, and set a low
  output cap (e.g. max_tokens ~400).

FEATURE 10 — Limited mode on auth / login pages
Detect auth pages (host like accounts.google.com / login. / signin., or a page whose
main fields are a username + password). There, PiedPiper enters LIMITED mode: it may
show generic guidance ("Sign in first, then I can help"), but reads NO fields and
sends NOTHING to the LLM. This is stricter than the cover-eyes rule (Feature 5),
which still applies to any sensitive field on any page.

GRACEFUL BEHAVIOR
- If no API key is set, PiedPiper says "Set me up first 🙂" and opens the options page.
- On any LLM/network error, show a friendly message, not a stack trace.
- Never act on a page while a sensitive field is focused.
- On auth/login pages, stay in limited mode: no field reading, no LLM calls.
- When goalComplete is true, clear the tab's saved goal and return to idle.

DELIVERABLES
All files above (including journey.js) plus a README.md explaining how to load the
unpacked extension in chrome://extensions and how to paste a free Groq API key.
Include the placeholder character SVG. Make sure it loads and runs end-to-end, and
verify two things: (1) the saved goal survives a page refresh, and (2) no LLM call
ever fires from a DOM mutation — only from the user submitting or tapping Continue.
```

---

## 4. Run it for free (LLM setup)

The MVP works with **free** API tiers. Recommended default is **Groq** — it's free,
needs no credit card, is very fast, and is fully OpenAI-compatible.

| Provider | Base URL | Good free model | Notes |
|---|---|---|---|
| **Groq** ✅ default | `https://api.groq.com/openai/v1` | `llama-3.3-70b-versatile` | Free, no card, ~320 tok/s. Limits ~30 req/min, 1,000 req/day. |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.0-flash` | ~1,500 req/day free, 1M-token context. |
| OpenRouter | `https://openrouter.ai/api/v1` | various `:free` models | One key → many models. |
| Ollama (local) | `http://localhost:11434/v1` | `llama3.1` | 100% free & private, runs on your machine. |

**To switch models later:** open the extension's options page and change the Base
URL + API Key + Model. No code changes needed — that's the whole point of the
`llmClient.js` design.

---

## 5. Intentionally NOT in the MVP (do later)

- Voice / talking out loud.
- Screenshot/vision fallback for canvas-only apps.
- Cross-device / cross-browser sync of the journey memory (MVP memory is per-tab, local).
- Polished character art (sprite sheet / Lottie).
- Per-site customization, analytics, multi-language.

Keeping these out is what makes the MVP buildable in one pass — the architecture
above already leaves room for each of them.

---

### Sources (free-LLM verification, June 2026)
- [Groq free tier limits & OpenAI-compatible base URL — TokenMix](https://tokenmix.ai/blog/groq-api-access-2026-free-tier-rate-limits)
- [Groq rate limits — Groq Docs](https://console.groq.com/docs/rate-limits)
- [Best free LLM APIs 2026: Gemini, Groq, OpenRouter — Costbench](https://costbench.com/best/best-llm-api-with-free-tier/)
- [Free LLM APIs compared — OpenRouter](https://openrouter.ai/blog/tutorials/free-llm-apis-compared/)
