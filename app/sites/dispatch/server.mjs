// Dispatch station server (:8005) — courier matching, D1–D9.
// Owns rider state and job event timelines. Events are confirmed back to the
// kitchen (POST /api/order/:id/event) and polled by the consumer.
// Demo clock: event progression is compressed (seconds, not minutes) so the
// tracking page visibly advances; the ETA window shown to the user is the
// honest computed one (D6), not the compressed demo timers.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../shared/serve.mjs';
import { assign, estimateEta, EVENT_FLOW } from '../../shared/dispatch-engine.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const data = JSON.parse(readFileSync(join(root, 'shared/data/demo-data.json'), 'utf8'));

// Public origins per port (same DISHMESH_ORIGINS env as tools/set-origins.mjs
// and sites/consumer/server.mjs). Server-to-server callbacks to the kitchens
// go through this map, so on a multi-origin host they use the public https
// origins; locally (no map set) they fall back to localhost, unchanged.
const ORIGINS = JSON.parse(process.env.DISHMESH_ORIGINS || '{}');
const pubOrigin = (port) => ORIGINS[port] || `http://localhost:${port}`;

const riders = JSON.parse(JSON.stringify(data.riders));
const jobs = new Map();
let busyAll = false;

// demo-compressed progression: ASSIGNED -> ARRIVED_STORE -> PICKED_UP -> DELIVERING -> DELIVERED
const DEMO_STEPS = [
  { event: 'ARRIVED_STORE', afterMs: 8000, note: 'Courier arrived at the kitchen.' },
  { event: 'PICKED_UP', afterMs: 16000, note: 'Courier collected the sealed bag.' },
  { event: 'DELIVERING', afterMs: 20000, note: 'Courier is on the way to you.' },
  { event: 'DELIVERED', afterMs: 45000, note: 'Delivered. Confirmed by the courier station.' },
];

async function notifyKitchen(job, event, note) {
  const kitchen = data.restaurants.find((r) => r.id === job.restaurant_id);
  if (!kitchen) return;
  try {
    await fetch(`${pubOrigin(kitchen.port)}/api/order/${job.order_id}/event`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event, note, source: 'dispatch' }),
    });
  } catch { /* kitchen unreachable: the job still records the event; consumer polls dispatch directly */ }
}

