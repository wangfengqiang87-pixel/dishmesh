// Auditor station server (:8007) — Proof-of-Dinner.
//
// An independent agent whose only job is to distrust DishMesh. It holds no
// order state, writes to no origin, and takes no one's word for anything:
// every number in its report is recomputed here, from the other origins'
// published data (signed AgentFacts, public menus, published promo tables,
// the public rider pool), and compared against what the order claims.
//
//   "Don't trust the app. Verify the dinner."
//
// Read-only by construction: the only requests it makes are GETs, plus the
// kitchens' read-only quote endpoint (a quote changes nothing). If this
// station is down, the other six do not notice.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../shared/serve.mjs';
import { verifyAgentFacts, canonicalize, signablePayload } from '../../shared/agentfacts.mjs';
import { assign } from '../../shared/dispatch-engine.mjs';
import { evaluate } from '../../shared/promo-engine.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const here = dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(readFileSync(join(root, 'shared/data/demo-data.json'), 'utf8'));

// Public origins per port (same DISHMESH_ORIGINS env as every other service);
// locally unset -> localhost. The auditor reads the others through these.
const ORIGINS = JSON.parse(process.env.DISHMESH_ORIGINS || '{}');
const pubOrigin = (port) => ORIGINS[port] || `http://localhost:${port}`;
const CONSUMER = () => pubOrigin(8001);
const DISPATCH = () => pubOrigin(8005);
const LUNA = data.restaurants.find((r) => r.id === 'luna-dumpling');
const ORDERABLE = data.restaurants.filter((r) => r.id !== 'luna-dumpling');

const FETCH_TIMEOUT_MS = 120000; // free-tier origins can take ~a minute to wake
const fmt = (c) => `$${(c / 100).toFixed(2)}`;

