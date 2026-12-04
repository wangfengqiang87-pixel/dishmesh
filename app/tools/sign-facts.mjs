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
// `--only auditor` (or `--only <restaurant-id>`) signs just that one subject;
// a plain run signs every restaurant and the auditor, as before plus one.
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;

async function signAndPublish({ id, factsBase, siteDir }) {
  const kp = await generateKeypair();
  const pub = await exportPublicKeyJwk(kp);
  const priv = await exportPrivateKeyJwk(kp);
  const facts = { ...factsBase, key_id: `${id.toUpperCase()}-2026-04`, public_key_jwk: pub };
  const signature = await signFacts(facts, kp.privateKey);
  const doc = { facts, signature, signed_at: new Date().toISOString(), note: 'Demo-only Ed25519 signature. Not a real business credential.' };
  mkdirSync(siteDir, { recursive: true });
  writeFileSync(join(siteDir, 'agentfacts.json'), JSON.stringify(doc, null, 2));
  mkdirSync(join(root, 'keys'), { recursive: true });
  writeFileSync(join(root, 'keys', `${id}.private.json`),
    JSON.stringify({ note: 'DEMO-ONLY private key. Never publish.', key_id: facts.key_id, jwk: priv }, null, 2));
  console.log(id, '-> agentfacts.json signed, key', facts.key_id);
}

for (const r of data.restaurants) {
  if (only && only !== r.id) continue;
  await signAndPublish({ id: r.id, factsBase: r.facts, siteDir: join(root, 'sites', r.id, 'public') });
}

// The auditor signs its own facts too — it submits to the same rules it
// enforces. It holds no food credentials (it serves no food); its statement
// is identity + a read-only attestation.
if (!only || only === 'auditor') {
  await signAndPublish({
    id: 'auditor',
    factsBase: {
      operator: {
        legal_name: 'DishMesh Auditor — independent verification agent',
        address: 'Seventh origin on the DishMesh web; reads every origin, writes to none',
      },
      capabilities: {
        read_only: true,
        audits: ['agentfacts_signatures', 'permit_validity_at_order_time', 'price_recomputation', 'dispatch_rescore', 'event_chain_consistency'],
      },
      credentials: [],
      attestations: [
        { type: 'read_only', detail: 'This agent never writes to any origin it audits.' },
        { type: 'motto', detail: 'Don\u2019t trust the app. Verify the dinner.' },
      ],
      valid_until: '2027-12-31T23:59:59Z',
    },
    siteDir: join(root, 'sites', 'auditor', 'public'),
  });
}
console.log('done');
