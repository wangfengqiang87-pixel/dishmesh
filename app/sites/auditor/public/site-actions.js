// Auditor station site actions (declared in agent-manifest.json `actions`).
// Read-only: an audit recomputes and reports; it never changes anything.
async function getJSON(url, opts) {
  const r = await fetch(url, opts);
  return r.json();
}

export async function verify_order({ order_id }) {
  return getJSON(`/api/audit/${encodeURIComponent(order_id || 'DM-2481')}`);
}

export async function audit_report({ order_id }) {
  return verify_order({ order_id });
}

export const AuditorActions = { verify_order, audit_report };
