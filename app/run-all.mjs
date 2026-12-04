// Boot all seven DishMesh origins. Run from build/: `node run-all.mjs`
// Ports: 8001 consumer · 8002 Ember & Oak · 8003 Lemon Lane · 8004 Casa Verde
//        8005 dispatch · 8006 Luna Dumpling House (expired permit, static only)
//        8007 auditor (Proof-of-Dinner, read-only)
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const sites = ['consumer', 'ember-oak', 'lemon-lane', 'casa-verde', 'dispatch', 'luna-dumpling', 'auditor'];
const children = [];
for (const s of sites) {
  const child = spawn(process.execPath, [join(root, 'sites', s, 'server.mjs')], { stdio: 'inherit' });
  children.push(child);
}
const shutdown = () => { for (const c of children) c.kill(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
console.log('DishMesh up. Consumer: http://localhost:8001');