async function getJSON(url, opts = {}) {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json };
}
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------------------
// Independent price recompute. Written here, in the auditor, from the raw
// published primitives only: menu prices + packing fees (public menu), the
// published tier table, the published coupon tables (kitchen + wallet) and
// the published delivery fee / relief rule. It never reads a total out of
// the order and works backwards. Mirrors rules R1–R17 semantics for the
// general basket shape; the result is then cross-checked against the shared
// promo engine run on the same published inputs, and against the order.
// ---------------------------------------------------------------------------
function recomputePrice({ menuDoc, wallet, items }) {
  const menu = new Map(menuDoc.menu.map((m) => [m.id, m]));
  let goods = 0, pack = 0, excludedGoods = 0;
  const itemDetail = [];
  for (const { id, qty } of items) {
    const m = menu.get(id);
    if (!m) throw new Error(`item ${id} is not on ${menuDoc.name}'s published menu`);
    let unit = m.price_cents;
    if (m.discount_price_cents != null) unit = Math.min(unit, m.discount_price_cents); // R2
    goods += unit * qty;
    pack += (m.packing_cents || 0) * qty; // R11
    if (m.excluded_from_promo) excludedGoods += unit * qty;
    itemDetail.push(`${m.name} ×${qty} @ ${fmt(unit)} = ${fmt(unit * qty)} (packing ${fmt((m.packing_cents || 0) * qty)})`);
  }
  const base = goods + pack;
  const basePromo = base - excludedGoods;
  if (base < menuDoc.min_order_cents) {
    return { blocked: true, rule: 'R1', goods, pack, base, basePromo, itemDetail };
  }
  // R3: the best published spend-&-save tier the promo base reaches.
  const tier = [...(menuDoc.tiers || [])]
    .filter((t) => basePromo >= t.threshold_cents)
    .sort((a, b) => b.discount_cents - a.discount_cents)[0] || null;
  const tierDiscount = tier ? tier.discount_cents : 0;

  const now = Date.now();
  const basisFor = (c) => (c.threshold_basis === 'goods' ? goods : c.threshold_basis === 'base_promo' ? basePromo : base);
  const usable = (c) => {
    if (c.valid_until && now > new Date(c.valid_until).getTime()) return false;
    if (c.channel && c.channel !== 'delivery') return false;
    if (c.threshold_cents != null && basisFor(c) < c.threshold_cents) return false;
    if (c.excluded_item_ids && items.some((i) => c.excluded_item_ids.includes(i.id))) return false;
    return true;
  };
  const pcAmount = (pc) => {
    if (pc.percent) {
      const basis = pc.percent_basis === 'base_promo' ? basePromo
        : pc.percent_basis === 'goods_after_tier' ? goods - tierDiscount : goods;
      return Math.round((basis * pc.percent) / 100);
    }
    let amount = pc.amount_cents || 0;
    if (pc.inflate && pc.inflate[menuDoc.id] != null) amount = pc.inflate[menuDoc.id]; // R9
    return amount;
  };
  // R13 enumeration over published options (merchant 0/1 × platform 0/1, R7 exclusions).
  const merchantOptions = [null, ...(menuDoc.coupons || []).filter(usable)];
  const platformOptions = [null, ...(wallet.platform_coupons || []).filter(usable)];
  const allowance = menuDoc.allowance && base >= menuDoc.allowance.threshold_cents ? menuDoc.allowance.amount_cents : 0; // R15
  const deliveryFee = menuDoc.delivery_fee_cents;
  const relief = menuDoc.delivery_relief && goods >= menuDoc.delivery_relief.threshold_cents
    ? Math.min(deliveryFee, menuDoc.delivery_relief.amount_cents ?? deliveryFee) : 0; // R10
  let best = null;
  for (const mc of merchantOptions) {
    for (const pc of platformOptions) {
      if (pc && mc && (pc.mutually_exclusive_with?.includes(mc.id) || mc.mutually_exclusive_with?.includes(pc.id))) continue;
      const tD = pc && pc.mutually_exclusive_with?.includes('R3') ? 0 : tierDiscount;
      const pcD = pc ? pcAmount(pc) : 0;
      const mcD = mc ? mc.amount_cents : 0;
      const payable = Math.max(0, goods + pack - tD - mcD - pcD - allowance) + deliveryFee - relief;
      if (!best || payable < best.payable) best = { payable, tierD: tD, mc, pc, pcD, mcD };
    }
  }
  const lines = [{ label: 'Items subtotal', cents: goods, rule: null }];
  if (pack > 0) lines.push({ label: 'Packing', cents: pack, rule: 'R11' });
  if (best.tierD > 0) lines.push({ label: `Spend $${(tier.threshold_cents / 100).toFixed(0)} · Save $${(tier.discount_cents / 100).toFixed(2)} tier`, cents: -best.tierD, rule: 'R3' });
  if (best.mc) lines.push({ label: best.mc.label, cents: -best.mcD, rule: 'R4' });
  if (best.pc) lines.push({ label: best.pc.label, cents: -best.pcD, rule: best.pc.rule || 'R6' });
  if (allowance > 0) lines.push({ label: 'Platform allowance', cents: -allowance, rule: 'R15' });
  lines.push({ label: 'Delivery fee', cents: deliveryFee, rule: null });
  if (relief > 0) lines.push({ label: `Free delivery over $${(menuDoc.delivery_relief.threshold_cents / 100).toFixed(0)}`, cents: -relief, rule: 'R10' });
  const saved = lines.filter((l) => l.cents < 0).reduce((s, l) => s - l.cents, 0);
  return { blocked: false, goods, pack, base, basePromo, tier, lines, payable: best.payable, saved_cents: saved, itemDetail };
}

const lineByRule = (lines, rule) => (lines || []).filter((l) => l.rule === rule).reduce((s, l) => s + l.cents, 0);
const monotonic = (events) => events.every((e, i) => i === 0 || new Date(events[i - 1].at).getTime() <= new Date(e.at).getTime());

