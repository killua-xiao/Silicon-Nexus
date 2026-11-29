/**
 * Ed25519 trust primitives for Live Intelligence Agent outputs.
 * Private key: AGENT_PRIVATE_KEY (PKCS8 PEM, base64 DER, or 64-char hex seed).
 * Public key is published on /.well-known/agent-card.json → public_key.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { ensureDataDir, getDataDir } from './db.ts';
import { logJson } from './log.ts';

const KEY_FILE = () => path.join(getDataDir(), 'agent-signing.json');

export type AgentSignature = {
  alg: 'Ed25519';
  key_id: string;
  public_key: string;
  value: string;
  signed_at: string;
};

export type AgentTrustIdentity = {
  did: string;
  keyId: string;
  publicKeyBase64: string;
  algorithm: 'Ed25519';
};

type PersistedKey = {
  privateKeyPkcs8Base64: string;
  publicKeySpkiBase64: string;
  createdAt: string;
  note: string;
};

let cached: {
  privateKey: crypto.KeyObject;
  publicKey: crypto.KeyObject;
  publicKeyBase64: string;
  did: string;
  keyId: string;
} | null = null;

/** RFC 8785-style deterministic JSON (sorted object keys, no whitespace). */
export function canonicalizeJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(sortKeys);
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    out[key] = sortKeys(obj[key]);
  }
  return out;
}

function appHost(): string {
  const raw = (process.env.APP_URL || 'https://silinex.xyz').trim().replace(/\/$/, '');
  try {
    return new URL(raw).host || 'silinex.xyz';
  } catch {
    return 'silinex.xyz';
  }
}

function importPrivateKey(raw: string): crypto.KeyObject {
  const trimmed = raw.trim();
  if (trimmed.includes('BEGIN PRIVATE KEY')) {
    return crypto.createPrivateKey(trimmed);
  }
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    // Raw 32-byte seed — wrap as PKCS8 Ed25519 (RFC 8410).
    const seed = Buffer.from(trimmed, 'hex');
    const pkcs8 = Buffer.concat([
      Buffer.from('302e020100300506032b657004220420', 'hex'),
      seed,
    ]);
    return crypto.createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  }
  // base64 PKCS8 DER
  const der = Buffer.from(trimmed.replace(/\s+/g, ''), 'base64');
  return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}

function loadOrCreateKeyPair(): {
  privateKey: crypto.KeyObject;
  publicKey: crypto.KeyObject;
} {
  const fromEnv = (process.env.AGENT_PRIVATE_KEY || '').trim();
  if (fromEnv) {
    const privateKey = importPrivateKey(fromEnv);
    const publicKey = crypto.createPublicKey(privateKey);
    return { privateKey, publicKey };
  }

  ensureDataDir();
  const file = KEY_FILE();
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as PersistedKey;
      if (parsed.privateKeyPkcs8Base64) {
        const privateKey = crypto.createPrivateKey({
          key: Buffer.from(parsed.privateKeyPkcs8Base64, 'base64'),
          format: 'der',
          type: 'pkcs8',
        });
        const publicKey = crypto.createPublicKey(privateKey);
        return { privateKey, publicKey };
      }
    } catch (error) {
      logJson('warn', 'Failed to read agent-signing.json; regenerating', {
        error: String(error),
      });
    }
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const payload: PersistedKey = {
    privateKeyPkcs8Base64: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    publicKeySpkiBase64: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    createdAt: new Date().toISOString(),
    note: 'Auto-generated Ed25519 agent signing key. Prefer AGENT_PRIVATE_KEY in production. Do not commit.',
  };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // best-effort
  }
  logJson('info', 'Generated agent Ed25519 signing key', { file });
  return { privateKey, publicKey };
}

function ensureCached() {
  if (cached) return cached;
  const { privateKey, publicKey } = loadOrCreateKeyPair();
  const publicKeyBase64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const host = appHost();
  const did = `did:web:${host}`;
  const keyId = `${did}#agent`;
  cached = { privateKey, publicKey, publicKeyBase64, did, keyId };
  return cached;
}

/** Reset cache (tests). */
export function resetAgentTrustCache(): void {
  cached = null;
}

export function getAgentTrustIdentity(): AgentTrustIdentity {
  const c = ensureCached();
  return {
    did: c.did,
    keyId: c.keyId,
    publicKeyBase64: c.publicKeyBase64,
    algorithm: 'Ed25519',
  };
}

export function getAgentPublicKeyBase64(): string {
  return ensureCached().publicKeyBase64;
}

/** Sign core payload (everything that will sit beside `signature`). */
export function signPayload(payload: unknown): AgentSignature {
  const c = ensureCached();
  const signedAt = new Date().toISOString();
  const bytes = Buffer.from(canonicalizeJson(payload), 'utf8');
  const sig = crypto.sign(null, bytes, c.privateKey);
  return {
    alg: 'Ed25519',
    key_id: c.keyId,
    public_key: c.publicKeyBase64,
    value: sig.toString('base64'),
    signed_at: signedAt,
  };
}

export function attachSignature<T extends Record<string, unknown>>(
  payload: T
): T & { signature: AgentSignature } {
  const signature = signPayload(payload);
  return { ...payload, signature };
}

export function verifySignedEnvelope(envelope: {
  signature?: AgentSignature | null;
  [key: string]: unknown;
}): boolean {
  const signature = envelope.signature;
  if (!signature || signature.alg !== 'Ed25519' || !signature.value || !signature.public_key) {
    return false;
  }
  const { signature: _omit, ...payload } = envelope;
  void _omit;
  try {
    const publicKey = crypto.createPublicKey({
      key: Buffer.from(signature.public_key, 'base64'),
      format: 'der',
      type: 'spki',
    });
    return crypto.verify(
      null,
      Buffer.from(canonicalizeJson(payload), 'utf8'),
      publicKey,
      Buffer.from(signature.value, 'base64')
    );
  } catch {
    return false;
  }
}
