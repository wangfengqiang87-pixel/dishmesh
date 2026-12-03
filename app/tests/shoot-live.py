"""Live screenshots of the running DishMesh sites (visual self-check).
Boots the servers, screenshots each page, prints console/page/request errors.
Run from build/: `python3 tests/shoot-live.py`"""
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, "/home/hatch/.local/lib/python3.12/site-packages")
from playwright.sync_api import sync_playwright

ROOT = Path.home() / "workspace/devpost/agentic-web-challenge/build"
EXE = "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell"

SHOTS = [
    ("consumer discover", "http://localhost:8001/", 390, 844, "live-01-discover.png"),
    ("consumer restaurant", "http://localhost:8001/restaurant.html?id=ember-oak", 390, 844, "live-02-restaurant.png"),
    ("consumer checkout", "http://localhost:8001/checkout.html?id=ember-oak", 390, 844, "live-03-checkout.png"),
    ("merchant console", "http://localhost:8002/console.html", 1440, 900, "live-05-console.png"),
    ("merchant orders", "http://localhost:8002/orders.html", 390, 844, "live-06-orders.png"),
    ("dispatch", "http://localhost:8005/", 1440, 900, "live-07-dispatch.png"),
]


def wait_for(port, tries=40):
    for _ in range(tries):
        try:
            urllib.request.urlopen(f"http://localhost:{port}/agent-manifest.json", timeout=2)
            return True
        except Exception:
            time.sleep(0.25)
    return False


server = subprocess.Popen(["node", str(ROOT / "run-all.mjs")], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for p in (8001, 8002, 8005):
        assert wait_for(p), f"server :{p} did not come up"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=EXE, args=["--no-sandbox", "--force-color-profile=srgb"])
        for name, url, w, h, fname in SHOTS:
            pg = browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=2)
            errors = []
            pg.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
            pg.on("console", lambda m: errors.append(f"console: {m.text}") if m.type == "error" else None)
            pg.on("requestfailed", lambda r: errors.append(f"reqfail: {r.url}"))
            if name == "consumer checkout":
                # seed the main-order cart before load (no reload race)
                pg.add_init_script("sessionStorage.setItem('dishmesh-cart-ember-oak', JSON.stringify([{id:'margherita',qty:1},{id:'linguine',qty:1},{id:'brownie',qty:1}]))")
            pg.goto(url)
            # discover page shows one consent card per origin: allow them all
            for _ in range(6):
                btn = pg.locator("#consent-yes")
                if btn.count():
                    btn.first.click(timeout=500)
                pg.wait_for_timeout(400)
            pg.wait_for_timeout(1200)
            pg.screenshot(path=str(ROOT / "tests" / fname), full_page=True)
            print(name, "->", fname, "| errors:", " ; ".join(errors) if errors else "none")
            pg.close()
        browser.close()
finally:
    server.terminate()
