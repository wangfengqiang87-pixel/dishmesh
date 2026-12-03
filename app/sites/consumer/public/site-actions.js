// DishMesh consumer — site actions (declared in agent-manifest.json `actions`).
// These are the website_* tools the agent network calls. They run in the visitor's
// browser and talk to the kitchen / dispatch origins with plain fetch; the visitor's
// key is never attached to a peer request.
const fmt = (c) => `$${(c / 100).toFixed(2)}`;
async function getJSON(url, opts) {
  const r = await fetch(url, opts);
  return r.json();
}

export async function get_kitchens() {
  const { kitchens } = await getJSON('/api/directory');
  return { ok: true, kitchens };
}

export async function quote_kitchen({ origin, items, is_first_order_at_merchant = false, is_member = false }) {
  const { wallet } = await getJSON('/api/wallet');
  const res = await getJSON(`${origin}/api/quote`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items, wallet, is_first_order_at_merchant, is_member }),
  });
  return res;
}

export async function compare_prices({ baskets }) {
  // baskets: [{ origin, items, ... }] — one quote per kitchen, cross-origin.
  const out = [];
  for (const b of baskets) out.push({ origin: b.origin, ...(await quote_kitchen(b)) });
  out.sort((a, b) => (a.quote?.payable ?? Infinity) - (b.quote?.payable ?? Infinity));
  return { ok: true, ranked: out };
}

export async function place_order({ origin, items, quote, customer, note, is_first_order_at_merchant = false, is_member = false }) {
  const { wallet } = await getJSON('/api/wallet');
  return getJSON(`${origin}/api/place_order`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items, quote, customer, note, wallet, is_first_order_at_merchant, is_member }),
  });
}

export async function track_order({ origin, order_id }) {
  return getJSON(`${origin}/api/order/${order_id}`);
}

export const DishMeshActions = { get_kitchens, quote_kitchen, compare_prices, place_order, track_order };
