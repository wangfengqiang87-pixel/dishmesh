// Dispatch station site actions (declared in agent-manifest.json `actions`).
async function getJSON(url, opts) {
  const r = await fetch(url, opts);
  return r.json();
}

export async function request_courier({ order_id, restaurant_id, restaurantPos, customerPos, prep_slow = false, raining = false }) {
  return getJSON('/api/request_courier', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ order_id, restaurant_id, restaurantPos, customerPos, prep_slow, raining }),
  });
}

export async function courier_status({ order_id }) {
  return getJSON(`/api/job/${order_id}`);
}

export async function report_issue({ order_id, reason }) {
  return getJSON(`/api/job/${order_id}/report-issue`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }),
  });
}

export const DispatchActions = { request_courier, courier_status, report_issue };
