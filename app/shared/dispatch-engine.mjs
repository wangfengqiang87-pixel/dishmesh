// DishMesh dispatch engine — deterministic implementation of D1–D9 (MEITUAN-DISTILL §5.2).
// Pure functions, no I/O. Distances in km, times in minutes.
// Coordinates: demo grid in km around Maple Row (0,0). Angles in degrees.

export const DISPATCH_PARAMS = {
  MAX_LOAD: 3,            // D1
  SERVICE_RADIUS_KM: 3,   // D1
  SLACK_MIN: 10,          // D2
  WEIGHTS: { dist: 0.45, load: 0.30, route: 0.15, rating: 0.10 }, // D3
  NOVICE_MAX_KM: 1.5,     // D5
  BATCH_MAX: 2,           // D4: max orders per trip
  AVG_SPEED_KMH: 15,      // D6
  HANDOVER_MIN: 3,        // D6
  ANOMALY_PAD_SLOW_PREP_MIN: 5, // D6
  ANOMALY_PAD_RAIN_MIN: 8,      // D6
  ETA_WINDOW_MIN: 10,     // D6: output [eta, eta+10]
};

export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// angle between the rider's in-flight destination direction and the new order's
// direction, seen from the restaurant. 0° = same way.
export function headingAngle(restaurant, riderDest, newDest) {
  const v1 = { x: riderDest.x - restaurant.x, y: riderDest.y - restaurant.y };
  const v2 = { x: newDest.x - restaurant.x, y: newDest.y - restaurant.y };
  const m1 = Math.hypot(v1.x, v1.y) || 1;
  const m2 = Math.hypot(v2.x, v2.y) || 1;
  const cos = Math.max(-1, Math.min(1, (v1.x * v2.x + v1.y * v2.y) / (m1 * m2)));
  return (Math.acos(cos) * 180) / Math.PI;
}

// D1: candidate filter. Returns { ok, reason }.
export function filterCandidate(rider, order, params = DISPATCH_PARAMS) {
  if (rider.status !== 'available') return { ok: false, reason: 'RIDER_UNAVAILABLE' };
  if (rider.load >= params.MAX_LOAD) return { ok: false, reason: 'OVERLOADED' };
  const d = dist(rider.pos, order.restaurantPos);
  if (d > params.SERVICE_RADIUS_KM) return { ok: false, reason: 'OUT_OF_RADIUS' };
  if (rider.level === 'novice' && d > params.NOVICE_MAX_KM) return { ok: false, reason: 'NOVICE_TOO_FAR' };
  if (rider.level === 'novice' && order.would_batch) return { ok: false, reason: 'NOVICE_NO_BATCH' };
  return { ok: true, distance_km: d };
}

// D2: taking this order must not push any in-flight order past its promised ETA + slack.
export function passesTimeoutCheck(rider, order, params = DISPATCH_PARAMS) {
  const addedMin = (dist(rider.pos, order.restaurantPos) + dist(order.restaurantPos, order.customerPos))
    / params.AVG_SPEED_KMH * 60;
  for (const o of rider.in_flight || []) {
    if (o.promised_eta_min + params.SLACK_MIN < o.remaining_min + addedMin) {
      return { ok: false, reason: 'WOULD_DELAY_EXISTING_ORDER', order_id: o.order_id };
    }
  }
  return { ok: true };
}

// D3: weighted score. route_score from heading angle / same building.
export function scoreRider(rider, order, params = DISPATCH_PARAMS) {
  const d = dist(rider.pos, order.restaurantPos);
  const distScore = Math.max(0, 1 - d / params.SERVICE_RADIUS_KM);
  const loadScore = 1 - rider.load / params.MAX_LOAD;
  let routeScore = 0;
  if (order.same_building_as_in_flight) routeScore = 1;
  else if ((rider.in_flight || []).length > 0) {
    const angles = rider.in_flight.map((o) => headingAngle(order.restaurantPos, o.customerPos, order.customerPos));
    const best = Math.min(...angles);
    routeScore = best <= 45 ? 1 : best <= 90 ? 0.5 : 0;
  } else {
    routeScore = 0.5; // no in-flight order: neutral, neither顺路 nor against
  }
  const ratingScore = (rider.rating || 5) / 5;
  const w = params.WEIGHTS;
  const score = w.dist * distScore + w.load * loadScore + w.route * routeScore + w.rating * ratingScore;
  return { score, parts: { dist_score: distScore, load_score: loadScore, route_score: routeScore, rating_score: ratingScore }, distance_km: d };
}

// D1–D3: pick the best rider, or fail closed (D7).
export function assign(riders, order, params = DISPATCH_PARAMS) {
  const failures = [];
  const scored = [];
  for (const rider of riders) {
    const f = filterCandidate(rider, order, params);
    if (!f.ok) { failures.push({ rider_id: rider.id, reason: f.reason }); continue; }
    const t = passesTimeoutCheck(rider, order, params);
    if (!t.ok) { failures.push({ rider_id: rider.id, reason: t.reason }); continue; }
    const s = scoreRider(rider, order, params);
    scored.push({ rider, ...s });
  }
  if (scored.length === 0) {
    return {
      ok: false, code: 'NO_COURIER_AVAILABLE',
      reasons: summarizeFailures(failures),
      failures,
    };
  }
  scored.sort((a, b) => (b.score - a.score) || (a.distance_km - b.distance_km));
  const best = scored[0];
  return {
    ok: true, rider: best.rider, score: best.score, parts: best.parts,
    distance_km: best.distance_km, ranked: scored.map((s) => ({
      rider_id: s.rider.id, name: s.rider.name, score: +s.score.toFixed(3),
      distance_km: +s.distance_km.toFixed(2), load: s.rider.load,
    })),
  };
}

function summarizeFailures(failures) {
  const counts = {};
  for (const f of failures) counts[f.reason] = (counts[f.reason] || 0) + 1;
  return counts;
}

// D6: ETA = max(segment sum, distance method) + anomaly pads; output a window.
export function estimateEta({ prepWaitMin, rideToStoreMin, rideToCustomerMin, distanceKm, slowPrep, raining }, params = DISPATCH_PARAMS) {
  const segments = prepWaitMin + rideToStoreMin + rideToCustomerMin + params.HANDOVER_MIN;
  const byDistance = (distanceKm / params.AVG_SPEED_KMH) * 60;
  let eta = Math.max(segments, byDistance);
  const pads = [];
  if (slowPrep) { eta += params.ANOMALY_PAD_SLOW_PREP_MIN; pads.push(`slow prep +${params.ANOMALY_PAD_SLOW_PREP_MIN}m`); }
  if (raining) { eta += params.ANOMALY_PAD_RAIN_MIN; pads.push(`rain +${params.ANOMALY_PAD_RAIN_MIN}m`); }
  return {
    eta_min: Math.round(eta),
    window_min: [Math.round(eta), Math.round(eta) + params.ETA_WINDOW_MIN],
    method: segments >= byDistance ? 'segments' : 'distance',
    pads,
  };
}

// D9: event contract — ordered lifecycle, each event timestamped with its source.
export const EVENT_FLOW = ['ASSIGNED', 'ARRIVED_STORE', 'PICKED_UP', 'DELIVERING', 'DELIVERED'];
export function nextEvent(current) {
  const i = EVENT_FLOW.indexOf(current);
  return i >= 0 && i < EVENT_FLOW.length - 1 ? EVENT_FLOW[i + 1] : null;
}
