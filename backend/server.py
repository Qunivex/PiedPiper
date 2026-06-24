#!/usr/bin/env python3
"""PiedPiper Python backend.

The browser extension sends the page context here; this server holds the LLM provider
key and makes the actual model call, returning the structured guide JSON. The extension
never sees the key.

Zero third-party dependencies — Python standard library only.

Run:
    python server.py

Configure via backend/.env (copy .env.example) or environment variables:
    PP_API_KEY, PP_BASE_URL, PP_MODEL, PP_PORT, PP_TOKEN, PP_PROVIDER_LABEL
"""

import hashlib
import json
import os
import re
import sys
import urllib.error
import urllib.request
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))


# --------------------------------------------------------------------------- config
def load_env():
    """Load backend/.env (if present), then let real environment variables win."""
    cfg = {}
    env_path = os.path.join(HERE, ".env")
    if os.path.isfile(env_path):
        with open(env_path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, val = line.split("=", 1)
                cfg[key.strip()] = val.strip().strip('"').strip("'")
    for key in ("PP_API_KEY", "PP_BASE_URL", "PP_MODEL", "PP_MODEL_FAST", "PP_PORT", "PP_TOKEN", "PP_PROVIDER_LABEL"):
        if os.environ.get(key):
            cfg[key] = os.environ[key]
    return cfg


CFG = load_env()
BASE_URL = (CFG.get("PP_BASE_URL") or "https://api.groq.com/openai/v1").rstrip("/")
API_KEY = CFG.get("PP_API_KEY") or ""
# Tiered models: a fast, cheap model for short/simple asks; a stronger model for long or
# complex flows. Both are configurable; the system prompt is byte-identical either way.
MODEL = CFG.get("PP_MODEL") or "llama-3.3-70b-versatile"
MODEL_FAST = CFG.get("PP_MODEL_FAST") or "llama-3.1-8b-instant"
PORT = int(CFG.get("PP_PORT") or "8000")
TOKEN = CFG.get("PP_TOKEN") or ""
PROVIDER_LABEL = CFG.get("PP_PROVIDER_LABEL") or "Groq (free)"

# Small in-memory response cache so re-asking the same screen (re-tapping Continue,
# re-asking) returns instantly without hitting the provider. Keyed on a hash of
# (model, url, goal, question, elementMap). Bounded LRU.
_CACHE = OrderedDict()
_CACHE_MAX = 256

# IMPORTANT: byte-identical to the spec's system prompt so the provider can cache it.
SYSTEM_PROMPT = """You are PiedPiper, a friendly, playful on-page guide. You help the user do things THEMSELVES on the current web page. You NEVER perform actions, click, type, or automate — you only explain and point. You are given the page title, URL, a list of elements (each with an id, role, and label), and optionally the user's ongoing GOAL plus what they have already completed. Answer with a short friendly message and an ordered list of clear, simple steps. When a step refers to a specific element, include its id. Only use ids from the provided list; never invent ids. If the goal cannot be finished on this page yet, give the achievable next step here (for example 'sign in first') instead of refusing. Set goalComplete to true only when the goal is fully done. Be concise. Respond ONLY as JSON:
{"message": string, "steps": [{"text": string, "elementId": string|null}], "goalComplete": boolean}"""


# ------------------------------------------------------------------------- LLM call
class LlmError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def build_user_message(p):
    """The only part that changes between calls (keeps the system prompt cacheable)."""
    goal = p.get("goal")
    progress = p.get("progress")
    lines = [
        "PAGE: " + (p.get("pageTitle") or "(untitled)"),
        "URL: " + (p.get("url") or ""),
        "GOAL: " + (goal if goal else "(none yet)"),
        "PROGRESS: " + (progress if progress else "(none)"),
        "ELEMENTS:",
    ]
    for el in p.get("elementMap") or []:
        label = " ".join(str(el.get("label") or "").split())[:80]
        typ = ("/" + el["type"]) if el.get("type") else ""
        sec = (" — " + " ".join(str(el.get("section")).split())[:40]) if el.get("section") else ""
        lines.append(f"{el.get('id')} [{el.get('role') or ''}{typ}] {label}{sec}")
    lines.append("QUESTION: " + (p.get("question") or goal or ""))
    return "\n".join(lines)


def pick_model(p):
    """Fast model for short/simple asks; stronger model for long or complex flows."""
    goal = p.get("goal") or p.get("question") or ""
    n = len(p.get("elementMap") or [])
    if len(goal) <= 80 and n <= 40:
        return MODEL_FAST
    return MODEL


def cache_key(model, p):
    h = hashlib.sha256()
    h.update(model.encode("utf-8"))
    for field in ("url", "goal", "question"):
        h.update(("\x1f" + str(p.get(field) or "")).encode("utf-8"))
    for el in p.get("elementMap") or []:
        h.update(("\x1e%s|%s|%s|%s" % (el.get("id"), el.get("role"), el.get("label"), el.get("section"))).encode("utf-8"))
    return h.hexdigest()


def friendly_http(status, detail):
    if status in (401, 403):
        return "The provider rejected the API key (check PP_API_KEY in backend/.env)."
    if status == 404:
        return "Provider endpoint not found (check PP_BASE_URL)."
    if status == 429:
        return "Provider rate limit reached. Wait a moment and try again."
    if status >= 500:
        return f"Provider server error ({status}). Try again shortly."
    return f"Provider request failed ({status})" + (f": {detail}" if detail else "") + "."


def call_provider(messages, model):
    if not API_KEY:
        raise LlmError("NO_KEY", "No API key configured. Set PP_API_KEY in backend/.env.")
    body = json.dumps(
        {
            "model": model,
            "messages": messages,
            "temperature": 0.3,
            "response_format": {"type": "json_object"},
            "max_tokens": 400,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        BASE_URL + "/chat/completions",
        data=body,
        headers={"Authorization": "Bearer " + API_KEY, "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            j = json.loads(e.read().decode("utf-8"))
            detail = (j.get("error") or {}).get("message", "")
        except Exception:
            pass
        raise LlmError("HTTP_%d" % e.code, friendly_http(e.code, detail))
    except urllib.error.URLError:
        raise LlmError("NETWORK", "Couldn't reach the provider. Check your connection or PP_BASE_URL.")
    content = (((data.get("choices") or [{}])[0]).get("message") or {}).get("content")
    if not isinstance(content, str):
        raise LlmError("EMPTY", "The model returned an empty reply.")
    return content


def normalize_reply(content):
    """Parse the model JSON; fall back to raw text as the message if needed."""
    parsed = None
    try:
        parsed = json.loads(content)
    except Exception:
        m = re.search(r"\{[\s\S]*\}", content)
        if m:
            try:
                parsed = json.loads(m.group(0))
            except Exception:
                parsed = None
    if not isinstance(parsed, dict):
        return {"message": content.strip()[:600], "steps": [], "goalComplete": False}
    steps = []
    if isinstance(parsed.get("steps"), list):
        for s in parsed["steps"]:
            if isinstance(s, dict) and isinstance(s.get("text"), str):
                eid = s.get("elementId")
                steps.append({"text": s["text"], "elementId": eid if isinstance(eid, str) and eid else None})
    return {
        "message": parsed["message"] if isinstance(parsed.get("message"), str) else "",
        "steps": steps,
        "goalComplete": parsed.get("goalComplete") is True,
    }


def guide(payload):
    model = pick_model(payload)
    key = cache_key(model, payload)
    if key in _CACHE:
        _CACHE.move_to_end(key)
        return _CACHE[key]

    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": build_user_message(payload)},
    ]
    reply = normalize_reply(call_provider(messages, model))

    _CACHE[key] = reply
    _CACHE.move_to_end(key)
    while len(_CACHE) > _CACHE_MAX:
        _CACHE.popitem(last=False)
    return reply


def status_page():
    """Friendly page for GET / so visiting the backend in a browser confirms it's up."""
    key_status = "set ✅" if API_KEY else "NOT SET ❌ — add PP_API_KEY to backend/.env"
    return (
        '<!doctype html><html><head><meta charset="utf-8">'
        "<title>PiedPiper backend</title><style>"
        "body{font-family:system-ui,-apple-system,sans-serif;background:#f6f5fc;color:#1f1640;max-width:560px;margin:40px auto;padding:0 16px}"
        ".card{background:#fff;border:1px solid #d9d4f3;border-radius:14px;padding:22px 24px;box-shadow:0 10px 30px rgba(31,22,64,.12)}"
        "h1{margin:0 0 6px;font-size:20px}.ok{color:#1c8c4a;font-weight:700}"
        "code{background:#ece9fb;padding:1px 6px;border-radius:5px}table{border-collapse:collapse;margin:14px 0}"
        "td{padding:3px 10px 3px 0}a{color:#5b4bd6}</style></head><body><div class=\"card\">"
        "<h1>\U0001F9ED PiedPiper backend</h1>"
        '<p class="ok">● Running — this is the backend, not a website.</p>'
        "<p>The Chrome extension talks to this server; there's no page to browse here.</p>"
        "<table>"
        "<tr><td>Provider</td><td><b>%s</b></td></tr>"
        "<tr><td>Model</td><td><b>%s</b></td></tr>"
        "<tr><td>Fast model</td><td><b>%s</b></td></tr>"
        "<tr><td>API key</td><td><b>%s</b></td></tr>"
        "<tr><td>Token</td><td><b>%s</b></td></tr>"
        "</table>"
        '<p>Health JSON: <a href="/health">/health</a> &nbsp;·&nbsp; Guide endpoint: <code>POST /guide</code></p>'
        "</div></body></html>"
    ) % (PROVIDER_LABEL, MODEL, MODEL_FAST, key_status, ("required" if TOKEN else "none"))


# ------------------------------------------------------------------------ HTTP layer
class Handler(BaseHTTPRequestHandler):
    server_version = "PiedPiper/1.0"

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Max-Age", "86400")

    def _json(self, status, obj):
        payload = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self._cors()
        self.end_headers()
        self.wfile.write(payload)

    def _html(self, status, html):
        payload = html.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self._cors()
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, fmt, *args):
        sys.stderr.write("[pp] " + (fmt % args) + "\n")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/":
            return self._html(200, status_page())
        if path == "/health":
            return self._json(
                200,
                {
                    "ok": True,
                    "provider": PROVIDER_LABEL,
                    "model": MODEL,
                    "modelFast": MODEL_FAST,
                    "hasKey": bool(API_KEY),
                    "needsToken": bool(TOKEN),
                },
            )
        return self._json(404, {"error": {"code": "NOT_FOUND", "message": "Not found."}})

    def _token_ok(self):
        if not TOKEN:
            return True
        return self.headers.get("Authorization", "") == "Bearer " + TOKEN

    def do_POST(self):
        if self.path.split("?")[0] != "/guide":
            return self._json(404, {"error": {"code": "NOT_FOUND", "message": "Not found."}})
        if not self._token_ok():
            return self._json(401, {"error": {"code": "UNAUTHORIZED", "message": "Bad or missing token."}})
        try:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b"{}"
            payload = json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            return self._json(400, {"error": {"code": "BAD_REQUEST", "message": "Invalid JSON body."}})
        try:
            return self._json(200, guide(payload))
        except LlmError as e:
            status = 401 if e.code == "NO_KEY" else 502
            sys.stderr.write("[pp] guide error: %s — %s\n" % (e.code, e.message))
            return self._json(status, {"error": {"code": e.code, "message": e.message}})
        except Exception as e:  # never leak a stack trace to the client
            sys.stderr.write("[pp] guide crashed: %r\n" % (e,))
            return self._json(500, {"error": {"code": "ERROR", "message": "Backend error: %s" % e}})


def main():
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print("PiedPiper backend listening on http://127.0.0.1:%d" % PORT)
    print("  provider : %s" % PROVIDER_LABEL)
    print("  base URL : %s" % BASE_URL)
    print("  model    : %s" % MODEL)
    print("  fast     : %s" % MODEL_FAST)
    print("  api key  : %s" % ("set" if API_KEY else "NOT SET — add PP_API_KEY to backend/.env"))
    print("  token    : %s" % ("required" if TOKEN else "none"))
    print("Press Ctrl+C to stop.")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")


if __name__ == "__main__":
    main()
