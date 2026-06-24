// llmClient.js
// The ONLY file in the extension that touches the network (Feature 7). It now talks to
// the PiedPiper PYTHON BACKEND (backend/server.py) instead of the LLM provider directly:
// the backend holds the provider key and owns the (cacheable) system prompt. Swap
// providers by editing backend/.env — no extension changes.

export const DEFAULTS = {
  backendURL: "http://localhost:8000",
  token: "",
  enabled: true,
};

export async function getConfig() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  const cfg = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) {
    if (stored[k] !== undefined && stored[k] !== null) cfg[k] = stored[k];
  }
  return cfg;
}

function trimBase(url) {
  return String(url || "").trim().replace(/\/+$/, "");
}

function err(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// Defensive shape guard for the backend's reply (the backend already normalizes, but
// we never trust a network payload blindly).
function coerceReply(obj) {
  const steps = Array.isArray(obj.steps)
    ? obj.steps
        .filter((s) => s && typeof s.text === "string")
        .map((s) => ({
          text: s.text,
          elementId: typeof s.elementId === "string" && s.elementId ? s.elementId : null,
        }))
    : [];
  return {
    message: typeof obj.message === "string" ? obj.message : "",
    steps,
    goalComplete: obj.goalComplete === true,
  };
}

// payload = { question, pageTitle, url, elementMap, goal, progress }
export async function callLLM(payload) {
  const cfg = await getConfig();
  if (cfg.enabled === false) throw err("DISABLED", "PiedPiper is switched off.");

  const headers = { "Content-Type": "application/json" };
  if (cfg.token) headers.Authorization = "Bearer " + cfg.token;

  let res;
  try {
    res = await fetch(trimBase(cfg.backendURL) + "/guide", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
  } catch (_) {
    throw err("BACKEND_DOWN", "Couldn't reach the PiedPiper backend. Is it running?");
  }

  let data = null;
  try {
    data = await res.json();
  } catch (_) {}

  if (!res.ok) {
    const code = data && data.error ? data.error.code : "HTTP_" + res.status;
    const message = data && data.error ? data.error.message : "Backend error (" + res.status + ").";
    throw err(code, message);
  }
  return coerceReply(data || {});
}

// Options "Test connection" → GET {backendURL}/health (routed through the background so
// this stays the only networking file in the extension).
export async function testConnection(override) {
  const cfg = { ...(await getConfig()), ...(override || {}) };
  const base = trimBase(cfg.backendURL);
  if (!base) return { ok: false, message: "Set the backend URL first." };

  const headers = {};
  if (cfg.token) headers.Authorization = "Bearer " + cfg.token;

  let res;
  try {
    res = await fetch(base + "/health", { headers });
  } catch (_) {
    return { ok: false, message: "Couldn't reach the backend at " + base + ". Start it: python backend/server.py" };
  }
  if (!res.ok) return { ok: false, message: "Backend responded " + res.status + " at /health." };

  let j = {};
  try {
    j = await res.json();
  } catch (_) {}
  if (!j.hasKey) return { ok: false, message: "Backend is up, but no API key is set. Add PP_API_KEY to backend/.env." };
  return { ok: true, message: `Connected to backend ✓ — ${j.provider || "provider"} / ${j.model || "model"}.` };
}
