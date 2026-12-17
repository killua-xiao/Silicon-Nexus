/**
 * Admin console HTML gate.
 *
 * `/console/admin` and `/console/traffic` are admin-only pages. Their SPA shell
 * must not be served to anonymous visitors, normal accounts, or agent tokens —
 * even an empty shell leaks that the admin console exists. Admins prove their
 * identity with an HttpOnly, SameSite=Lax signed cookie that the API layer
 * issues after a successful admin-authenticated request (account session with
 * role=admin, or the instance operator key).
 *
 * The cookie only unlocks the HTML shell. Every admin API still enforces
 * requireRole('operator') + requireAdmin() and answers 401/403 on its own.
 */
import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';

export const ADMIN_GATE_COOKIE = 'nx_admin_gate';
export const ADMIN_GATE_TTL_MS = 12 * 60 * 60 * 1000;
export const ADMIN_GATE_PATH = '/console';

const ADMIN_CONSOLE_RE = /^\/console\/(admin|traffic)(\/|$)/i;

/** True for the admin-only SPA routes (and their sub-paths). */
export function isAdminConsolePath(pathname: string): boolean {
  return ADMIN_CONSOLE_RE.test(pathname || '');
}

function gateKey(operatorKey: string): string {
  return crypto.createHash('sha256').update(`silinex-admin-gate-v1|${operatorKey}`).digest('hex');
}

function sign(key: string, payload: string): string {
  return crypto.createHmac('sha256', key).update(payload).digest('base64url');
}

/** Signed cookie value: `v1.<base64url(subject)>.<expSeconds>.<hmac>`. */
export function createAdminGateToken(
  subject: string,
  operatorKey: string,
  nowMs = Date.now(),
  ttlMs = ADMIN_GATE_TTL_MS
): string {
  const exp = Math.floor((nowMs + ttlMs) / 1000);
  const payload = `v1|${subject}|${exp}`;
  const encoded = Buffer.from(subject, 'utf8').toString('base64url');
  return `v1.${encoded}.${exp}.${sign(gateKey(operatorKey), payload)}`;
}

export function verifyAdminGateToken(
  token: string | null | undefined,
  operatorKey: string,
  nowMs = Date.now()
): { subject: string } | null {
  if (!token || !operatorKey) return null;
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  let subject = '';
  try {
    subject = Buffer.from(parts[1], 'base64url').toString('utf8');
  } catch {
    return null;
  }
  if (!subject) return null;
  const exp = Number(parts[2]);
  if (!Number.isInteger(exp) || exp * 1000 <= nowMs) return null;
  const expected = sign(gateKey(operatorKey), `v1|${subject}|${exp}`);
  const given = Buffer.from(parts[3]);
  const want = Buffer.from(expected);
  if (given.length !== want.length) return null;
  try {
    if (!crypto.timingSafeEqual(given, want)) return null;
  } catch {
    return null;
  }
  return { subject };
}

/** Minimal cookie header parser (no cookie-parser dependency). */
export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() !== name) continue;
    const raw = part.slice(idx + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

function isSecureRequest(req: Request): boolean {
  if (req.secure) return true;
  const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return forwarded === 'https';
}

export function buildAdminGateSetCookie(token: string, secure: boolean): string {
  const attrs = [
    `${ADMIN_GATE_COOKIE}=${token}`,
    `Path=${ADMIN_GATE_PATH}`,
    `Max-Age=${Math.floor(ADMIN_GATE_TTL_MS / 1000)}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

/**
 * Mounted on `/api` right after the auth middleware. Any admin-authenticated
 * request (operator key or account.role=admin) refreshes the gate cookie.
 */
export function createAdminGateCookieIssuer(options: { operatorKey: string }) {
  return (req: Request, res: Response, next: NextFunction) => {
    const identity = req.nexus;
    if (identity && identity.role === 'operator' && identity.accountRole === 'admin') {
      const subject = identity.accountId || 'operator';
      const token = createAdminGateToken(subject, options.operatorKey);
      res.append('Set-Cookie', buildAdminGateSetCookie(token, isSecureRequest(req)));
    }
    next();
  };
}

/**
 * Mounted before the SPA/Vite handlers. Requests to admin-only console URLs
 * without a valid admin gate cookie get a plain 404 (no SPA shell).
 */
export function createAdminConsoleGate(options: { operatorKey: string }) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!isAdminConsolePath(req.path)) return next();
    const cookie = readCookie(req.headers.cookie, ADMIN_GATE_COOKIE);
    if (!verifyAdminGateToken(cookie, options.operatorKey)) {
      res.status(404).type('text/plain').send('Not Found');
      return;
    }
    next();
  };
}
