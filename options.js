// options.js — settings page logic (Feature 6).
// Saves backendURL / token / enabled to chrome.storage.local.
// "Test connection" is routed through the background worker so llmClient stays the
// only file that touches the network.

const DEFAULTS = {
  backendURL: "http://localhost:8000",
  token: "",
  enabled: true,
};

const FIELDS = ["backendURL", "token"];
const $ = (id) => document.getElementById(id);

function setStatus(text, kind) {
  const el = $("status");
  el.textContent = text || "";
  el.className = kind || "info";
}

function reflectToggle() {
  $("onoff").textContent = $("enabled").checked ? "on" : "off";
}

async function load() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  const cfg = { ...DEFAULTS, ...stored };
  for (const f of FIELDS) $(f).value = cfg[f] != null ? cfg[f] : "";
  $("enabled").checked = cfg.enabled !== false;
  reflectToggle();
}

function readForm() {
  const out = {};
  for (const f of FIELDS) out[f] = $(f).value.trim();
  out.enabled = $("enabled").checked;
  return out;
}

async function save() {
  await chrome.storage.local.set(readForm());
  setStatus("Saved ✓", "ok");
  setTimeout(() => setStatus("", "info"), 1800);
}

async function test() {
  setStatus("Testing…", "info");
  const cfg = readForm();
  try {
    const res = await chrome.runtime.sendMessage({ type: "PP_TEST_CONNECTION", config: cfg });
    if (res && res.ok && res.result) {
      setStatus(res.result.message, res.result.ok ? "ok" : "err");
    } else {
      setStatus("Couldn't run the test. Try reloading the extension.", "err");
    }
  } catch (e) {
    setStatus("Couldn't run the test: " + (e && e.message ? e.message : "unknown error"), "err");
  }
}

document.addEventListener("DOMContentLoaded", () => {
  load();

  $("save").addEventListener("click", save);
  $("test").addEventListener("click", test);

  // Persist the on/off toggle immediately so it takes effect without hitting Save.
  $("enabled").addEventListener("change", async () => {
    reflectToggle();
    await chrome.storage.local.set({ enabled: $("enabled").checked });
  });

  $("toggleKey").addEventListener("click", () => {
    const k = $("token");
    const showing = k.type === "text";
    k.type = showing ? "password" : "text";
    $("toggleKey").textContent = showing ? "Show" : "Hide";
  });
});
