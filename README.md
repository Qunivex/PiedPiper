# 🧭 PiedPiper

A friendly animated character that appears on **every website** and helps you do
things **yourself**. PiedPiper is a **guide, not an automator**.

> **Hard rule:** PiedPiper **never** clicks, types, submits, fills forms, or automates
> anything. It only explains, points to elements, and highlights them. *You* always
> perform the actual actions.

It "sees" the page through the accessibility/DOM tree (no screenshots) — the **whole**
interactive tree, including custom `<div>`-based buttons, menus, and upload dropzones,
not just native controls. It sends a small, **relevance-ranked** text **element map** to
a **local Python backend**, which calls a swappable LLM and returns the steps. A
**free-floating character** then walks across the page and points at the right buttons
and links, and walks back to its resting spot when done.

### Highlights

- **Free-floating character** — lives on its own always-on-page layer, not inside the
  chat panel. Drag it anywhere; its spot is remembered separately from the panel's.
- **Comprehensive perception** — reads native *and* custom/`<div>` controls (role,
  `jsaction`, `onclick`, `tabindex`, `contenteditable`, `aria-*`), each tagged with its
  landmark/heading **section**, ranked by relevance to your goal so big pages stay fast.
- **Points at anything** — if the model's element id is stale or it named a target by
  text, PiedPiper fuzzy-matches the live page by accessible name and still points.
- **Cross-page memory** — your goal follows you across navigations, popups, and new
  tabs (even cross-origin) until it's done; the character reappears on the new page.
- **Native file-picker handoff** — at the one spot the browser can't see (the OS file
  dialog), PiedPiper points at the trigger and hands off cleanly, then picks back up.

## Architecture

```
 Browser (extension)                         Your machine
┌───────────────────────────┐   POST /guide  ┌──────────────────────────┐   HTTPS   ┌──────────┐
│ content.js  (UI, highlight)│ ─────────────▶ │ backend/server.py        │ ────────▶ │ LLM      │
│ pageReader.js (element map)│   {question,   │  • holds PP_API_KEY       │  OpenAI-  │ provider │
│ background.js (journey mem)│    elementMap, │  • owns the system prompt │  compat   │ (Groq…)  │
│ llmClient.js (only fetch)  │ ◀───────────── │  • calls the provider     │ ◀──────── │          │
└───────────────────────────┘ {message,steps}└──────────────────────────┘           └──────────┘
```

The **API key never enters the browser** — it lives in `backend/.env`. The extension
only talks to your local backend.

---

## What's in the box

**Extension (load this folder unpacked):**

| File | Role |
|---|---|
| `manifest.json` | Manifest V3 (content scripts on `<all_urls>`, background service worker) |
| `background.js` | Service worker — routes calls + owns per-tab journey memory |
| `llmClient.js` | **The only file that makes network calls** — POSTs to the Python backend |
| `journey.js` | Per-tab goal memory that travels across origins + child tabs (`chrome.storage.session`) |
| `pageReader.js` | Builds the relevance-ranked element map from the whole DOM, on demand (100% local) |
| `vendor/dom-accessibility-api.js` | Small dependency-free W3C accessible-name computation (no network, no model) |
| `sensitive.js` | Detects password/card/PIN fields → cover eyes, never read them |
| `character.js` | SVG character + state machine (`setState`) |
| `content.js` | Shadow-DOM UI, free-floating character, highlights, chat flow, journey restore |
| `mainWorldHook.js` | Tiny page-world shim so SPA `pushState` route changes are detected |
| `options.html` / `options.js` | Settings (backend URL, optional token, on/off, Test) |
| `assets/piedpiper.svg` | Standalone copy of the character art |

**Backend (`backend/`):**

| File | Role |
|---|---|
| `server.py` | Zero-dependency Python server (`/guide`, `/health`). Holds the key, calls the LLM |
| `.env.example` | Copy to `.env` and add your key / provider settings |
| `run.bat` | Windows convenience launcher |

The backend uses **only the Python standard library** — no `pip install`, no framework.

---

## Step 1 — Get a free LLM key (Groq, recommended)

1. Go to **https://console.groq.com/keys** (free, no credit card).
2. **Create API Key** and copy it (starts with `gsk_...`).

---

## Step 2 — Configure and start the Python backend

You need Python 3.8+ (`python --version`).

```bash
cd backend
copy .env.example .env       # Windows  (macOS/Linux: cp .env.example .env)
```

Open `backend/.env` and paste your key:

```
PP_API_KEY=gsk_your_key_here
```

Then run it (leave this terminal open):

```bash
python server.py
```

You should see:

```
PiedPiper backend listening on http://127.0.0.1:8000
  provider : Groq (free)
  model    : llama-3.3-70b-versatile
  api key  : set
```

> On Windows you can also just double-click `backend/run.bat`.
> Each `/guide` request prints a `[pp] ... "POST /guide"` log line — handy for the
> token-budget check below.

---

## Step 3 — Load the extension (unpacked)

1. Open **`chrome://extensions`** (Chrome/Edge/Brave/Arc).
2. Turn on **Developer mode** (top-right).
3. Click **Load unpacked** and select this **`PiedPiper`** folder (the one with
   `manifest.json` — *not* the `backend` subfolder).

> Re-loading after edits: click the **↻ reload** icon on the PiedPiper card, then
> **refresh any open tab** (content scripts only inject into pages opened/refreshed
> after the extension loads).

---

## Step 4 — Point the extension at the backend

1. Click the PiedPiper toolbar icon (or right-click → **Options**).
2. **Backend URL** is pre-filled as `http://localhost:8000` (leave it unless you
   changed `PP_PORT`). Leave **Access token** blank unless you set `PP_TOKEN`.
