import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchMachineHeaderProfile } from '../src/server/machineHeaders.ts';

test('L0 gets short cache; L2 longer; A2A POST no-store', () => {
  const l0 = matchMachineHeaderProfile('/api/lod/l0', 'GET');
  assert.ok(l0);
  assert.match(l0!.cacheControl, /max-age=30/);

  const l2 = matchMachineHeaderProfile('/api/lod/l2', 'GET');
  assert.ok(l2);
  assert.match(l2!.cacheControl, /max-age=300/);

  const a2a = matchMachineHeaderProfile('/api/a2a/query', 'POST');
  assert.ok(a2a);
  assert.match(a2a!.cacheControl, /no-store/);
});

test('discovery surfaces match with charset content types', () => {
  assert.equal(matchMachineHeaderProfile('/llms.txt')?.contentType, 'text/plain; charset=utf-8');
  assert.equal(
    matchMachineHeaderProfile('/agent-card.json')?.contentType,
    'application/json; charset=utf-8'
  );
  assert.equal(
    matchMachineHeaderProfile('/feed.json')?.contentType,
    'application/feed+json; charset=utf-8'
  );
  assert.ok(matchMachineHeaderProfile('/mcp/signal', 'POST'));
  assert.equal(matchMachineHeaderProfile('/console'), null);
});
