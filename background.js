// background.js — service worker (ES module).
// Mediates between content scripts and the LLM, and owns journey memory. It is the
// trusted context: the only place that calls the network (via llmClient) and the only
// place that reads/writes chrome.storage.session (via journey).

import { callLLM, testConnection, DEFAULTS } from "./llmClient.js";
import * as journey from "./journey.js";

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch (_) {
    return null;
  }
}

// Seed defaults on first install so the options page shows Groq pre-filled.
chrome.runtime.onInstalled.addListener(async () => {
  const cur = await chrome.storage.local.get(Object.keys(DEFAULTS));
  const seed = {};
  for (const [k, v] of Object.entries(DEFAULTS)) {
    if (cur[k] === undefined) seed[k] = v;
  }
  if (Object.keys(seed).length) await chrome.storage.local.set(seed);
});

// No popup is declared, so a toolbar click opens the settings page.
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

// Clean up a tab's journey memory when it closes (Feature 8).
chrome.tabs.onRemoved.addListener((tabId) => {
  journey.clearTab(tabId);
});

// A page opened a new tab (link / target=_blank / window.open) → carry the journey goal
// into the child tab so a multi-tab flow isn't forgotten. Fires before the new tab's
// content script boots, so the goal is in place when it asks for it (Feature 8).
//
// Only inherit into a GENUINE child page the opener sent the tab to — i.e. a tab that
// opens already pointed at an http(s) destination. A tab the user opened themselves
// (Ctrl+T / the "+" button) to go somewhere unrelated starts on the New Tab Page /
// about:blank, so it's excluded even if Chrome tagged it with an openerTabId.
chrome.tabs.onCreated.addListener((tab) => {
  if (!tab || tab.id == null || tab.openerTabId == null) return;
  const dest = tab.pendingUrl || tab.url || "";
  if (!/^https?:\/\//i.test(dest)) return;
  journey.inheritGoal(tab.openerTabId, tab.id);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender)
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: { code: e && e.code ? e.code : "ERROR", message: (e && e.message) || "Something went wrong." } }));
  return true; // keep the channel open for the async response
});

async function handle(msg, sender) {
  const tabId = sender && sender.tab ? sender.tab.id : null;
  const url = (msg && msg.url) || (sender && sender.tab && sender.tab.url) || "";
  const origin = originOf(url);

  switch (msg && msg.type) {
    case "PP_GET_GOAL": {
      const rec = tabId != null ? await journey.getGoal(tabId) : null;
      // sameOrigin = the page asking is the same site we last guided on. When false, the
      // goal arrived here from another tab/site, so the content script confirms before
      // continuing rather than auto-sending to a brand-new origin.
      return {
        ok: true,
        goal: rec ? rec.goal : null,
        progress: rec ? rec.progress : "",
        origin: rec ? rec.origin || "" : "",
        sameOrigin: !!(rec && origin && rec.origin === origin),
      };
    }

    case "PP_CLEAR_GOAL": {
      if (tabId != null) await journey.clearGoal(tabId);
      return { ok: true };
    }

    case "PP_OPEN_OPTIONS": {
      chrome.runtime.openOptionsPage();
      return { ok: true };
    }

    case "PP_TEST_CONNECTION": {
      const result = await testConnection(msg.config || null);
      return { ok: true, result };
    }

    case "PP_ASK":
    case "PP_CONTINUE": {
      const p = msg.payload || {};
      const rec = tabId != null ? await journey.getGoal(tabId) : null;
      // On a fresh ASK, the user's question becomes the goal. On CONTINUE we reuse the
      // saved goal.
      let goal = rec ? rec.goal : null;
      const progress = rec ? rec.progress : "";
      if (msg.type === "PP_ASK" && p.question) goal = p.question;

      const reply = await callLLM({
        question: p.question || goal || "",
        pageTitle: p.pageTitle || "",
        url,
        elementMap: p.elementMap || [],
        goal,
        progress,
      });

      // Persist or clear the journey based on the result. We store the model's short
      // message as the progress note — intent only, never element ids.
      if (tabId != null) {
        if (reply.goalComplete) {
          await journey.clearGoal(tabId);
        } else if (goal) {
          const note = String(reply.message || "").replace(/\s+/g, " ").trim().slice(0, 140);
          await journey.setGoal(tabId, { goal, progress: note, origin });
        }
      }

      return { ok: true, reply, goal: reply.goalComplete ? null : goal };
    }

    default:
      return { ok: false, error: { code: "UNKNOWN", message: "Unknown request." } };
  }
}
