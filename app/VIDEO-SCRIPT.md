# DishMesh — Demo Video Storyboard (< 2:00)

Rules check: video must be < 2 min, public on YouTube, show the project actually
running in a browser. Narration: English (AI narration is allowed — the official
rules only say the video "should include the Entrant explaining"; no
"not AI generated" clause). Record the LIVE https sites (after hosting), one
browser window, consumer phone view for the customer beats, merchant phone view
for the kitchen beat. Zero-key path throughout — no API key is ever typed.

Canonical numbers (do not change): basket at Ember & Oak = Margherita $14.00 +
Linguine $17.00 + Brownie $8.00; goods $39.00, packing $1.50, base $40.50;
R3 tier −$7.00, MESH10 −$6.00, delivery $3.90 waived −$3.90;
**you save $16.90, you pay $27.50**. Dispatch pick: Ana K., score 0.745.

| # | Time | Screen / action | Narration (EN) |
|---|------|-----------------|----------------|
| 1 | 0:00–0:08 | Open DishMesh Discover on the consumer site. Three kitchen cards appear, each already showing a live sample quote. | "This is DishMesh. My agent doesn't order from one app — it goes out and talks to each restaurant's own agent, on their own websites." |
| 2 | 0:08–0:20 | Inspector panel runs per kitchen: signature PASS, permit PASS. Cards for Ember & Oak, Lemon Lane, Casa Verde unlock one by one. | "Before any prices, it verifies every kitchen: a signed AgentFacts statement, a valid food permit — checked, not trusted." |
| 3 | 0:20–0:30 | Tap "Compare quotes": the agent calls all three kitchens cross-origin (network log shows the three peer loads by exact name); quotes land side by side. | "Then it loads each kitchen's agent network by its exact name, right here in my browser, and asks for a real quote." |
| 4 | 0:30–0:48 | Ember & Oak page: add Margherita, Linguine, Brownie. Cart bar shows the top-up hint toward the next tier. | "At Ember & Oak I build my basket. The agent shows me exactly how far I am from the next discount tier — no guessing." |
| 5 | 0:48–1:08 | Checkout: the receipt builds line by line — goods $39.00, packing $1.50, tier −$7.00, MESH10 −$6.00, delivery waived −$3.90. Rejected coupons listed with reason codes (EMBER5: below threshold; WELCOME20: would cost $6.60 more). Total $27.50, saved $16.90. | "Checkout is decided by code, not by the model. Every promotion rule is applied in the open, every rejected coupon says why. I save $16.90 and pay $27.50 — and I can recompute every cent." |
| 6 | 1:08–1:22 | Consent card for the write action: order details shown; note that address and phone go only to this one kitchen, only now. Tap Confirm. | "Placing the order needs my confirmation. Only now — and only to this kitchen — does my agent release my address and phone." |
| 7 | 1:22–1:36 | Merchant phone view: the order arrives at Ember & Oak, tap Accept, then Ready. Cut to the dispatch station: Ana K. is scored against the other riders in the open (0.745) and assigned; tracking timeline starts moving. | "The kitchen accepts on its own phone. The dispatch station scores every rider in public and picks Ana. My timeline follows the order to my door." |
| 8 | 1:36–1:50 | Fail-closed beat: open Luna Dumpling House. Inspector: signature present, permit **EXPIRED 2026-11-12** → card blocked, "this kitchen cannot be quoted or ordered", visible error, no workaround offered. | "And when a kitchen's permit has expired, the agent refuses — no quote, no order, no silent fallback. It fails closed, and it tells you why." |
| 9 | 1:50–1:58 | Back to tracking: status DELIVERED. End card: the six DishMesh origins listed + "Every agent discoverable. Every price recomputable." | "Six small sites, each with its own agent — discovered, verified, and working together. That's the open agentic web." |

## Production notes

- Record after the https hosting lands: all URLs on screen must be the live
  ones (run `tools/set-origins.mjs` first, re-shoot `tests/shoot-live.py`
  equivalents for stills if needed).
- Keep the mouse/taps slow and deliberate; judges skim — the three money
  frames (receipt lines, consent card, expired-permit refusal) get the longest
  dwell.
- Do not show: any API key field filled, the demo private keys folder, or the
  /api/test endpoints (busy-all is a test hook; the no-courier beat is cut for
  time — the expired-permit refusal is the fail-closed demo).
- Runtime target ≈ 1:55. If a take runs long, trim beat 7 (dispatch scoring
  detail), never beats 2, 5, or 8.
