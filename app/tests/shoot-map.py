"""Screenshots of the consumer tracking page's live map in two courier states:
  A) courier heading to the kitchen (job ASSIGNED, mid leg 1)
  B) courier delivering (job DELIVERING, mid leg 2)
Boots the stack, drives the canonical DM-2481 flow over HTTP, and intercepts
the tracking page's dispatch calls (the page points at the production dispatch
origin) by fulfilling them from the local dispatch server.
Run from build/: `python3 tests/shoot-map.py`"""
import json
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, "/home/hatch/.local/lib/python3.12/site-packages")
from playwright.sync_api import sync_playwright

ROOT = Path.home() / "workspace/devpost/agentic-web-challenge/build"
OUT = Path.home() / "workspace/devpost/agentic-web-challenge/map-feature"
EXE = "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell"
OUT.mkdir(parents=True, exist_ok=True)

data = json.loads((ROOT / "shared/data/demo-data.json").read_text())
wallet = data["wallet"]
CART = [{"id": "margherita", "qty": 1}, {"id": "linguine", "qty": 1}, {"id": "brownie", "qty": 1}]


def call(method, url, body=None):
    req = urllib.request.Request(url, method=method,
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read())


def wait_for(port, tries=40):
    for _ in range(tries):
        try:
            urllib.request.urlopen(f"http://localhost:{port}/agent-manifest.json", timeout=2)
            return True
        except Exception:
            time.sleep(0.25)
    return False


def job(order_id):
    return call("GET", f"http://localhost:8005/api/job/{order_id}")["job"]


server = subprocess.Popen(["node", str(ROOT / "run-all.mjs")], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for p in (8001, 8002, 8005):
        assert wait_for(p), f"server :{p} did not come up"

    # canonical order: quote -> place -> accept (no courier yet)
    q = call("POST", "http://localhost:8002/api/quote",
             {"items": CART, "wallet": wallet, "is_first_order_at_merchant": False, "is_member": False})["quote"]
    assert q["payable"] == 2750, q["payable"]
    order = call("POST", "http://localhost:8002/api/place_order",
                 {"items": CART, "quote": q, "customer": wallet["user"], "wallet": wallet,
                  "is_first_order_at_merchant": False})["order"]
    oid = order["id"]
    call("POST", f"http://localhost:8002/api/order/{oid}/accept")
    print("order", oid, "ACCEPTED; payable", q["payable"])

    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=EXE, args=["--no-sandbox", "--force-color-profile=srgb"])
        pg = browser.new_page(viewport={"width": 390, "height": 844}, device_scale_factor=2)
        errors = []
        pg.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
        pg.on("console", lambda m: errors.append(f"console: {m.text}") if m.type == "error" else None)

        def dispatch_local(route):
            local = route.request.url.replace("https://dishmesh-dispatch.onrender.com", "http://localhost:8005")
            try:
                with urllib.request.urlopen(local, timeout=10) as r:
                    body = r.read()
                route.fulfill(status=200, body=body, headers={
                    "Access-Control-Allow-Origin": "*", "Content-Type": "application/json"})
            except Exception as e:
                print("dispatch fulfill failed:", e)
                route.fulfill(status=502, body=b"{}", headers={"Access-Control-Allow-Origin": "*"})

        pg.route("https://dishmesh-dispatch.onrender.com/**", dispatch_local)
        url = f"http://localhost:8001/tracking.html?order={oid}&kitchen=ember-oak"
        pg.goto(url)
        pg.wait_for_timeout(1200)

        # ---- shot A: courier heading to the kitchen ----
        call("POST", f"http://localhost:8002/api/order/{oid}/ready")
        t0 = time.time()
        pg.reload()
        pg.wait_for_selector("#map-rider", timeout=15000)
        pg.wait_for_timeout(2600)  # mid leg 1 (leg lasts ~8s on the demo clock)
        print("shot A at ASSIGNED +", round(time.time() - t0, 1), "s | dist-store:",
              pg.locator("#map-dist-store").inner_text(), "| status:", pg.locator("#map-status-line").inner_text())
        pg.screenshot(path=str(OUT / "tracking-map-to-store.png"), full_page=True)

        # ---- shot B: courier delivering ----
        while True:
            j = job(oid)
            ev = {e["event"]: e["at"] for e in j["events"]}
            if "DELIVERING" in ev:
                break
            time.sleep(0.5)
        from datetime import datetime
        d_at = datetime.fromisoformat(ev["DELIVERING"].replace("Z", "+00:00")).timestamp()
        while time.time() < d_at + 11:  # ~mid leg 2 (leg lasts ~25s)
            time.sleep(0.4)
        pg.reload()
        pg.wait_for_selector("#map-rider", timeout=15000)
        pg.wait_for_timeout(600)
        print("shot B | dist-you:", pg.locator("#map-dist-you").inner_text(),
              "| status:", pg.locator("#map-status-line").inner_text())
        pg.screenshot(path=str(OUT / "tracking-map-delivering.png"), full_page=True)
        print("page errors:", " ; ".join(errors) if errors else "none")
        browser.close()
finally:
    server.terminate()
print("done ->", OUT)
