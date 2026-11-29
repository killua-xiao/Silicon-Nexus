import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import {
  attachSignature,
  canonicalizeJson,
  resetAgentTrustCache,
  verifySignedEnvelope,
  getAgentPublicKeyBase64,
} from '../src/server/agentTrust.ts';
import {
  estimateTokens,
  parseTruthyQuery,
  passesDefaultPurityFilter,
  HIGH_PURITY_CATEGORIES,
} from '../src/server/lod.ts';
import { isArchivalCandidate, archivalCandidateReasons } from '../src/server/wireEntity.ts';
import { buildA2AAgentCard, buildAgentCard } from '../src/server/agentCard.ts';
import type { WireArticle } from '../src/server/wireTypes.ts';

function stubArticle(
  partial: Pick<WireArticle, 'category'> & Partial<Pick<WireArticle, 'sourceTier' | 'sourceName'>>
): WireArticle {
  return {
    category: partial.category,
    sourceTier: partial.sourceTier ?? null,
    sourceName: partial.sourceName ?? null,
  } as WireArticle;
}

test('canonicalizeJson sorts object keys stably', () => {
  const a = canonicalizeJson({ b: 1, a: { d: 2, c: 3 } });
  const b = canonicalizeJson({ a: { c: 3, d: 2 }, b: 1 });
  assert.equal(a, b);
  assert.equal(a, '{"a":{"c":3,"d":2},"b":1}');
});

test('Ed25519 sign/verify round-trip', () => {
  resetAgentTrustCache();
  const payload = { lod: 'l1', facts: [{ id: 'wire:demo', event: 'test' }], n: 1 };
  const envelope = attachSignature(payload);
  assert.ok(envelope.signature);
  assert.equal(envelope.signature.alg, 'Ed25519');
  assert.equal(envelope.signature.public_key, getAgentPublicKeyBase64());
  assert.equal(verifySignedEnvelope(envelope), true);

  const tampered = {
    ...envelope,
    facts: [{ id: 'wire:demo', event: 'TAMPERED' }],
  };
  assert.equal(verifySignedEnvelope(tampered), false);
});

test('verify rejects wrong public key', () => {
  resetAgentTrustCache();
  const envelope = attachSignature({ hello: 'world' });
  const { publicKey } = crypto.generateKeyPairSync('ed25519');
  const otherPub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const forged = {
    ...envelope,
    signature: { ...envelope.signature, public_key: otherPub },
  };
  assert.equal(verifySignedEnvelope(forged), false);
});

test('estimateTokens stays under L0 budget helper', () => {
  const s = 'wire alive; latest=demo; cats=ai,chips; n=12';
  assert.ok(estimateTokens(s) <= 50);
});

test('archival_candidate expands beyond impact', () => {
  assert.equal(isArchivalCandidate({ impactScore: 8 }), true);
  assert.equal(isArchivalCandidate({ impactScore: 3 }), false);
  assert.equal(
    isArchivalCandidate({
      impactScore: 2,
      observations: {
        human: 1,
        bot: 25,
        crawlers: [],
        lastSeenAt: null,
        note: '',
      },
    }),
    true
  );
  assert.equal(isArchivalCandidate({ impactScore: 1 }, { lodHits: 9 }), true);
  const reasons = archivalCandidateReasons({ impactScore: 9 }, { lodHits: 10 });
  assert.ok(reasons.some((r) => r.startsWith('impact_score')));
  assert.ok(reasons.some((r) => r.startsWith('lod_a2a_hits')));
});

test('agent-card exposes public_key and LOD endpoints', () => {
  resetAgentTrustCache();
  const card = buildAgentCard('https://silinex.xyz');
  assert.ok(card.public_key && card.public_key.length > 20);
  assert.equal(card.signing?.algorithm, 'Ed25519');
  assert.match(card.endpoints.lodL0 || '', /\/api\/lod\/l0$/);
  assert.match(card.endpoints.a2aQuery || '', /\/api\/a2a\/query$/);

  const a2a = buildA2AAgentCard('https://silinex.xyz');
  assert.equal(a2a.public_key, card.public_key);
  assert.ok(a2a.endpoints.archivalCandidates);
});

test('parseTruthyQuery accepts 1/true/yes', () => {
  assert.equal(parseTruthyQuery('1'), true);
  assert.equal(parseTruthyQuery('true'), true);
  assert.equal(parseTruthyQuery('yes'), true);
  assert.equal(parseTruthyQuery('0'), false);
  assert.equal(parseTruthyQuery(undefined), false);
});

test('default purity filter isolates L3·PULSE unless include_l3', () => {
  assert.ok(HIGH_PURITY_CATEGORIES.has('ai'));
  const l1 = stubArticle({ category: 'ai', sourceTier: 'L1' });
  const l3 = stubArticle({ category: 'ai', sourceTier: 'L3' });
  const consumer = stubArticle({ category: 'frontier', sourceTier: 'L2' });
  assert.equal(passesDefaultPurityFilter(l1), true);
  assert.equal(passesDefaultPurityFilter(l3), false);
  assert.equal(passesDefaultPurityFilter(l3, { includeL3: true }), true);
  assert.equal(passesDefaultPurityFilter(consumer), false);
  assert.equal(passesDefaultPurityFilter(consumer, { category: 'frontier' }), true);
});
