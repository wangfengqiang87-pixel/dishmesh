// Build-time step: generate one Ed25519 demo keypair per restaurant, sign its
// AgentFacts, and publish { facts, signature } as agentfacts.json.
// DEMO KEYS ONLY — these are not real business credentials. Private keys stay in
// build/keys/ (never published, never shipped to the hosted site).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateKeypair, exportPublicKeyJwk, exportPrivateKeyJwk, signFacts } from '../shared/agentfacts.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const data = JSON.parse(readFileSync(join(root, 'shared/data/demo-data.json'), 'utf8'));

for (const r of data.restaurants) {
  const kp = await generateKeypair();
  const pub = await exportPublicKeyJwk(kp);
  const priv = await exportPrivateKeyJwk(kp);
  const facts = { ...r.facts, key_id: `${r.id.toUpperCase()}-2026-04`, public_key_jwk: pub };
  const signature = await signFacts(facts, kp.privateKey);
  const doc = { facts, signature, signed_at: new Date().toISOString(), note: 'Demo-only Ed25519 signature. Not a real business credential.' };
  const siteDir = join(root, 'sites', r.id, 'public');
  mkdirSync(siteDir, { recursive: true });
  writeFileSync(join(siteDir, 'agentfacts.json'), JSON.stringify(doc, null, 2));
  mkdirSync(join(root, 'keys'), { recursive: true });
  writeFileSync(join(root, 'keys', `${r.id}.private.json`),
    JSON.stringify({ note: 'DEMO-ONLY private key. Never publish.', key_id: facts.key_id, jwk: priv }, null, 2));
  console.log(r.id, '-> agentfacts.json signed, key', facts.key_id);
}
console.log('done');
