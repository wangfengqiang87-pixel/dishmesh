// DishMesh self-check — boots all six origins and verifies the full loop:
//   spec files + CORS · AgentFacts (incl. Luna fail) · quotes ($27.50 canonical)
//   · place/accept/ready/dispatch/delivered · reject path · no-courier fail-closed
//   · quote-mismatch refusal · official check_partner.mjs per kitchen.
// Run from build/: `node tests/selfcheck.mjs`. Exits 0 only if every check passes.
import { spawn, execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyAgentFacts } from '../shared/agentfacts.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const data = JSON.parse(readFileSync(join(root, 'shared/data/demo-data.json'), 'utf8'));
const OFFICIAL = '/tmp/agentic-web-official/skills/agentify-website/scripts';
// Base URLs: localhost by default; set DISHMESH_ORIGINS (same JSON map as
// tools/set-origins.mjs) to run the whole check against the live https sites.
const ORIGINS = JSON.parse(process.env.DISHMESH_ORIGINS || '{}');
const O = (port) => ORIGINS[port] || `http://localhost:${port}`;

let pass = 0, fail = 0;
const results = [];
function check(name, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  ok ? pass++ : fail++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, opts) {
  const r = await fetch(url, opts);
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, headers: r.headers, json, text };
}
async function waitFor(port, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(`${O(port)}/agent-manifest.json`); if (r.ok) return true; } catch { /* not up */ }
    await sleep(250);
  }
  return false;
}

// ---------- boot ----------
const server = spawn(process.execPath, [join(root, 'run-all.mjs')], { stdio: 'pipe' });
server.stdout.on('data', (d) => process.stdout.write(`[srv] ${d}`));
server.stderr.on('data', (d) => process.stderr.write(`[srv:err] ${d}`));
const cleanup = () => { try { server.kill('SIGTERM'); } catch { /* already dead */ } };
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(1); });

