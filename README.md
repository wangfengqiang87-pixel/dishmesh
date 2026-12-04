# DishMesh — deployment repo (Render)

Open Agentic Web Challenge entry: a consumer food-delivery agent site that
discovers, verifies, quotes and orders from independent restaurant agent
sites, plus a courier dispatch station — and a seventh origin, the Auditor:
an independent agent that distrusts all the others and re-verifies every
order in public. **Proof-of-Dinner: "Don't trust the app. Verify the
dinner."** Seven origins, one Render Free web service each (see
`render.yaml`).

| Service | Origin (local port) | Start command (cwd = `app/`) |
|---|---|---|
| dishmesh-consumer | 8001 | `node sites/consumer/server.mjs` |
| dishmesh-ember-oak | 8002 | `node sites/ember-oak/server.mjs` |
| dishmesh-lemon-lane | 8003 | `node sites/lemon-lane/server.mjs` |
| dishmesh-casa-verde | 8004 | `node sites/casa-verde/server.mjs` |
| dishmesh-dispatch | 8005 | `node sites/dispatch/server.mjs` |
| dishmesh-luna | 8006 | `node sites/luna-dumpling/server.mjs` |
| dishmesh-auditor | 8007 | `node sites/auditor/server.mjs` |

Canonical demo receipt (Ember & Oak basket): **$27.50 payable, $16.90 saved**
(R3 −$7.00, R6 MESH10 −$6.00, R10 free delivery −$3.90). Prices come from the
deterministic promo engine (rules R1–R18 in `app/shared/promo-engine.mjs`),
never from a model. Full project notes: `app/README.md`.

## Layout

- `render.yaml` — Render Blueprint, 7 Free web services, `rootDir: app`.
- `app/shared/` — promo engine, dispatch engine, AgentFacts verify/sign, data.
- `app/sites/<site>/` — `server.mjs` + `public/` (the site itself: spec
  triplet `agent-manifest.json` / `<network>.network.json` / `links.json`,
  signed `agentfacts.json` for kitchens, official runtime under `runtime/`).
- `app/tools/` — `set-origins.mjs` (switch all origins to the real https
  URLs, regenerate the triplet, re-sign AgentFacts), `gen-networks.mjs`,
  `sign-facts.mjs`, `sync-runtime.mjs`.
- `app/tests/selfcheck.mjs` — 68-check end-to-end verification (the six
  order-flow origins booted locally). Run from `app/`: `node tests/selfcheck.mjs`.
- `app/run-all.mjs` — boot all seven origins locally on ports 8001–8007.
- The Auditor (`app/sites/auditor/`) is read-only by construction: it fetches
  the other origins' public files and read-only endpoints, recomputes
  signatures, prices and courier scores itself, and publishes the report at
  `/` (JSON at `/api/audit/<order-id>`). It holds no order state; if it is
  down, the other six do not notice.

## Keys policy — read before committing anything

AgentFacts are Ed25519-signed demo facts. Each kitchen's **public** signed
document (`sites/<kitchen>/public/agentfacts.json`, containing only the
public key JWK, the facts and the signature) is published in this repo on
purpose — that is what other agents verify against.

The matching **demo private keys are NOT in this repo and must never be
committed** (the build README's rule: private keys never publish).
`app/tools/sign-facts.mjs` generates a fresh demo keypair per kitchen and
writes the private halves to `keys/` — that directory and any
`*.private.json` are covered by `.gitignore`. If you re-run
`set-origins.mjs` / `sign-facts.mjs` before a deploy, the regenerated
`agentfacts.json` files get committed; the new `keys/` folder stays local.
These are demo-only keys, not real business credentials.

No other secrets live in this repo: there are no API keys, passwords or
tokens in the code (the browser runtime's optional BYOK field is left empty;
the demo flow runs key-free).

## Deploy checklist (Render)

1. Push this repo to GitHub (public — the challenge requires open source).
2. Render Dashboard → New → Blueprint → select the repo → Apply.
3. Take the seven assigned `https://dishmesh-*.onrender.com` origins, run the
   deploy-time origin switch (step 2 in the `render.yaml` header), commit +
   push the regenerated files, and set `DISHMESH_ORIGINS` (same JSON map)
   on all seven services in the dashboard.
4. Verify against the live origins:
   `DISHMESH_ORIGINS='…' node app/tests/selfcheck.mjs`.
5. Never add a keep-alive pinger — Free hours are pooled (see render.yaml).
