// DishMesh consumer — the visitor-side agent shell.
// Zero-key by default: every step below is deterministic code (fetch the manifest,
// verify the signature, run the quote). No model call is needed for the demo flow;
// the optional chat layer (BYOK) is a separate, later step (see audit R-1).
import { verifyAgentFacts } from '/shared/agentfacts.mjs';

export const fmt = (c) => `$${(c / 100).toFixed(2)}`;
export const $ = (s, el = document) => el.querySelector(s);

// ---- agent log: every cross-origin call and check, visible to the visitor ----
export function agentLog(msg, kind = 'info') {
  const box = $('#agent-log');
  const line = document.createElement('div');
  line.className = `alog ${kind}`;
  line.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
  if (box) { box.appendChild(line); box.scrollTop = box.scrollHeight; }
  console.log('[agent]', msg);
}

// ---- consent card: shown before ANY contact with a third-party origin (spec §3.2) ----
export function askConsent({ origin, purpose, preview }) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'consent-overlay';
    overlay.innerHTML = `
      <div class="consent-card">
        <h3>Your agent wants to contact another site</h3>
        <p><b>Origin:</b> <code>${origin}</code></p>
        <p><b>Purpose:</b> ${purpose}</p>
        <p class="muted small">Preview (first 140 chars): “${preview.slice(0, 140)}”</p>
        <p class="muted small">Your key never leaves this browser. Only the facts in the preview go to that site — no address, no phone number, until you confirm an order.</p>
        <div class="consent-row">
          <button class="btn-ghost" id="consent-no">Decline</button>
          <button class="btn" id="consent-yes">Allow this once</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('#consent-yes').onclick = () => { overlay.remove(); resolve(true); };
    overlay.querySelector('#consent-no').onclick = () => { overlay.remove(); resolve(false); };
  });
}

// ---- kitchen verification: manifest + signed AgentFacts, in the browser ----
export async function verifyKitchen(kitchen) {
  agentLog(`Loading manifest for ${kitchen.name} (${kitchen.origin})…`);
  const manifest = await fetch(`${kitchen.origin}/agent-manifest.json`).then((r) => r.json());
  agentLog(`Manifest OK: network “${manifest.networks[0].name}”, front agent “${manifest.networks[0].front_man}”.`);
  const doc = await fetch(`${kitchen.origin}/agentfacts.json`).then((r) => r.json());
  const verdict = await verifyAgentFacts(doc, Date.now());
  for (const c of verdict.checks) {
    agentLog(`${c.name}: ${c.ok ? 'PASS' : 'FAIL'} — ${c.detail}`, c.ok ? 'ok' : 'bad');
  }
  return { manifest, doc, verdict };
}

// ---- cart (per kitchen, session-scoped) ----
export function cartKey(kitchenId) { return `dishmesh-cart-${kitchenId}`; }
export function readCart(kitchenId) {
  try { return JSON.parse(sessionStorage.getItem(cartKey(kitchenId))) || []; } catch { return []; }
}
export function writeCart(kitchenId, items) {
  sessionStorage.setItem(cartKey(kitchenId), JSON.stringify(items));
}
export function cartQty(cart, id) {
  return cart.find((i) => i.id === id)?.qty || 0;
}
export function setQty(cart, id, qty) {
  const i = cart.findIndex((x) => x.id === id);
  if (qty <= 0) { if (i >= 0) cart.splice(i, 1); }
  else if (i >= 0) cart[i].qty = qty;
  else cart.push({ id, qty });
  return cart;
}

// ---- quote a kitchen (cross-origin POST, no PII at quote time) ----
export async function quoteKitchen(kitchen, items, opts = {}) {
  const { wallet } = await fetch('/api/wallet').then((r) => r.json());
  const res = await fetch(`${kitchen.origin}/api/quote`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items, wallet, is_first_order_at_merchant: !!opts.is_first_order, is_member: !!opts.is_member }),
  }).then((r) => r.json());
  return res.quote;
}

// ---- inspector drawer ----
export function mountInspector() {
  if ($('#agent-log')) return;
  const d = document.createElement('div');
  d.className = 'inspector';
  d.innerHTML = `<details open><summary>Agent inspector — what your agent did, in the open</summary>
    <div id="agent-log"></div>
    <p class="tiny muted">Every cross-origin call, every verification check and every price rule is logged here. Nothing runs silently.</p>
  </details>`;
  (document.querySelector('.phone') || document.body).appendChild(d);
}
