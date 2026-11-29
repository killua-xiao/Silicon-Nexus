#!/usr/bin/env node
/**
 * Verify Ed25519 envelopes for smoke_test_agent_endpoints.sh
 * Usage: node scripts/verify_agent_envelopes.mjs [BASE_URL]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const base = (process.argv[2] || process.env.SMOKE_BASE || 'https://silinex.xyz').replace(/\/$/, '');
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const keyPath = path.join(root, 'data', 'agent-signing.json');

function sortKeys(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(sortKeys);
  const out = {};
  for (const key of Object.keys(value).sort()) out[key] = sortKeys(value[key]);
  return out;
}

function canonicalize(value) {
  return JSON.stringify(sortKeys(value));
}

function verify(envelope) {
  if (!envelope || typeof envelope !== 'object' || !envelope.signature) return false;
  const { signature, ...rest } = envelope;
  if (!signature?.public_key || !signature?.value || signature.alg !== 'Ed25519') return false;
  try {
    const pub = crypto.createPublicKey({
      key: Buffer.from(signature.public_key, 'base64'),
      format: 'der',
      type: 'spki',
    });
    const payload = Buffer.from(canonicalize(rest), 'utf8');
    return crypto.verify(null, payload, pub, Buffer.from(signature.value, 'base64'));
  } catch {
    return false;
  }
}

async function getJson(url, init) {
  const res = await fetch(url, init);
  const body = await res.json();
  return { status: res.status, body };
}

const l1 = await getJson(`${base}/api/lod/l1?limit=3`);
const a2a = await getJson(`${base}/api/a2a/query`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ intent: 'AI chips', max_tokens: 400, hours: 168 }),
});
const slug = l1.body?.facts?.[0]?.slug || '';
const l2 = slug
  ? await getJson(`${base}/api/lod/l2?slug=${encodeURIComponent(slug)}`)
  : { status: 0, body: {} };
const arch = await getJson(`${base}/api/archival/candidates?limit=3`);

const rows = [
  ['lod/l1', l1.status, verify(l1.body), l1.body?.signature?.alg],
  ['a2a', a2a.status, verify(a2a.body), a2a.body?.signature?.alg],
  ['lod/l2', l2.status, slug ? verify(l2.body) : null, l2.body?.signature?.alg],
  ['archival', arch.status, verify(arch.body), arch.body?.signature?.alg],
];

for (const [name, status, verified, alg] of rows) {
  console.log(JSON.stringify({ name, status, verified, alg: alg || null }));
}

// Touch key file presence for operators (not required for verify — pubkey is in envelope).
if (fs.existsSync(keyPath)) {
  // ok
}
