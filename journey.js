// journey.js
// Per-tab "what is the user trying to do" memory (Feature 8).
//
// Stored in chrome.storage.session (NOT service-worker RAM) so it survives the worker
// being suspended, a page refresh, and back/forward. chrome.storage.session is wiped
// automatically on browser restart, which is exactly the behavior we want.
//
// The goal travels WITH the tab across origins, and is copied into child tabs the page
// opens, so a multi-site flow isn't forgotten at the origin boundary — e.g. "make an
// API key" hopping from aistudio.google.com to console.cloud.google.com (often in a new
// tab). We store INTENT only: the goal, a short progress note, and the origin we last
// guided on — never element ids, because ids are reassigned on every page build. The
// stored origin lets the content script tell "same page, keep going" from "we just
// landed on a new site" and confirm before continuing there. Only the background worker
// touches this.

const PREFIX = "ppGoal:";
const IDLE_MS = 15 * 60 * 1000; // 15-minute idle timeout

function keyFor(tabId) {
  return `${PREFIX}${tabId}`;
}

export async function getGoal(tabId) {
  if (tabId == null) return null;
  const k = keyFor(tabId);
  const got = await chrome.storage.session.get(k);
  const rec = got[k];
  if (!rec) return null;
  if (Date.now() - (rec.updatedAt || 0) > IDLE_MS) {
    await chrome.storage.session.remove(k);
    return null;
  }
  return rec; // { goal, progress, origin, updatedAt }
}

export async function setGoal(tabId, { goal, progress, origin }) {
  if (tabId == null || !goal) return null;
  const k = keyFor(tabId);
  const prev = (await chrome.storage.session.get(k))[k] || {};
  const rec = {
    goal,
    progress: progress != null ? progress : prev.progress || "",
    origin: origin != null ? origin : prev.origin || "",
    updatedAt: Date.now(),
  };
  await chrome.storage.session.set({ [k]: rec });
  return rec;
}

export async function clearGoal(tabId) {
  if (tabId == null) return;
  await chrome.storage.session.remove(keyFor(tabId));
}

// Tab closed → drop its goal.
export async function clearTab(tabId) {
  if (tabId == null) return;
  await chrome.storage.session.remove(keyFor(tabId));
}

// A page opened a new tab (link / target=_blank / window.open / "open in new tab").
// Copy the opener's goal so the journey continues in the child tab. Respects the idle
// timeout (via getGoal) and never clobbers a goal the child tab somehow already has.
export async function inheritGoal(openerTabId, newTabId) {
  if (openerTabId == null || newTabId == null) return null;
  const src = await getGoal(openerTabId);
  if (!src || !src.goal) return null;
  const destKey = keyFor(newTabId);
  const existing = (await chrome.storage.session.get(destKey))[destKey];
  if (existing && existing.goal) return null;
  const rec = {
    goal: src.goal,
    progress: src.progress || "",
    origin: src.origin || "",
    updatedAt: Date.now(),
  };
  await chrome.storage.session.set({ [destKey]: rec });
  return rec;
}
