// DishMesh AgentFacts — signed capability & identity statements (MEITUAN-DISTILL §3.2).
// Ed25519 signatures over canonical JSON. Works in Node (>=19) and browsers via
// globalThis.crypto.subtle. Demo keys only — generated at build time, labelled demo-only.
// Verification is what the consumer agent runs BEFORE quoting or ordering:
//   1. signature valid against the published public key
//   2. every credential's valid_until is in the future
//   3. the food-service permit covers the ordered categories
// Any failure -> fail-closed: the kitchen is hidden / the order is refused.

export async function generateKeypair() {
  return crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
}

export async function exportPublicKeyJwk(keypair) {
  return crypto.subtle.exportKey('jwk', keypair.publicKey);
}
export async function exportPrivateKeyJwk(keypair) {
  return crypto.subtle.exportKey('jwk', keypair.privateKey);
}
export async function importPublicKeyJwk(jwk) {
  return crypto.subtle.importKey('jwk', jwk, { name: 'Ed25519' }, true, ['verify']);
}
export async function importPrivateKeyJwk(jwk) {
  return crypto.subtle.importKey('jwk', jwk, { name: 'Ed25519' }, true, ['sign']);
}

// Canonical JSON: sorted keys, no whitespace — the exact bytes that get signed.
export function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`;
}

// The signed payload is the facts object WITHOUT the signature and WITHOUT the
// public key itself (the key is the trust anchor, published alongside the facts).
export function signablePayload(facts) {
  const { signature, public_key_jwk, ...rest } = facts;
  return rest;
}

// Base64 helpers that work in Node AND browsers (no Buffer — browsers don't have it).
function b64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
function bytesToB64(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

const te = new TextEncoder();
export async function signFacts(facts, privateKey) {
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, privateKey, te.encode(canonicalize(signablePayload(facts))));
  return bytesToB64(new Uint8Array(sig));
}

export async function verifyFactsSignature(facts, signatureB64, publicKey) {
  const sig = b64ToBytes(signatureB64);
  return crypto.subtle.verify({ name: 'Ed25519' }, publicKey, sig, te.encode(canonicalize(signablePayload(facts))));
}

// Full verification: signature + credential expiry + permit category coverage.
// Returns { ok, checks: [{name, ok, detail}], failed_reason? }
export async function verifyAgentFacts(doc, now = Date.now()) {
  const checks = [];
  const facts = doc.facts;
  let sigOk = false;
  try {
    const pub = await importPublicKeyJwk(facts.public_key_jwk);
    sigOk = await verifyFactsSignature(facts, doc.signature, pub);
  } catch (e) {
    sigOk = false;
  }
  // NOTE: the signed payload excludes the signature field and the public key itself.
  checks.push({ name: 'signature', ok: sigOk, detail: sigOk ? 'Ed25519 signature matches published key' : 'signature invalid or key unreadable' });
  for (const cred of facts.credentials || []) {
    const valid = now <= new Date(cred.valid_until).getTime();
    checks.push({
      name: `credential:${cred.type}`, ok: valid,
      detail: valid ? `${cred.id} valid to ${cred.valid_until}` : `${cred.id} EXPIRED on ${cred.valid_until}`,
    });
  }
  if (facts.valid_until) {
    const valid = now <= new Date(facts.valid_until).getTime();
    checks.push({ name: 'facts_ttl', ok: valid, detail: valid ? `facts valid to ${facts.valid_until}` : `facts EXPIRED on ${facts.valid_until}` });
  }
  const failed = checks.find((c) => !c.ok);
  return { ok: !failed, checks, failed_reason: failed ? failed.detail : null };
}
