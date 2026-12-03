// Luna Dumpling House (:8006) — static only. Its food-service permit expired
// 2026-11-12, so its AgentFacts fail verification and the consumer agent hides it.
// No ordering API: the kitchen is not orderable until it renews and re-signs.
import { createServer } from '../../shared/serve.mjs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// PORT: host-injected listen port per service; local default 8006 when unset.
await createServer({ port: Number(process.env.PORT || 8006), root: join(root, 'sites/luna-dumpling/public'), api: {}, name: 'luna-dumpling' });
