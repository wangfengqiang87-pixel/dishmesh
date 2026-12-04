# DishMesh — build (local v2)

Open Agentic Web Challenge entry. Consumer agent site + 3 restaurant agent sites
+ merchant mobile order screens + rider dispatch station, all deterministic,
zero-key demo path (no LLM key needed to run the demo flow). Seventh origin:
the Auditor — **Proof-of-Dinner** ("Don't trust the app. Verify the dinner."),
an independent agent that re-verifies every order in public (signatures,
permit validity at order time, price recomputed from the published rules,
courier assignment re-scored) and writes to none of the others.

## Run

```sh
node run-all.mjs            # boots 7 origins: 8001 consumer, 8002 Ember & Oak,
                            # 8003 Lemon Lane, 8004 Casa Verde, 8005 dispatch, 8006 Luna,
                            # 8007 auditor (report at http://localhost:8007)
```

Open http://localhost:8001 — Discover lists the 3 verified kitchens (Luna is
hidden: permit expired 2026-11-12). Order the canonical basket at Ember & Oak
(Margherita + Linguine + Brownie) and the checkout receipt reads **$27.50**
(saved $16.90: R3 −$7.00, R6 MESH10 −$6.00, R10 free delivery −$3.90).

## Verify

```sh
node tests/selfcheck.mjs    # 68 checks: spec triplet + CORS per origin,
                            # AgentFacts (3 pass / Luna fails), quotes,
                            # place/accept/ready/dispatch/delivered loop,
                            # reject path, no-courier fail-closed + recovery,
                            # official check_partner.mjs per kitchen
python3 tests/shoot-live.py # Playwright screenshots of the 6 live pages
```

## Layout

- `shared/` — engines (promo R1–R18, dispatch D1–D9, AgentFacts Ed25519),
  demo data, restaurant/consumer server factories, static server.
- `sites/<site>/public/` — the site itself: `agent-manifest.json`,
  `<network>.network.json`, `links.json`, `agentfacts.json` (restaurants),
  `bridge/action-bridge.html`, `runtime/` (official agentify runtime),
  `.well-known/nsdeploy*.json`, pages + `site-actions.js`.
- `sites/<site>/public/*.hocon` — the network source (JSON-as-HOCON);
  `tools/gen-networks.mjs` regenerates manifests/networks/links from it.
- `tools/` — `gen-networks.mjs` (spec triplet), `sign-facts.mjs` (AgentFacts
  signing; demo-only keys live in `keys/`, never publish), `sync-runtime.mjs`
  (copies the official runtime into each site's `public/runtime/`).
- `tests/` — `selfcheck.mjs`, `shoot-live.py`, and the live screenshots.

## Regenerating the spec triplet

```sh
node tools/sync-runtime.mjs   # runtime/ into every site
node tools/gen-networks.mjs    # manifests + networks + links + hocon
node tools/sign-facts.mjs      # re-sign AgentFacts (after facts change)
# then official check:
node /tmp/agentic-web-official/skills/agentify-website/scripts/build_network.mjs \
  sites/consumer/public/dishmesh.hocon \
  --manifest sites/consumer/public/agent-manifest.json \
  --runtime /tmp/agentic-web-official/skills/agentify-website/runtime \
  --out sites/consumer/public/dishmesh.network.json --check
```

Before hosting, replace the `localhost:800x` partner URLs with the real
`https://<host>/<network>` URLs: run `node tools/set-origins.mjs origins.json`
(a `{"8001": "https://…", …}` map for all six ports, plus `"8007"` for the
auditor when present) — it patches the static
files, regenerates the triplet, and re-signs AgentFacts; then restart the
servers with the same map in `DISHMESH_ORIGINS`, and run the full check
against the live URLs with `DISHMESH_ORIGINS='…' node tests/selfcheck.mjs`.
`node tools/set-origins.mjs` with no argument switches everything back to
localhost.

## Known gaps (next round)

- R-1: runtime embedded (bridge + runtime/ present); live LLM agent calls
  still need a funded router (Gemini free tier / Otari) — demo flow is key-free.
- R-2: production hosting undecided (5 free static hosts, must stay up
  through 2027-01-18 judging).
- R-4: NandaIndex registration not yet done.
- R-5: demo data is fictional; ReleaseDesk-style real-data grounding is the
  open gap on the "real data" scoring angle.
- R-6: 10 design images await the user sending Instagram food-account
  homepages (see `../IMAGE-REPLACE-INS.md`) before replacement + re-shoot.
