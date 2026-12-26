#!/usr/bin/env python3
"""Safe diagnostics for the PiedPiper key/config.

Reveals only the SHAPE of your key (length, prefix, whether it has stray
characters) — NEVER the key itself. Run it from the backend folder:

    python diagnose.py
"""
import os

import server  # reuses the EXACT same config loading the server uses

k = server.API_KEY or ""
env_path = os.path.join(server.HERE, ".env")

print("backend/.env path                 :", env_path)
print(".env file exists                  :", os.path.isfile(env_path))
print("PP_API_KEY env var overriding .env:", "PP_API_KEY" in os.environ)
print("key present                       :", bool(k))
print("key length                        :", len(k))
print("starts with 'gsk_'                :", k.startswith("gsk_"))
print("contains 'Bearer'  (should be No) :", "bearer" in k.lower())
print("contains a space   (should be No) :", " " in k)
print("has stray quotes   (should be No) :", any(c in k for c in ['"', "'"]))
print("base URL                          :", server.BASE_URL)
print("model                             :", server.MODEL)

# Live check: does the key the backend loaded actually work against the provider?
# Uses the SAME key + Bearer + base URL the running server uses.
import urllib.error
import urllib.request

url = server.BASE_URL + "/models"
print("\nLive check -> GET", url)
print("(Bearer is added automatically, exactly like the server does)")
try:
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + k})
    with urllib.request.urlopen(req, timeout=20) as resp:
        print("  HTTP", resp.status, "- this key WORKS. Your .env key is valid. ✅")
        print("  => If /guide still 401s, your RUNNING server has an old key. Restart it.")
except urllib.error.HTTPError as e:
    detail = ""
    try:
        detail = e.read().decode("utf-8")[:200]
    except Exception:
        pass
    print("  HTTP", e.code, "- the provider REJECTED the key in .env. ❌")
    if detail:
        print("  detail:", detail)
    print("  => Paste the EXACT key that worked in your direct test into backend/.env.")
except Exception as e:
    print("  could not reach provider:", e)