const api = {
  'GET /api/riders': async () => ({ ok: true, riders: riders.map((r) => ({ ...r, in_flight: r.in_flight })) }),
  'GET /api/jobs': async () => ({ ok: true, jobs: [...jobs.values()].map(publicJob) }),

  'POST /api/request_courier': async ({ body }) => {
    const order = {
      order_id: body.order_id, restaurant_id: body.restaurant_id,
      restaurantPos: body.restaurantPos, customerPos: body.customerPos,
      would_batch: false, same_building_as_in_flight: false,
    };
    const pool = busyAll ? riders.map((r) => ({ ...r, load: 3 })) : riders;
    const result = assign(pool, order);
    if (!result.ok) {
      return { ok: false, code: result.code, reasons: result.reasons, failures: result.failures };
    }
    const rider = riders.find((x) => x.id === result.rider.id);
    const rideToStore = (result.distance_km / 15) * 60;
    const rideToCustomer = (Math.hypot(order.customerPos.x - order.restaurantPos.x, order.customerPos.y - order.restaurantPos.y) / 15) * 60;
    const eta = estimateEta({
      prepWaitMin: 0, rideToStoreMin: rideToStore, rideToCustomerMin: rideToCustomer,
      distanceKm: result.distance_km + Math.hypot(order.customerPos.x - order.restaurantPos.x, order.customerPos.y - order.restaurantPos.y),
      slowPrep: !!body.prep_slow, raining: !!body.raining,
    });
    rider.load += 1;
    rider.in_flight.push({ order_id: order.order_id, customerPos: order.customerPos, promised_eta_min: eta.window_min[1], remaining_min: eta.eta_min });
    const job = {
      order_id: order.order_id, restaurant_id: order.restaurant_id,
      rider: { id: rider.id, name: rider.name, rating: rider.rating, vehicle: rider.vehicle },
      assignment: { score: +result.score.toFixed(3), parts: result.parts, distance_km: +result.distance_km.toFixed(2), ranked: result.ranked },
      eta_window_min: eta.window_min, eta_method: eta.method, eta_pads: eta.pads,
      // Map geometry + planned event times: the consumer tracking map derives
      // the courier's position purely from these coordinates and the event
      // timestamps (actual `events`, falling back to this `schedule`), so a
      // page refresh always shows the position the confirmed timeline implies.
      route: {
        rider_start: { x: rider.pos.x, y: rider.pos.y },
        restaurant: { x: order.restaurantPos.x, y: order.restaurantPos.y },
        customer: { x: order.customerPos.x, y: order.customerPos.y },
      },
      schedule: DEMO_STEPS.map((s) => ({ event: s.event, at: new Date(Date.now() + s.afterMs).toISOString() })),
      events: [{ event: 'ASSIGNED', at: new Date().toISOString(), note: `${rider.name} assigned. Score ${result.score.toFixed(3)} — nearest with a light load, riding in your direction.`, source: 'dispatch' }],
      status: 'ASSIGNED',
    };
    jobs.set(order.order_id, job);
    for (const step of DEMO_STEPS) {
      setTimeout(async () => {
        if (job.status === 'DELIVERED' || job.reassigned) return;
        job.status = step.event;
        job.events.push({ event: step.event, at: new Date().toISOString(), note: step.note, source: 'dispatch' });
        if (step.event === 'DELIVERED') { rider.load = Math.max(0, rider.load - 1); rider.in_flight = rider.in_flight.filter((o) => o.order_id !== order.order_id); }
        await notifyKitchen(job, step.event, step.note);
      }, step.afterMs).unref();
    }
    await notifyKitchen(job, 'ASSIGNED', job.events[0].note);
    return { ok: true, job: publicJob(job) };
  },

  'GET /api/job/:id': async ({ params }) => {
    const job = jobs.get(params.id);
    if (!job) return { status: 404, body: { ok: false, error: 'unknown job' } };
    return { ok: true, job: publicJob(job) };
  },

  // D8: courier reports an issue (or pickup times out) -> reassign, excluding the original rider.
  'POST /api/job/:id/report-issue': async ({ params, body }) => {
    const job = jobs.get(params.id);
    if (!job) return { status: 404, body: { ok: false, error: 'unknown job' } };
    const order = {
      order_id: job.order_id, restaurant_id: job.restaurant_id,
      restaurantPos: data.restaurants.find((r) => r.id === job.restaurant_id).pos,
      customerPos: data.wallet.customer_pos, would_batch: false, same_building_as_in_flight: false,
    };
    const pool = riders.filter((r) => r.id !== job.rider.id);
    const result = assign(pool, order);
    if (!result.ok) return { ok: false, code: result.code, reasons: result.reasons };
    const old = riders.find((x) => x.id === job.rider.id);
    old.load = Math.max(0, old.load - 1);
    old.in_flight = old.in_flight.filter((o) => o.order_id !== job.order_id);
    const rider = riders.find((x) => x.id === result.rider.id);
    rider.load += 1;
    job.reassigned = { from: job.rider.name, to: rider.name, reason: body.reason || 'PICKUP_TIMEOUT' };
    job.rider = { id: rider.id, name: rider.name, rating: rider.rating, vehicle: rider.vehicle };
    // Map follows the new courier: restart geometry from their position and
    // drop the old plan (the reassigned job has no scheduled demo steps).
    if (job.route) job.route = { ...job.route, rider_start: { x: rider.pos.x, y: rider.pos.y } };
    job.schedule = [];
    job.assignment = { score: +result.score.toFixed(3), parts: result.parts, distance_km: +result.distance_km.toFixed(2), ranked: result.ranked };
    job.events.push({ event: 'REASSIGNED', at: new Date().toISOString(), note: `${body.reason || 'Pickup timeout'} — reassigned from ${job.reassigned.from} to ${rider.name}.`, source: 'dispatch' });
    await notifyKitchen(job, 'REASSIGNED', job.events[job.events.length - 1].note);
    return { ok: true, job: publicJob(job) };
  },

  // Test hook (labelled): force the D7 no-courier path for the fail-closed demo.
  'POST /api/test/busy-all': async ({ body }) => {
    busyAll = !!body.busy;
    return { ok: true, busy_all: busyAll };
  },
};

function publicJob(job) { return { ...job }; }

// PORT: host-injected listen port per service; local default 8005 when unset.
await createServer({ port: Number(process.env.PORT || 8005), root: join(root, 'sites/dispatch/public'), api, name: 'dispatch' });