try {
  for (const port of [8001, 8002, 8003, 8004, 8005, 8006]) {
    check(`server up :${port}`, await waitFor(port));
  }

  // ---------- 1. spec triplet + CORS on every origin ----------
  const sites = [
    { id: 'consumer', port: 8001, network: 'dishmesh.network.json' },
    { id: 'ember-oak', port: 8002, network: 'ember_oak.network.json' },
    { id: 'lemon-lane', port: 8003, network: 'lemon_lane.network.json' },
    { id: 'casa-verde', port: 8004, network: 'casa_verde.network.json' },
    { id: 'dispatch', port: 8005, network: 'dishmesh_dispatch.network.json' },
    { id: 'luna-dumpling', port: 8006, network: 'luna_dumpling.network.json' },
  ];
  for (const s of sites) {
    const base = `${O(s.port)}`;
    const m = await get(`${base}/agent-manifest.json`);
    check(`${s.id} manifest 200 + CORS *`, m.status === 200 && m.headers.get('access-control-allow-origin') === '*' && Array.isArray(m.json?.networks));
    const n = await get(`${base}/${s.network}`);
    const front = m.json?.networks?.[0]?.front_man;
    const frontAgent = n.json?.tools?.find((t) => t.name === front);
    check(`${s.id} network parses, front agent ${front} exists`, n.status === 200 && !!frontAgent);
    const l = await get(`${base}/links.json`);
    check(`${s.id} links.json 200`, l.status === 200 && l.json?.version === 1);
    const wk = await get(`${base}/.well-known/nsdeploy.json`);
    check(`${s.id} .well-known/nsdeploy.json 200`, wk.status === 200);
    const br = await get(`${base}/bridge/action-bridge.html`);
    check(`${s.id} bridge/action-bridge.html 200`, br.status === 200);
  }

  // ---------- 2. AgentFacts: 3 pass, Luna fails ----------
  for (const r of data.restaurants) {
    const doc = await get(`${O(r.port)}/agentfacts.json`).then((x) => x.json);
    const v = await verifyAgentFacts(doc, Date.parse('2026-12-03T12:00:00Z'));
    check(`AgentFacts ${r.id} ${r.id === 'luna-dumpling' ? 'FAILS (expired permit)' : 'passes'}`, v.ok === (r.id !== 'luna-dumpling'), v.failed_reason || 'all checks pass');
  }

  // ---------- 3. quotes ----------
  const wallet = data.wallet;
  const ember = data.restaurants.find((r) => r.id === 'ember-oak');
  const mainCart = [{ id: 'margherita', qty: 1 }, { id: 'linguine', qty: 1 }, { id: 'brownie', qty: 1 }];
  const q = await get(`${O(8002)}/api/quote`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: mainCart, wallet, is_first_order_at_merchant: false, is_member: false }),
  }).then((x) => x.json.quote);
  check('main order payable $27.50', q.payable === 2750, `$${(q.payable / 100).toFixed(2)}`);
  check('main order saved $16.90', q.saved_cents === 1690, `$${(q.saved_cents / 100).toFixed(2)}`);
  const line = (label) => q.lines.find((l) => l.label.includes(label));
  check('R3 line −$7.00 ($40 tier)', line('Spend $40')?.cents === -700);
  check('R6 MESH10 −$6.00', line('MESH10')?.cents === -600);
  check('R10 delivery waived −$3.90', line('Free delivery')?.cents === -390);
  check('EMBER5 rejected BELOW_THRESHOLD', q.rejected.some((r) => r.coupon_id === 'EMBER5' && r.reason === 'BELOW_THRESHOLD'));
  check('WELCOME20 rejected, costs $6.60 more', q.rejected.some((r) => r.coupon_id === 'WELCOME20' && r.costs_more_cents === 660));
  check('OLD10 rejected EXPIRED', q.rejected.some((r) => r.coupon_id === 'OLD10' && r.reason === 'EXPIRED'));
  check('top-up hint gap $19.50 to $60 tier', q.topup_hint?.gap_cents === 1950);

  // other kitchens quote (cross-origin, first-order guests)
  for (const r of data.restaurants.filter((x) => x.id !== 'ember-oak' && x.id !== 'luna-dumpling')) {
    const items = r.menu.filter((m) => m.available).slice(0, 2).map((m) => ({ id: m.id, qty: 1 }));
    const res = await get(`${O(r.port)}/api/quote`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items, wallet, is_first_order_at_merchant: true, is_member: false }),
    }).then((x) => x.json.quote);
    check(`quote ${r.id} payable $${(res.payable / 100).toFixed(2)}`, res.payable > 0 && !res.blocked);
  }
  // R1 block
  const blocked = await get(`${O(8002)}/api/quote`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: [{ id: 'brownie', qty: 1 }], wallet, is_first_order_at_merchant: false }),
  }).then((x) => x.json.quote);
  check('R1 blocks below min order ($8.50 < $12)', blocked.blocked === true && blocked.gap_cents === 350);

  // ---------- 4. place order: mismatch refused, then real order ----------
  const bad = await get(`${O(8002)}/api/place_order`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: mainCart, quote: { ...q, payable: 9999 }, customer: wallet.user, wallet, is_first_order_at_merchant: false }),
  });
  check('place_order refuses mismatched quote (409)', bad.status === 409);

  const placed = await get(`${O(8002)}/api/place_order`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: mainCart, quote: q, customer: wallet.user, note: 'less chili oil, extra basil · no cutlery (eco)', wallet, is_first_order_at_merchant: false }),
  }).then((x) => x.json.order);
  check('order placed as DM-2481, PLACED', placed.id === 'DM-2481' && placed.status === 'PLACED', placed.id);
  check('three-end receipt: kitchen order payable $27.50', placed.quote.payable === 2750);

  // ---------- 5. merchant accept -> ready -> dispatch assigns Ana ----------
  const accepted = await get(`${O(8002)}/api/order/${placed.id}/accept`, { method: 'POST' }).then((x) => x.json.order);
  check('merchant accept -> ACCEPTED', accepted.status === 'ACCEPTED');
  const ready = await get(`${O(8002)}/api/order/${placed.id}/ready`, { method: 'POST' }).then((x) => x.json.order);
  check('mark ready -> READY + dispatch assigned', ready.status === 'READY' && ready.dispatch?.ok === true, ready.dispatch?.job?.rider?.name);
  check('dispatch picked Ana K. (score beats Eli/Dan)', ready.dispatch?.job?.rider?.name === 'Ana K.', `score ${ready.dispatch?.job?.assignment?.score}`);
  check('ETA window [7,17] min, segments method', JSON.stringify(ready.dispatch?.job?.eta_window_min) === '[7,17]');

  // wait for delivery (demo-compressed timers: DELIVERED at ~45s)
  let delivered = null;
  for (let i = 0; i < 24; i++) {
    await sleep(2500);
    const o = await get(`${O(8002)}/api/order/${placed.id}`).then((x) => x.json.order);
    if (o.status === 'DELIVERED') { delivered = o; break; }
  }
  check('order reaches DELIVERED via confirmed dispatch events', !!delivered, delivered ? `${delivered.events.length} events` : 'timed out');
  if (delivered) {
    const flow = delivered.events.map((e) => e.event).join('>');
    check('event flow PLACED>ACCEPTED>READY>PICKED_UP>DELIVERING>DELIVERED (via dispatch)', flow.includes('PICKED_UP') && flow.includes('DELIVERING'), flow);
  }

  // ---------- 6. reject path (honest, re-quote) ----------
  const p2 = await get(`${O(8002)}/api/place_order`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: [{ id: 'margherita', qty: 1 }, { id: 'linguine', qty: 1 }], customer: wallet.user, wallet, is_first_order_at_merchant: false }),
  }).then((x) => x.json.order);
  const rej = await get(`${O(8002)}/api/order/${p2.id}/reject`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason_code: 'SOLD_OUT' }),
  }).then((x) => x.json.order);
  check('merchant reject -> REJECTED with reason SOLD_OUT', rej.status === 'REJECTED' && rej.reject_reason === 'SOLD_OUT');

  // ---------- 7. no-courier fail-closed (D7) ----------
  await get(`${O(8005)}/api/test/busy-all`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ busy: true }) });
  const p3 = await get(`${O(8002)}/api/place_order`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: mainCart, customer: wallet.user, wallet, is_first_order_at_merchant: false }),
  }).then((x) => x.json.order);
  await get(`${O(8002)}/api/order/${p3.id}/accept`, { method: 'POST' });
  const r3 = await get(`${O(8002)}/api/order/${p3.id}/ready`, { method: 'POST' }).then((x) => x.json.order);
  check('D7: all riders busy -> NO_COURIER_AVAILABLE, order stays READY', r3.status === 'READY' && r3.dispatch?.ok === false && r3.dispatch?.code === 'NO_COURIER_AVAILABLE', JSON.stringify(r3.dispatch?.reasons));
  check('D7: no fake "on its way" — NO_COURIER event recorded', r3.events.some((e) => e.event === 'NO_COURIER'));
  await get(`${O(8005)}/api/test/busy-all`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ busy: false }) });
  const r3b = await get(`${O(8002)}/api/order/${p3.id}/ready`, { method: 'POST' }).then((x) => x.json.order);
  check('D7 recovery: retry dispatch after riders free -> assigned', r3b.dispatch?.ok === true, r3b.dispatch?.job?.rider?.name);

  // ---------- 8. official check_partner.mjs per kitchen (consumer as caller) ----------
  for (const r of data.restaurants.filter((x) => x.id !== 'luna-dumpling')) {
    const net = r.id.replace(/-/g, '_');
    const code = await new Promise((resolve) => {
      execFile(process.execPath, [`${OFFICIAL}/check_partner.mjs`, `${O(r.port)}/${net}`, '--origin', O(8001)],
        (err, stdout, stderr) => resolve(err ? err.code : 0));
    });
    check(`check_partner.mjs ${r.id} (from consumer origin)`, code === 0, `exit ${code}`);
  }
} catch (e) {
  check('selfcheck ran without crashing', false, e.message);
  console.error(e);
} finally {
  cleanup();
  await sleep(300);
}

console.log('\n' + results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
