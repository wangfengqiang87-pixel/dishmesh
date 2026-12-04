// One-shot origin switch for DishMesh: point every public (browser-facing)
// origin at new base URLs, regenerate the spec triplet, and re-sign AgentFacts.
//
// Usage:
//   node tools/set-origins.mjs origins.json     # {"8001":"https://...", ...}
//   node tools/set-origins.mjs                  # back to localhost defaults
//
// What it touches:
//   - sites/*/public/site-actions.js   DISPATCH_ORIGIN const (kitchens)
//   - sites/consumer/public/tracking.html  DISPATCH const + dispatch link
//   - shared/data/demo-data.json       facts attestation URLs (kitchen-live)
//   - then runs gen-networks.mjs (with DISHMESH_ORIGINS) and sign-facts.mjs.
// Server-to-server calls (kitchen->dispatch, dispatch->kitchen) follow the
// same DISHMESH_ORIGINS map at runtime (shared/restaurant-server.mjs and
// sites/dispatch/server.mjs read it, falling back to localhost when unset).
// After running this, restart the servers with the same DISHMESH_ORIGINS env.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORTS = [8001, 8002, 8003, 8004, 8005, 8006];
const KITCHEN_PORT = { 'ember-oak': 8002, 'lemon-lane': 8003, 'casa-verde': 8004, 'luna-dumpling': 8006 };

const origins = {};
if (process.argv[2]) {
  const given = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  for (const p of PORTS) {
    if (!given[p]) { console.error(`origins file is missing port ${p}`); process.exit(1); }
    origins[p] = String(given[p]).replace(/\/$/, '');
  }
  // 8007 (auditor) is optional: older origins files predate the seventh
  // origin. When present it is switched like the rest; when absent the
  // auditor's generated files fall back to localhost:8007 (gen-networks).
  if (given[8007]) origins[8007] = String(given[8007]).replace(/\/$/, '');
} else {
  for (const p of PORTS) origins[p] = `http://localhost:${p}`;
  origins[8007] = 'http://localhost:8007';
}
const env = { ...process.env, DISHMESH_ORIGINS: JSON.stringify(origins) };

function patch(path, fn) {
  if (!existsSync(path)) return;
  const before = readFileSync(path, 'utf8');
  const after = fn(before);
  if (after !== before) { writeFileSync(path, after); console.log('patched', path.replace(root + '/', '')); }
}

// 1. Kitchen site-actions: dispatch origin const.
for (const id of Object.keys(KITCHEN_PORT)) {
  patch(join(root, 'sites', id, 'public', 'site-actions.js'),
    (s) => s.replace(/const DISPATCH_ORIGIN = '[^']*';/, `const DISPATCH_ORIGIN = '${origins[8005]}';`));
}
// 2. Consumer tracking page: dispatch origin const + outbound link, and the
//    auditor origin const behind the "Verify this dinner" link.
patch(join(root, 'sites', 'consumer', 'public', 'tracking.html'),
  (s) => s.replace(/const DISPATCH = '[^']*';/, `const DISPATCH = '${origins[8005]}';`)
          .replace(/const AUDITOR = '[^']*';/, `const AUDITOR = '${origins[8007]}';`)
          .replace(/(href=")https?:\/\/[^"]*(" target="_blank">see the match)/,
                   `$1${origins[8005]}/$2`));
// 3. Demo data: attestation URLs inside the (to-be-re-signed) AgentFacts.
//    Parse the JSON to learn, in file order, which restaurants carry an
//    open_kitchen_live attestation, then rewrite those URLs in the raw text
//    (works in both directions: localhost <-> https), preserving formatting.
{
  const dataPath = join(root, 'shared', 'data', 'demo-data.json');
  const parsed = JSON.parse(readFileSync(dataPath, 'utf8'));
  const withLive = parsed.restaurants.filter(
    (r) => (r.facts?.attestations || []).some((a) => a.type === 'open_kitchen_live'));
  let i = 0;
  patch(dataPath, (s) => s.replace(/https?:\/\/[^" ]+\/kitchen-live/g,
    () => `${origins[withLive[i++]?.port]}/kitchen-live`));
}

// 4. Regenerate the spec triplet with the new origins, then re-sign facts.
execFileSync('node', [join(root, 'tools', 'gen-networks.mjs')], { stdio: 'inherit', env });
execFileSync('node', [join(root, 'tools', 'sign-facts.mjs')], { stdio: 'inherit', env });
console.log('origins now:', origins);
