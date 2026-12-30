import { isIP } from 'node:net';
import { AppError, forbidden, unauthorized } from '../lib/errors.js';
import { describeDbError, isBusy, shopBusy, shopUnavailable } from '../db/shopPool.js';

export function securityHeaders(config) {
  const csp = [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
    "font-src 'self'", "img-src 'self' data:", "connect-src 'self'",
    "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; ');
  return (req, res, next) => {
    res.set({
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    if (config.isProd) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  };
}

/**
 * CSRF defence for cookie sessions: state-changing requests must be JSON (which a cross-site
 * form cannot send without a CORS preflight we never grant) and, when the browser says where
 * they came from, must come from this site. The cookie is also SameSite=Lax.
 */
export function sameOriginWrites(config) {
  return (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.get('origin');
    if (origin && origin !== config.appOrigin) {
      return next(new AppError(403, 'bad_origin', 'This request came from another site and was refused.'));
    }
    if (req.get('sec-fetch-site') === 'cross-site') {
      return next(new AppError(403, 'bad_origin', 'This request came from another site and was refused.'));
    }
    if (!req.is('application/json')) {
      return next(new AppError(415, 'unsupported_media_type', 'Send the request as JSON.'));
    }
    next();
  };
}

export function sessionCookieName(config) {
  return config.isProd ? '__Host-sid' : 'sid';
}

export function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header || header.length > 8192) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export function loadSession(config, auth) {
  const name = sessionCookieName(config);
  return async (req, res, next) => {
    try {
      const token = readCookie(req, name);
      const found = await auth.authenticate(token);
      if (found) {
        req.user = found.user; req.sessionHash = found.sessionHash;
        if (found.renewed) setSessionCookie(res, config, token); // the browser's cookie gets the new term too
      }
      next();
    } catch (err) { next(err); }
  };
}

export const requireAuth = (req, res, next) => (req.user ? next() : next(unauthorized()));

/**
 * Only these roles may go on. A shop person whose first login still needs a new password may do nothing else first.
 * The shop always comes from the signed-in account on the server, never from what the browser sends.
 */
export const requireRole = (...roles) => (req, res, next) => {
  if (!req.user) return next(unauthorized());
  if (req.user.mustChangePassword) return next(new AppError(403, 'password_change_required', 'Please choose a new password first.'));
  if (!roles.includes(req.user.role)) return next(forbidden());
  next();
};
export const SHOP_ROLES = ['owner', 'staff'];

export function setSessionCookie(res, config, token) {
  res.cookie(sessionCookieName(config), token, {
    httpOnly: true, secure: config.isProd, sameSite: 'lax', path: '/',
    maxAge: config.sessionDays * 24 * 3600 * 1000,
  });
}

export function clearSessionCookie(res, config) {
  res.clearCookie(sessionCookieName(config), { httpOnly: true, secure: config.isProd, sameSite: 'lax', path: '/' });
}

/**
 * The visitor's IP, used for rate limits. Taken from the edge's header when one is configured and holds a
 * valid address, otherwise from Express (which honours TRUST_PROXY).
 */
export function clientIp(config) {
  return (req, res, next) => {
    const fromEdge = config.clientIpHeader ? String(req.get(config.clientIpHeader) || '').trim() : '';
    req.clientIp = isIP(fromEdge) ? fromEdge : (req.ip || 'unknown');
    next();
  };
}

export function requestMeta(req) {
  return { ip: req.clientIp || req.ip || 'unknown', userAgent: req.get('user-agent') };
}

/** The body as a plain object, or 400. */
export function jsonBody(req) {
  const b = req.body;
  if (b === undefined || b === null || typeof b !== 'object' || Array.isArray(b)) {
    throw new AppError(400, 'invalid_input', 'The request body must be a JSON object.');
  }
  return b;
}

/** True for a failure reaching a shop's database (network, token, Turso block), as opposed to a rule a query broke. */
const isReachFailure = (err) => !(err instanceof AppError) && !/SQLITE_CONSTRAINT|insufficient_stock|unit_not_available|already_cancelled|bill_mismatch|undo_mismatch|pin_mismatch|account_mismatch|supplier_bill_known|entry_is_final|entry_amount/.test(String(err?.message))
  && (/401|403|unauthori[sz]ed|blocked|quota|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|fetch failed|socket|timeout|network|HRANGE|STREAM/i.test(String(err?.message)) || err?.code === 'SERVER_ERROR');

export function errorHandler(log, pool) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    if (isBusy(err)) err = shopBusy();
    else if (req.user?.shopId && pool && isReachFailure(err)) {
      // One shop's database failing answers that shop with "try again", and never touches the others.
      log.error(`Shop ${req.user.shopId} database: ${describeDbError(err)}`);
      pool.drop(req.user.shopId, err);
      err = shopUnavailable();
    }
    if (err instanceof AppError) {
      if (err.extra?.retryAfterSeconds) res.set('Retry-After', String(err.extra.retryAfterSeconds));
      return res.status(err.status).json({ error: { code: err.code, message: err.message, ...err.extra } });
    }
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'bad_json', message: 'The request body is not valid JSON.' } });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: { code: 'too_large', message: 'The request is too large.' } });
    }
    log.error(err?.stack || String(err));
    res.status(500).json({ error: { code: 'server_error', message: 'Something went wrong on our side. Please try again.' } });
  };
}