// ---------------------------------------------------------------------------
// The audit itself.
// ---------------------------------------------------------------------------
async function auditOrder(orderId) {
  const checks = [];
  const add = (id, title, ok, detail, evidence = []) => checks.push({ id, title, ok, detail, evidence });
  const auditedAt = new Date().toISOString();

  // --- locate the order on its kitchen origin (orders live with the kitchen) ---
  let order = null, kitchen = null;
  for (const r of ORDERABLE) {
    const res = await getJSON(`${pubOrigin(r.port)}/api/order/${orderId}`);
    if (res.status === 200 && res.json?.ok) { order = res.json.order; kitchen = r; break; }
  }
  if (!order) {
    return {
      ok: false, order_id: orderId, audited_at: auditedAt, state: 'ORDER_NOT_FOUND',
      detail: `No kitchen origin holds order ${orderId} right now. Kitchen order state is in-memory (demo-grade): the order exists once the demo order has been placed and until that kitchen restarts. Place the order, then re-run this audit.`,
      checks: [],
    };
  }
  const placedAtMs = Date.parse(order.placed_at);
  const kitchenOrigin = pubOrigin(kitchen.port);

  // --- 1. the kitchen's signed AgentFacts, judged at the moment of ordering ---
  const factsDoc = (await getJSON(`${kitchenOrigin}/agentfacts.json`)).json;
  const v = await verifyAgentFacts(factsDoc, placedAtMs);
  const payloadHash = await sha256Hex(canonicalize(signablePayload(factsDoc.facts)));
  for (const c of v.checks) {
    if (c.name === 'signature') {
      add('facts-signature', `${kitchen.name}'s AgentFacts signature verifies (Ed25519)`, c.ok, c.detail, [
        `key_id ${factsDoc.facts.key_id} · public key published inside agentfacts.json at ${kitchenOrigin}/agentfacts.json`,
        `signed payload (canonical JSON, key excluded) sha256 ${payloadHash}`,
        `signature ${factsDoc.signature.slice(0, 32)}…`,
      ]);
    } else if (c.name.startsWith('credential:food_service_permit')) {
      const cred = factsDoc.facts.credentials.find((x) => x.type === 'food_service_permit');
      add('permit-at-order-time', `Food-service permit ${cred.id} was valid when the order was placed`, c.ok,
        `${cred.id} valid to ${cred.valid_until}; order placed ${order.placed_at}`, [
          `credential as published: ${JSON.stringify(cred)}`,
        ]);
    } else if (c.name.startsWith('credential:')) {
      const cred = factsDoc.facts.credentials.find((x) => `credential:${x.type}` === c.name);
      add(`credential-${cred.type}`, `${cred.type.replace(/_/g, ' ')} ${cred.id} valid at order time`, c.ok, c.detail);
    } else if (c.name === 'facts_ttl') {
      add('facts-ttl', 'AgentFacts inside their validity window at order time', c.ok, c.detail);
    }
  }

  // --- 2. independent price recompute from published primitives ---
  const menuDoc = (await getJSON(`${kitchenOrigin}/api/menu`)).json.restaurant;
  const wallet = (await getJSON(`${CONSUMER()}/api/wallet`)).json.wallet;
  const basket = order.items.map(({ id, qty }) => ({ id, qty }));
  const mine = recomputePrice({ menuDoc, wallet, items: basket });
  // Cross-check with the shared promo engine on the same published inputs
  // (the auditor runs the public rules itself; it does not ask the kitchen
  // what the total "should" be — it asks only for the published tables).
  const engine = evaluate({
    cart: { items: basket, is_first_order_at_merchant: false, is_member: false },
    restaurant: { ...menuDoc, id: kitchen.id }, wallet, now: Date.now(),
  });
  const claimed = order.quote;
  if (mine.blocked) {
    add('price-recompute', 'Independent price recompute', false, `recompute blocked by ${mine.rule} — the basket should never have been orderable`);
  } else {
    const perRule = ['R3', 'R4', 'R6', 'R10'].map((rule) => ({
      rule,
      mine: lineByRule(mine.lines, rule), claimed: lineByRule(claimed.lines, rule),
    }));
    const rulesAgree = perRule.every((x) => x.mine === x.claimed);
    add('price-recompute',
      `Price recomputed independently: payable ${fmt(mine.payable)}, saved ${fmt(mine.saved_cents)}`,
      mine.payable === claimed.payable && mine.saved_cents === claimed.saved_cents
        && engine.payable === mine.payable && rulesAgree,
      `auditor recompute ${fmt(mine.payable)} · kitchen's engine on the same published inputs ${fmt(engine.payable)} · order claims ${fmt(claimed.payable)}`,
      [
        ...mine.itemDetail,
        `goods ${fmt(mine.goods)} + packing ${fmt(mine.pack)} = threshold base ${fmt(mine.base)} (promo base ${fmt(mine.basePromo)})`,
        ...perRule.filter((x) => x.mine !== 0 || x.claimed !== 0).map((x) => `${x.rule}: recomputed ${fmt(x.mine)} vs order claims ${fmt(x.claimed)}`),
        `total saved: recomputed ${fmt(mine.saved_cents)} vs order claims ${fmt(claimed.saved_cents)}`,
      ]);
    // --- 3. the quote inside the order is the quote the kitchen issues now ---
    const fresh = await getJSON(`${kitchenOrigin}/api/quote`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: basket, wallet, is_first_order_at_merchant: false, is_member: false }),
    });
    add('quote-is-kitchens-own', 'The quote the order carries is the quote the kitchen\u2019s own engine issues for this basket',
      fresh.json?.quote?.payable === claimed.payable,
      `fresh quote from ${kitchenOrigin}/api/quote: ${fmt(fresh.json?.quote?.payable ?? NaN)} · order carries ${fmt(claimed.payable)}`,
      ['a quote is read-only: asking for it changes nothing, and a kitchen that changed its prices after the fact would be caught here']);
  }

  // --- 4. dispatch: re-score the rider pool as it stood at assignment ---
  const job = (await getJSON(`${DISPATCH()}/api/job/${orderId}`)).json?.job;
  if (!job) {
    add('dispatch-rescore', 'Courier assignment re-scored', false, `the dispatch station holds no job for ${orderId}`);
  } else {
    const ridersNow = (await getJSON(`${DISPATCH()}/api/riders`)).json.riders;
    // If the job is still in flight, the assigned rider's current state
    // includes this very order; remove it to rebuild the assignment-time pool.
    // (Once DELIVERED, the station has already handed the load back.)
    const pool = ridersNow.map((r) => {
      if (job.status === 'DELIVERED' || r.id !== job.rider.id) return JSON.parse(JSON.stringify(r));
      const copy = JSON.parse(JSON.stringify(r));
      copy.load = Math.max(0, copy.load - 1);
      copy.in_flight = copy.in_flight.filter((o) => o.order_id !== orderId);
      return copy;
    });
    const result = assign(pool, {
      order_id: orderId, restaurant_id: job.restaurant_id,
      restaurantPos: job.route?.restaurant || kitchen.pos, customerPos: job.route?.customer || data.wallet.customer_pos,
      would_batch: false, same_building_as_in_flight: false,
    });
    const rankedAgree = result.ok && job.assignment?.ranked
      && result.ranked.length === job.assignment.ranked.length
      && result.ranked.every((x, i) => x.rider_id === job.assignment.ranked[i].rider_id && Math.abs(x.score - job.assignment.ranked[i].score) <= 0.0015);
    add('dispatch-rescore',
      `Courier assignment re-scored: ${job.rider.name} wins again at ${job.assignment?.score}`,
      result.ok && result.rider.id === job.rider.id && Math.abs(result.score - job.assignment.score) <= 0.0015 && !!rankedAgree,
      `auditor re-score ${result.ok ? result.score.toFixed(3) : 'no assignment'} · dispatch recorded ${job.assignment?.score} at assignment time`,
      [
        'published formula D3: score = 0.45·distance + 0.30·load + 0.15·route + 0.10·rating, after the D1 filter and D2 timeout check',
        ...(result.ok ? result.ranked.map((x) => `${x.name}: ${x.score.toFixed(3)} (${x.distance_km} km away, load ${x.load})`) : []),
        ...(job.assignment?.ranked || []).map((x) => `as recorded by dispatch — ${x.name}: ${x.score}`),
      ]);
  }

  // --- 5. event chain: one story, told by two origins, in order ---
  const FLOW = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERING', 'DELIVERED'];
  const flowIdx = order.events.map((e) => FLOW.indexOf(e.event)).filter((i) => i >= 0);
  const flowOrdered = flowIdx.every((x, i) => i === 0 || x >= flowIdx[i - 1]);
  const allSteps = order.status !== 'DELIVERED' || FLOW.every((s) => order.events.some((e) => e.event === s));
  const refsAgree = !!job && job.order_id === order.id && job.restaurant_id === order.restaurant_id
    && order.dispatch?.job?.rider?.id === job.rider.id;
  add('event-chain', 'Event chain is monotone and both origins tell the same story',
    monotonic(order.events) && flowOrdered && allSteps && (!job || monotonic(job.events)) && refsAgree,
    `${order.events.length} events on the kitchen's copy${job ? `, ${job.events.length} on the dispatch copy` : ''}; references ${refsAgree ? 'agree' : 'DISAGREE'}`,
    [
      order.events.map((e) => `${e.event}@${e.at}`).join('  →  '),
      ...(job ? [`dispatch copy: ${job.events.map((e) => `${e.event}@${e.at}`).join('  →  ')}`] : ['dispatch copy missing']),
    ]);

  // --- 6. the contrast case: Luna must fail, and fail closed ---
  const lunaDoc = (await getJSON(`${pubOrigin(LUNA.port)}/agentfacts.json`)).json;
  const lv = await verifyAgentFacts(lunaDoc, Date.now());
  const lunaSig = lv.checks.find((c) => c.name === 'signature');
  const lunaPermit = lv.checks.find((c) => c.name === 'credential:food_service_permit');
  add('luna-fail-closed', 'Contrast case: Luna Dumpling House is refused — its permit is expired',
    lv.ok === false && lunaSig?.ok === true && lunaPermit?.ok === false,
    `Luna's signature is genuine, but ${lunaPermit?.detail} — so the kitchen is hidden and unorderable`,
    [`failed check: ${lunaPermit?.name} — ${lunaPermit?.detail}`, 'same verification code, same rules: a real signature does not rescue an expired permit']);

  // --- 7. the auditor submits to its own rules ---
  try {
    const ownDoc = JSON.parse(readFileSync(join(here, 'public', 'agentfacts.json'), 'utf8'));
    const ov = await verifyAgentFacts(ownDoc, Date.now());
    add('auditor-self-facts', 'The auditor\u2019s own AgentFacts verify under the same rules', ov.ok,
      ov.ok ? `key_id ${ownDoc.facts.key_id}; this station publishes its identity the same way it demands of kitchens` : ov.failed_reason);
  } catch (e) {
    add('auditor-self-facts', 'The auditor\u2019s own AgentFacts verify under the same rules', false, `auditor facts unreadable: ${e.message}`);
  }

  return {
    ok: checks.every((c) => c.ok), order_id: orderId, state: 'AUDITED', audited_at: auditedAt,
    restaurant: { id: kitchen.id, name: kitchen.name, origin: kitchenOrigin },
    order_status: order.status, placed_at: order.placed_at,
    recompute: { lines: mine.lines, payable_cents: mine.payable, saved_cents: mine.saved_cents, claimed_payable_cents: claimed.payable, claimed_saved_cents: claimed.saved_cents },
    checks,
    note: 'The auditor never uses the order\u2019s delivery address or phone: verifying a dinner needs signatures, prices and timestamps, not personal data.',
  };
}

const api = {
  'GET /api/audit/:orderId': async ({ params }) => {
    try {
      const report = await auditOrder(params.orderId);
      return { ok: report.ok, report };
    } catch (e) {
      return { status: 502, body: { ok: false, error: `audit failed: ${e.message}` } };
    }
  },
  'GET /api/health': async () => ({ ok: true, station: 'dishmesh-auditor', motto: 'Don\u2019t trust the app. Verify the dinner.' }),
};

// PORT: host-injected listen port per service; local default 8007 when unset.
await createServer({ port: Number(process.env.PORT || 8007), root: join(here, 'public'), api, name: 'auditor' });