3. Click **Test connection** → expect *"Connected to backend ✓ — Groq (free) / llama-3.3-70b-versatile."*
4. **Save** and make sure the toggle says **on**.

---

## Step 5 — Use it

1. Open any normal site (e.g. `https://en.wikipedia.org`).
2. The PiedPiper panel appears bottom-right and the character floats nearby. Drag the
   panel by its header; drag the character anywhere. Minimize the panel with **—** (the
   character stays visible).
3. Type a goal like *"find the search box"* and press **Enter**.
4. PiedPiper replies with a short message + numbered steps, the character **walks over**
   and **points**, and the element is **highlighted**. Click any step to re-point;
   click **⊞** to highlight every step at once for a bird's-eye view.
5. As you perform each step, PiedPiper checks it off (✓) and advances to the next.
   Press **Esc** to clear highlights and send the character back to rest.
6. You do the clicking. PiedPiper just guides.

**Multi-page journeys:** your goal is remembered per tab and **follows you** — across
navigations, into popups, and into new tabs the page opens (even on a different origin,
e.g. an auth redirect or an upload CDN) until the task is done, the tab closes, or it
idles out (15 min). On a brand-new site it shows a **▶ Continue** button; on the same
site you were just guided on it picks up automatically. Either way it only re-asks the
backend on a real action or navigation — never on a DOM change.

**Native file pickers:** when the next step opens your computer's file dialog (e.g. a
YouTube upload), PiedPiper points at the trigger and hands off — *"your file picker will
open, choose your file there, and I'll pick up once it's selected"* — then resumes when
the upload UI updates. It never tries to drive the OS dialog.

---

## Privacy & safety behaviors

- **Key stays on your machine:** the provider key lives in `backend/.env` and is sent
  only from the backend to the provider. The browser never holds it.
- **Cover-eyes (any page):** focus a password / card / CVV / PIN / OTP field and
  PiedPiper covers its eyes 🙈, pauses page reading, and excludes that field from the
  element map and every request.
- **Limited mode (login pages):** on auth pages (e.g. `accounts.google.com`,
  `login.*`, `signin.*`, or a username+password form) PiedPiper reads **no** fields and
  sends **nothing** to the backend.
- **No values, ever:** PiedPiper reads element roles and labels only — never the text
  you've typed into a field.
- **No `cookies` permission.** Extension permissions are just `storage` + `tabs`.
- The backend binds to **`127.0.0.1`** only (not exposed to your network). Set
  `PP_TOKEN` for an extra shared-secret check if you like.

---

## Token-minimal by design

- **One** backend call returns all steps for the page; walking/highlighting them is
  local and free.
- The backend (and therefore the LLM) is called **only** when you submit a question, tap
  **Continue**, or a real navigation occurs — **never** from DOM mutations, scrolling, or
  rebuilding the map. The element map is built **on demand**, not continuously.
- The whole interactive tree is scanned, then **ranked by lexical relevance** to your
  goal and trimmed to the top ~120 — comprehensive *and* small. No embeddings, no model
  download; just cheap token overlap plus an in-viewport/interactive boost.
- The system prompt is byte-identical every call (cacheable); only the page + goal
  change. Output is capped (`max_tokens` 400).
- **Backend response cache:** re-asking the same screen (re-tapping Continue, re-asking)
  returns instantly from an in-memory cache without hitting the provider.
- **Tiered models:** short/simple asks use a fast model (`llama-3.1-8b-instant`); long or
  complex flows escalate to `llama-3.3-70b-versatile`. Both are set in `backend/.env`.

---

## Verifying the two guarantees

**(1) The saved goal survives a refresh.**
1. On a content-rich page, ask PiedPiper to do something (this sets the goal).
2. Press **F5**.
3. After reload, the panel shows **▶ Continue: &lt;your goal&gt;** (or it picks up
   automatically on the same site). ✔️
   *(It's in `chrome.storage.session`, keyed by `tabId`; the goal travels across origins
   and into child tabs until the task is done.)*

**(2) No LLM call ever fires from a DOM mutation.**
Easiest: watch the **backend terminal**. Scroll the page, open menus, let dynamic
content load — **no** new `[pp] ... "POST /guide"` line appears. Submit a question (or
tap **Continue**) → **exactly one** `POST /guide` line appears. ✔️
*(You can also use the extension's service-worker DevTools → Network and watch for
requests to `localhost:8000/guide`.)*

---

## Swapping providers later

Edit `backend/.env` (examples are in `.env.example`) and restart the backend:

| Provider | `PP_BASE_URL` | `PP_MODEL` |
|---|---|---|
| **Groq** (default) | `https://api.groq.com/openai/v1` | `llama-3.3-70b-versatile` |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.0-flash` |
| OpenRouter | `https://openrouter.ai/api/v1` | a `:free` model |
| Ollama (local) | `http://localhost:11434/v1` | `llama3.1` |

No extension changes needed — that's the point of the backend.

---

## Troubleshooting

- **"I can't reach my Python backend":** the backend isn't running (or wrong port/URL).
  Start it (`python backend/server.py`) and confirm **Backend URL** matches `PP_PORT`.
- **"Backend has no API key":** add `PP_API_KEY` to `backend/.env` and restart it.
- **401 from the provider:** re-copy the key into `backend/.env`; check `PP_BASE_URL`.
- **Panel doesn't appear:** refresh the tab. It won't appear on `chrome://` pages, the
  Chrome Web Store, or other extensions' pages.
- **Nothing highlights:** the model may not have tied a step to an on-page element, or
  it scrolled away — click the step text to re-point.
- **Changed `PP_PORT`?** Update **Backend URL** in the extension options to match.
