import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { describe, test } from 'node:test';
import express from 'express';
import {
  ADMIN_GATE_COOKIE,
  buildAdminGateSetCookie,
  createAdminConsoleGate,
  createAdminGateCookieIssuer,
  createAdminGateToken,
  isAdminConsolePath,
  readCookie,
  verifyAdminGateToken,
} from '../src/server/adminGate.ts';

const OPERATOR_KEY = 'nxo_test_admin_gate_operator_key';
const OTHER_KEY = 'nxo_test_other_operator_key';

async function withApp(run: (base: string) => Promise<void>) {
  const app = express();
  // Stand-in for createAuthMiddleware: maps a test bearer token to req.nexus.
  app.use('/api', (req, _res, next) => {
    const auth = String(req.headers.authorization || '');
    if (auth === 'Bearer test-admin-account') {
      req.nexus = { role: 'operator', accountRole: 'admin', accountId: 'acc_test_admin', workspaceId: 'default' };
    } else if (auth === 'Bearer test-operator-key') {
      req.nexus = { role: 'operator', accountRole: 'admin', workspaceId: 'default' };
    } else if (auth === 'Bearer test-user-account') {
      req.nexus = { role: 'operator', accountRole: 'user', accountId: 'acc_test_user', workspaceId: 'default' };
    } else if (auth === 'Bearer test-agent-token') {
      req.nexus = { role: 'agent', agentId: 'agent_test', workspaceId: 'default' };
    } else {
      req.nexus = { role: 'anonymous' };
    }
    next();
  });
  app.use('/api', createAdminGateCookieIssuer({ operatorKey: OPERATOR_KEY }));
  app.get('/api/ping', (_req, res) => res.json({ ok: true }));
  app.use(createAdminConsoleGate({ operatorKey: OPERATOR_KEY }));
  app.get('/console/admin', (_req, res) => res.type('html').send('<html>admin shell</html>'));
  app.get('/console/admin/members', (_req, res) => res.type('html').send('<html>admin members</html>'));
  app.get('/console/traffic', (_req, res) => res.type('html').send('<html>traffic shell</html>'));
  app.get('/console/account', (_req, res) => res.type('html').send('<html>account shell</html>'));
  app.get('/about', (_req, res) => res.type('html').send('<html>about shell</html>'));

  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

describe('admin console gate', { concurrency: 1 }, () => {
  test('isAdminConsolePath matches only the admin-only console routes', () => {
    assert.equal(isAdminConsolePath('/console/admin'), true);
    assert.equal(isAdminConsolePath('/console/admin/'), true);
    assert.equal(isAdminConsolePath('/console/admin/members'), true);
    assert.equal(isAdminConsolePath('/console/traffic'), true);
    assert.equal(isAdminConsolePath('/console/traffic/'), true);
    assert.equal(isAdminConsolePath('/console/traffic/detail'), true);
    assert.equal(isAdminConsolePath('/console/ADMIN'), true);

    assert.equal(isAdminConsolePath('/console'), false);
    assert.equal(isAdminConsolePath('/console/account'), false);
    assert.equal(isAdminConsolePath('/console/agents'), false);
    assert.equal(isAdminConsolePath('/console/trafficx'), false);
    assert.equal(isAdminConsolePath('/console/administrator'), false);
    assert.equal(isAdminConsolePath('/about'), false);
    assert.equal(isAdminConsolePath('/'), false);
    assert.equal(isAdminConsolePath(''), false);
  });

  test('gate token signs, verifies, expires and rejects tampering', () => {
    const now = Date.UTC(2026, 11, 17, 4, 0, 0);
    const token = createAdminGateToken('acc_test_admin', OPERATOR_KEY, now);
    assert.deepEqual(verifyAdminGateToken(token, OPERATOR_KEY, now + 1000), { subject: 'acc_test_admin' });
    assert.deepEqual(verifyAdminGateToken(token, OPERATOR_KEY, now + 60_000), { subject: 'acc_test_admin' });

    // Expired (12h TTL)
    assert.equal(verifyAdminGateToken(token, OPERATOR_KEY, now + 12 * 60 * 60 * 1000 + 1000), null);
    // Wrong operator key
    assert.equal(verifyAdminGateToken(token, OTHER_KEY, now), null);
    // Tampered signature
    const parts = token.split('.');
    const badSig = `${parts[0]}.${parts[1]}.${parts[2]}.${parts[3].slice(0, -2)}AA`;
    assert.equal(verifyAdminGateToken(badSig, OPERATOR_KEY, now), null);
    // Tampered subject (re-uses signature from another subject)
    const otherSubject = Buffer.from('acc_other_admin', 'utf8').toString('base64url');
    assert.equal(
      verifyAdminGateToken(`v1.${otherSubject}.${parts[2]}.${parts[3]}`, OPERATOR_KEY, now),
      null
    );
    // Malformed / empty
    assert.equal(verifyAdminGateToken('', OPERATOR_KEY, now), null);
    assert.equal(verifyAdminGateToken(null, OPERATOR_KEY, now), null);
    assert.equal(verifyAdminGateToken('v1.abc.123', OPERATOR_KEY, now), null);
    assert.equal(verifyAdminGateToken(token, '', now), null);

    // Operator-key subject round trip
    const opToken = createAdminGateToken('operator', OPERATOR_KEY, now);
    assert.deepEqual(verifyAdminGateToken(opToken, OPERATOR_KEY, now), { subject: 'operator' });
  });

  test('readCookie parses a cookie header without a dependency', () => {
    assert.equal(readCookie('a=1; nx_admin_gate=v1.x.y.z; b=2', ADMIN_GATE_COOKIE), 'v1.x.y.z');
    assert.equal(readCookie('nx_admin_gate=abc%2Edef', ADMIN_GATE_COOKIE), 'abc.def');
    assert.equal(readCookie('other=1', ADMIN_GATE_COOKIE), null);
    assert.equal(readCookie(undefined, ADMIN_GATE_COOKIE), null);
    assert.equal(readCookie('malformed', ADMIN_GATE_COOKIE), null);
  });

  test('cookie attributes: HttpOnly, SameSite=Lax, Path=/console, Secure only when https', () => {
    const token = createAdminGateToken('operator', OPERATOR_KEY);
    const plain = buildAdminGateSetCookie(token, false);
    assert.match(plain, new RegExp(`^${ADMIN_GATE_COOKIE}=`));
    assert.match(plain, /Path=\/console(;|$)/);
    assert.match(plain, /HttpOnly/);
    assert.match(plain, /SameSite=Lax/);
    assert.match(plain, /Max-Age=43200/);
    assert.equal(plain.includes('Secure'), false);

    const secure = buildAdminGateSetCookie(token, true);
    assert.match(secure, /; Secure$/);
  });

  test('admin console URLs return 404 without a valid admin cookie', async () => {
    await withApp(async (base) => {
      for (const p of ['/console/admin', '/console/admin/members', '/console/traffic', '/console/traffic?days=7']) {
        const res = await fetch(`${base}${p}`);
        assert.equal(res.status, 404, `${p} should be hidden from anonymous visitors`);
        assert.match(String(res.headers.get('content-type')), /text\/plain/);
        assert.equal(await res.text(), 'Not Found');
      }

      // Non-admin console routes are untouched.
      assert.equal((await fetch(`${base}/console/account`)).status, 200);
      assert.equal((await fetch(`${base}/about`)).status, 200);
    });
  });

  test('only admin identities receive the gate cookie; the cookie unlocks the URLs', async () => {
    await withApp(async (base) => {
      const anon = await fetch(`${base}/api/ping`);
      assert.equal(anon.status, 200);
      assert.equal(anon.headers.get('set-cookie'), null);

      const user = await fetch(`${base}/api/ping`, {
        headers: { Authorization: 'Bearer test-user-account' },
      });
      assert.equal(user.status, 200);
      assert.equal(user.headers.get('set-cookie'), null);

      const agent = await fetch(`${base}/api/ping`, {
        headers: { Authorization: 'Bearer test-agent-token' },
      });
      assert.equal(agent.status, 200);
      assert.equal(agent.headers.get('set-cookie'), null);

      const admin = await fetch(`${base}/api/ping`, {
        headers: { Authorization: 'Bearer test-admin-account' },
      });
      assert.equal(admin.status, 200);
      const setCookie = admin.headers.get('set-cookie');
      assert.ok(setCookie, 'admin API call must issue the gate cookie');
      assert.match(setCookie!, /HttpOnly/);
      assert.match(setCookie!, /SameSite=Lax/);
      assert.match(setCookie!, /Path=\/console/);
      assert.equal(setCookie!.includes('Secure'), false);
      const cookie = setCookie!.split(';')[0];
      assert.ok(cookie.startsWith(`${ADMIN_GATE_COOKIE}=`));

      // Valid cookie unlocks both admin URLs (including sub-paths).
      for (const p of ['/console/admin', '/console/admin/members', '/console/traffic']) {
        const res = await fetch(`${base}${p}`, { headers: { Cookie: `foo=1; ${cookie}; bar=2` } });
        assert.equal(res.status, 200, `${p} should render for admins`);
        assert.match(String(res.headers.get('content-type')), /text\/html/);
      }

      // Operator key also qualifies; https requests get the Secure attribute.
      const op = await fetch(`${base}/api/ping`, {
        headers: { Authorization: 'Bearer test-operator-key', 'X-Forwarded-Proto': 'https' },
      });
      const opCookie = op.headers.get('set-cookie');
      assert.ok(opCookie, 'operator key API call must issue the gate cookie');
      assert.match(opCookie!, /; Secure/);
      assert.match(opCookie!, /HttpOnly/);

      // Tampered / expired / wrong-key cookies stay locked out.
      const tampered = `${cookie.slice(0, -2)}AA`;
      assert.equal(
        (await fetch(`${base}/console/traffic`, { headers: { Cookie: tampered } })).status,
        404
      );
      const expired = `${ADMIN_GATE_COOKIE}=${createAdminGateToken('acc_test_admin', OPERATOR_KEY, Date.now() - 13 * 60 * 60 * 1000)}`;
      assert.equal(
        (await fetch(`${base}/console/admin`, { headers: { Cookie: expired } })).status,
        404
      );
      const wrongKey = `${ADMIN_GATE_COOKIE}=${createAdminGateToken('acc_test_admin', OTHER_KEY)}`;
      assert.equal(
        (await fetch(`${base}/console/admin`, { headers: { Cookie: wrongKey } })).status,
        404
      );
    });
  });
});
