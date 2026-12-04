// Build step: copy the official agentify runtime (skills/agentify-website/runtime)
// into every site's public/runtime/ — this is what the agentify workflow does
// (cp -R SKILL_DIR/runtime <out>/runtime). The bridge page loads
// ../runtime/action-bridge.js; without it, check_partner.mjs fails and another
// site's runtime cannot run this network in its visitor's browser.
import { cpSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = '/tmp/agentic-web-official/skills/agentify-website/runtime';
if (!existsSync(src)) {
  console.error('official runtime not found at', src, '- clone cognizant-ai-labs/agentic-web first');
  process.exit(1);
}
for (const s of ['consumer', 'ember-oak', 'lemon-lane', 'casa-verde', 'luna-dumpling', 'dispatch', 'auditor']) {
  cpSync(src, join(root, 'sites', s, 'public', 'runtime'), { recursive: true });
  console.log(s, '-> public/runtime/');
}
