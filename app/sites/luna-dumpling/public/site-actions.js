// Kitchen site actions (declared in agent-manifest.json `actions`).
// Runs in the visitor's browser on the kitchen's own origin. The dispatch call
// happens server-side (kitchen -> dispatch) when the kitchen marks an order ready.
const PORT_TO_ID = { 8002: 'ember-oak', 8003: 'lemon-lane', 8004: 'casa-verde', 8006: 'luna-dumpling' };
const KITCHEN_ID = PORT_TO_ID[Number(location.port)] || 'ember-oak';
const DISPATCH_ORIGIN = 'https://dishmesh-dispatch.onrender.com';

async function getJSON(url, opts) {
  const r = await fetch(url, opts);
  return r.json();
}

export async function get_menu() {
  return getJSON('/api/menu');
}

export async function quote({ items, is_first_order_at_merchant = false, is_member = false, wallet = null }) {
  // Wallet comes from the consumer origin; the kitchen never sees the visitor's
  // address or phone at quote time — only dishes and amounts (minimum disclosure).
  return getJSON('/api/quote', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items, wallet, is_first_order_at_merchant, is_member }),
  });
}

export async function place_order({ items, quote: q, customer, note, wallet, is_first_order_at_merchant = false, is_member = false }) {
  return getJSON('/api/place_order', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items, quote: q, customer, note, wallet, is_first_order_at_merchant, is_member }),
  });
}

export async function order_status({ order_id }) {
  return getJSON(`/api/order/${order_id}`);
}

export async function accept_order({ order_id }) {
  return getJSON(`/api/order/${order_id}/accept`, { method: 'POST' });
}

export async function reject_order({ order_id, reason_code }) {
  return getJSON(`/api/order/${order_id}/reject`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason_code }),
  });
}

export async function mark_ready({ order_id }) {
  return getJSON(`/api/order/${order_id}/ready`, { method: 'POST' });
}

export const KitchenActions = { get_menu, quote, place_order, order_status, accept_order, reject_order, mark_ready };
export const DISPATCH = DISPATCH_ORIGIN;
export const KITCHEN = KITCHEN_ID;
