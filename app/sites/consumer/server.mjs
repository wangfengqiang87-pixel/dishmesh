// Consumer site server (:8001) — DishMesh.
// Serves the customer mobile pages and the demo user's own wallet/directory.
// Orders themselves live on the kitchen origins; the browser talks to them
// cross-origin (that is the point of the demo).
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../shared/serve.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const data = JSON.parse(readFileSync(join(root, 'shared/data/demo-data.json'), 'utf8'));

// Public origins per port (same DISHMESH_ORIGINS env as tools/gen-networks.mjs);
// the directory below hands these browser-facing origins to the client, and
// the server-to-server hops (restaurant-server / dispatch) read the same map.
const ORIGINS = JSON.parse(process.env.DISHMESH_ORIGINS || '{}');
const pubOrigin = (port) => ORIGINS[port] || `http://localhost:${port}`;

const api = {
  'GET /api/directory': async () => ({
    ok: true,
    kitchens: data.restaurants.map((r) => ({
      id: r.id, name: r.name, cuisine: r.cuisine, origin: pubOrigin(r.port),
      network: r.id.replace(/-/g, '_'), rating: r.rating, monthly_orders: r.monthly_orders,
      distance_km: r.distance_km, eta_text: r.eta_text,
      delivery_fee_cents: r.delivery_fee_cents, min_order_cents: r.min_order_cents,
    })),
  }),
  'GET /api/wallet': async () => ({ ok: true, wallet: data.wallet }),
};

// PORT: Render (and other hosts) inject their own listen port per service;
// fall back to the local default 8001 when unset (run-all / selfcheck).
await createServer({ port: Number(process.env.PORT || 8001), root: join(root, 'sites/consumer/public'), api, name: 'consumer' });
