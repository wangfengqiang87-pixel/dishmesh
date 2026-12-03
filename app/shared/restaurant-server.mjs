// Restaurant site server — one origin per kitchen.
// API: menu (public) · quote (read-only, R1–R18 engine) · place_order (write,
// server-side re-price; a mismatched quote is refused) · merchant order actions.
// State is in-memory (demo-grade). On "ready" the kitchen calls the dispatch
// station (second cross-origin hop); dispatch events are posted back here.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../shared/serve.mjs';
import { evaluate } from '../shared/promo-engine.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const data = JSON.parse(readFileSync(join(root, 'shared/data/demo-data.json'), 'utf8'));
// Dispatch origin: same DISHMESH_ORIGINS map as tools/set-origins.mjs and
// sites/consumer/server.mjs (key 8005). On a multi-origin host the
// kitchen->dispatch hop uses the public https origin; locally (no map set)
// it falls back to localhost:8005, unchanged.
const ORIGINS = JSON.parse(process.env.DISHMESH_ORIGINS || '{}');
const DISPATCH_ORIGIN = ORIGINS[8005] || 'http://localhost:8005';
const ACCEPT_WINDOW_MS = 5 * 60 * 1000; // merchant must answer within 5 minutes (Meituan norm)

export async function startRestaurant(id) {
  const r = data.restaurants.find((x) => x.id === id);
  if (!r) throw new Error(`unknown restaurant ${id}`);
  const orders = new Map();
  let seq = 2481;
  const wallet = data.wallet;

  const publicMenu = () => ({
    id: r.id, name: r.name, cuisine: r.cuisine, address: r.address,
    rating: r.rating, taste: r.taste, packaging: r.packaging,
    delivery_satisfaction: r.delivery_satisfaction, monthly_orders: r.monthly_orders,
    review_count: r.review_count, distance_km: r.distance_km, eta_text: r.eta_text,
    delivery_fee_cents: r.delivery_fee_cents, min_order_cents: r.min_order_cents,
    announcement: r.announcement, open_hours: r.open_hours,
    avg_prep_minutes: r.avg_prep_minutes, delivery_radius_km: r.delivery_radius_km,
    menu: r.menu, tiers: r.tiers, coupons: r.coupons,
    new_guest_credit_cents: r.new_guest_credit_cents, delivery_relief: r.delivery_relief,
    gift: r.gift, allowance: r.allowance,
    facts_summary: {
      operator: r.facts.operator.legal_name,
      credentials: r.facts.credentials.map((c) => ({ type: c.type, id: c.id, valid_until: c.valid_until })),
      reputation: r.facts.reputation, attestations: r.facts.attestations,
    },
  });

  const pushEvent = (order, event, note, source, { isStatus = true } = {}) => {
    order.events.push({ event, at: new Date().toISOString(), note, source });
    if (isStatus) order.status = event;
  };

  const api = {
    'GET /api/menu': async () => ({ ok: true, restaurant: publicMenu() }),

    'POST /api/quote': async ({ body }) => {
      const res = evaluate({
        cart: { items: body.items, is_first_order_at_merchant: !!body.is_first_order_at_merchant, is_member: !!body.is_member },
        restaurant: r, wallet: body.wallet || wallet, now: Date.now(),
      });
      return { ok: true, quote: res };
    },

    'POST /api/place_order': async ({ body }) => {
      const cart = { items: body.items, is_first_order_at_merchant: !!body.is_first_order_at_merchant, is_member: !!body.is_member };
      const fresh = evaluate({ cart, restaurant: r, wallet: body.wallet || wallet, now: Date.now() });
      if (fresh.blocked) return { status: 400, body: { ok: false, error: 'order blocked by rule ' + fresh.rule, detail: fresh } };
      if (body.quote && body.quote.payable !== fresh.payable) {
        return { status: 409, body: { ok: false, error: 'quote mismatch — price changed, please re-quote', server_payable_cents: fresh.payable, client_payable_cents: body.quote.payable } };
      }
      const orderId = `DM-${seq++}`;
      const order = {
        id: orderId, restaurant_id: r.id, restaurant_name: r.name,
        items: body.items.map(({ id: itemId, qty }) => {
          const m = r.menu.find((x) => x.id === itemId);
          return { id: itemId, name: m.name, qty, price_cents: m.price_cents };
        }),
        note: body.note || '', customer: { name: body.customer?.name || 'J. M.' },
        // Address/phone are stored ONLY on this kitchen's origin, after confirmation.
        delivery_address: body.customer?.address || null,
        delivery_phone: body.customer?.phone || null,
        quote: fresh, status: 'PLACED', placed_at: new Date().toISOString(),
        accept_deadline: new Date(Date.now() + ACCEPT_WINDOW_MS).toISOString(),
        events: [],
      };
      pushEvent(order, 'PLACED', 'Order placed. Waiting for the kitchen to accept.', 'consumer');
      orders.set(orderId, order);
      // 5-minute accept timeout (demo: real 5 min; selfcheck accepts immediately).
      setTimeout(() => {
        if (order.status === 'PLACED') {
          pushEvent(order, 'TIMEOUT', 'Kitchen did not answer within 5 minutes. Order released; re-quote the runner-up.', 'kitchen');
        }
      }, ACCEPT_WINDOW_MS).unref();
      return { ok: true, order: publicOrder(order) };
    },

    'GET /api/orders': async () => ({ ok: true, orders: [...orders.values()].map(publicOrder) }),
    'GET /api/order/:id': async ({ params }) => {
      const o = orders.get(params.id);
      if (!o) return { status: 404, body: { ok: false, error: 'unknown order' } };
      return { ok: true, order: publicOrder(o) };
    },

    'POST /api/order/:id/accept': async ({ params }) => {
      const o = orders.get(params.id);
      if (!o) return { status: 404, body: { ok: false, error: 'unknown order' } };
      if (o.status !== 'PLACED') return { status: 409, body: { ok: false, error: `cannot accept an order in state ${o.status}` } };
      pushEvent(o, 'ACCEPTED', 'Kitchen accepted — the order is now final.', 'kitchen');
      return { ok: true, order: publicOrder(o) };
    },
    'POST /api/order/:id/reject': async ({ params, body }) => {
      const o = orders.get(params.id);
      if (!o) return { status: 404, body: { ok: false, error: 'unknown order' } };
      if (o.status !== 'PLACED') return { status: 409, body: { ok: false, error: `cannot reject an order in state ${o.status}` } };
      pushEvent(o, 'REJECTED', `Kitchen declined: ${body.reason_code || 'OVERLOADED'}. Your agent will re-quote the runner-up — honestly, not silently.`, 'kitchen');
      o.reject_reason = body.reason_code || 'OVERLOADED';
      return { ok: true, order: publicOrder(o) };
    },
    'POST /api/order/:id/ready': async ({ params }) => {
      const o = orders.get(params.id);
      if (!o) return { status: 404, body: { ok: false, error: 'unknown order' } };
      const isRetry = o.status === 'READY' && (!o.dispatch || !o.dispatch.ok);
      if (o.status !== 'ACCEPTED' && !isRetry) return { status: 409, body: { ok: false, error: `cannot mark ready from state ${o.status}` } };
      if (!isRetry) pushEvent(o, 'READY', 'Fresh out of the oven. Dispatch is called only now, so the courier never waits at the counter.', 'kitchen');
      // Second cross-origin hop: kitchen -> dispatch station.
      try {
        const res = await fetch(`${DISPATCH_ORIGIN}/api/request_courier`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            order_id: o.id, restaurant_id: r.id, restaurant_name: r.name,
            restaurantPos: r.pos, customerPos: wallet.customer_pos,
            prep_slow: false, raining: false,
          }),
        });
        const job = await res.json();
        o.dispatch = job;
        if (!job.ok) pushEvent(o, 'NO_COURIER', `Dispatch: ${job.code}. No courier was assigned — the order waits, it is not faked as "on its way".`, 'dispatch', { isStatus: false });
      } catch (e) {
        o.dispatch = { ok: false, code: 'DISPATCH_UNREACHABLE', error: e.message };
        pushEvent(o, 'NO_COURIER', `Dispatch station unreachable (${e.message}). Order waits.`, 'dispatch', { isStatus: false });
      }
      return { ok: true, order: publicOrder(o) };
    },
    'POST /api/order/:id/cancel': async ({ params, body }) => {
      const o = orders.get(params.id);
      if (!o) return { status: 404, body: { ok: false, error: 'unknown order' } };
      if (!['ACCEPTED', 'PLACED'].includes(o.status)) return { status: 409, body: { ok: false, error: `cannot cancel from state ${o.status}` } };
      pushEvent(o, 'CANCELLED_BY_MERCHANT', body.reason || 'Kitchen cancelled.', 'kitchen');
      return { ok: true, order: publicOrder(o) };
    },
    // Dispatch station posts confirmed courier events back here (D9).
    // Only PICKED_UP / DELIVERING / DELIVERED advance the kitchen's order status;
    // ASSIGNED / ARRIVED_STORE / REASSIGNED are recorded as events while the order
    // stays READY (the courier is assigned, the food is still at the kitchen).
    'POST /api/order/:id/event': async ({ params, body }) => {
      const o = orders.get(params.id);
      if (!o) return { status: 404, body: { ok: false, error: 'unknown order' } };
      const advances = ['PICKED_UP', 'DELIVERING', 'DELIVERED'].includes(body.event);
      pushEvent(o, body.event, body.note || '', body.source || 'dispatch', { isStatus: advances });
      return { ok: true, order: publicOrder(o) };
    },
  };

  function publicOrder(o) {
    return { ...o };
  }

  // PORT: host-injected listen port (each kitchen is its own service/process
  // on the host); locally unset, so fall back to this kitchen's own 800x port.
  await createServer({ port: Number(process.env.PORT || r.port), root: join(root, 'sites', r.id, 'public'), api, name: r.id });
}
