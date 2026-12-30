import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPasswordHasher } from './lib/crypto.js';
import { createConcurrencyLimiter } from './lib/limiter.js';
import { AppError } from './lib/errors.js';
import { createSecretBox } from './lib/secretBox.js';
import { requestTiming } from './lib/timing.js';
import { createShopPool } from './db/shopPool.js';
import { rateLimitRepo, sessionsRepo, usersRepo } from './repositories/users.js';
import { auditRepo, shopsRepo } from './repositories/shops.js';
import { catalogRepo } from './repositories/catalog.js';
import { customersRepo } from './repositories/customers.js';
import { invoicesRepo } from './repositories/invoices.js';
import { whatsappMessagesRepo, whatsappSettingsRepo } from './repositories/whatsapp.js';
import { requestKeysRepo } from './repositories/requestKeys.js';
import { createWhatsappService } from './services/whatsappService.js';
import { createMetaClient } from './services/whatsapp/meta.js';
import { renderBillPdf } from './lib/billPdf.js';
import { createRateLimiter } from './services/rateLimiter.js';
import { createAuthService } from './services/authService.js';
import { createShopService } from './services/shopService.js';
import { createShopCache } from './services/shopCache.js';
import { createCatalogService } from './services/catalogService.js';
import { createImportService } from './services/importService.js';
import { importsRepo } from './repositories/imports.js';
import { placesRepo } from './repositories/places.js';
import { createPlacesService } from './services/placesService.js';
import { createCustomerService } from './services/customerService.js';
import { createInvoiceService } from './services/invoiceService.js';
import { createExportService } from './services/exportService.js';
import { createCreditService } from './services/creditService.js';
import { clientIp, errorHandler, loadSession, sameOriginWrites, securityHeaders } from './http/middleware.js';
import { apiRoutes } from './http/routes.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const smallJson = express.json({ limit: '64kb' });
const BIG_BODY = /^\/stock\/imports(\/check)?$/;

export const DIST = path.join(ROOT, 'dist');

/**
 * Builds the app from its parts, so tests can pass in a memory database and a fake clock.
 * `db` is the main database (shops, logins); each shop's own database is opened through the pool.
 */
export function createApp({ config, db, clock = { now: () => Date.now() }, log = console, openShopDb }) {
  const users = usersRepo(db);
  const sessions = sessionsRepo(db);
  const shops = shopsRepo(db);
  const mainAudit = auditRepo(db);
  const box = createSecretBox(config.shopTokenKey);
  const pool = createShopPool({ shops, box, clock, log, max: config.maxOpenShops, ...(openShopDb ? { open: openShopDb } : {}) });

  /** The repositories of one shop's own database. */
  async function shopRepos(shopId) {
    const sdb = await pool.get(shopId);
    return {
      catalog: catalogRepo(sdb), customers: customersRepo(sdb), invoices: invoicesRepo(sdb), audit: auditRepo(sdb), imports: importsRepo(sdb), whatsapp: whatsappMessagesRepo(sdb), requestKeys: requestKeysRepo(sdb), places: placesRepo(sdb),
      db: sdb, // credit's statements and steps take the database itself
      setNegativeStock: (on) => sdb.run('UPDATE shop_settings SET allow_negative_stock = ? WHERE shop_id = ?', on ? 1 : 0, shopId),
    };
  }

  const auth = createAuthService({
    config, clock, users, sessions, limiter: createRateLimiter(rateLimitRepo(db), clock), log,
    hasher: createPasswordHasher(config.scrypt, createConcurrencyLimiter({
      ...config.hashing,
      onBusy: () => new AppError(503, 'busy', 'Many people are logging in right now. Please try again in a few seconds.', { retryAfterSeconds: 5 }),
    })),
  });
  const cache = createShopCache({ shops, clock });
  const shopService = createShopService({ shops, users, sessions, audit: mainAudit, auth, clock, cache, pool, box, config, shopRepos,
    clearLoginPause: (username) => rateLimitRepo(db).remove(`login-fail:${String(username).slice(0, 64)}`) });
  const catalog = createCatalogService({ shopRepos, clock, cache });
  const importsService = createImportService({ shopRepos, cache, clock, limiter: createRateLimiter(rateLimitRepo(db), clock), log });
  const customers = createCustomerService({ shopRepos, clock });
  const placesService = createPlacesService({ shopRepos, cache, clock, log });
  const invoices = createInvoiceService({ shopRepos, cache, clock, log });
  const credit = createCreditService({ shopRepos, cache, clock });
  const whatsapp = createWhatsappService({
    settings: whatsappSettingsRepo(db), shopRepos, cache, box, clock, log, audit: mainAudit, renderPdf: renderBillPdf,
    meta: createMetaClient({ base: config.whatsappApiBase, timeoutMs: config.whatsappTimeoutMs }), appOrigin: () => config.appOrigin,
  });
  const exportsService = createExportService({ shopRepos, clock, shopState: async (user) => (await cache.get(user.shopId)).shop.stateCode });

  // The owner's activity page: people and settings (main database) and stock and bills (the shop's own), newest first.
  const shopsApi = Object.assign(Object.create(shopService), {
    async audit(user, before, limitText) {
      const b = before && Number.isFinite(Number(before)) ? Number(before) : null;
      const size = Math.min(1000, Math.max(1, Number.parseInt(limitText, 10) || 50));
      const [a, s] = await Promise.all([mainAudit.list(user.shopId, { beforeAt: b, limit: size + 1 }), (await shopRepos(user.shopId)).audit.list(user.shopId, { beforeAt: b, limit: size + 1 })]);
      const all = [...a, ...s].sort((x, y) => y.at - x.at);
      const entries = all.slice(0, size);
      return { entries, next: all.length > size ? entries[entries.length - 1].at : null };
    },
  });

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);
  app.use(securityHeaders(config));
  // Meta's status reports for one shop's WhatsApp number. Outside the session and same-site checks (Meta is another
  // site); each report is instead checked against that shop's app secret. The raw body is needed for that check.
  app.get('/api/whatsapp/hook/:hookId', async (req, res, next) => {
    try {
      const challenge = await whatsapp.verifyHook(req.params.hookId, req.query);
      if (challenge === null) return res.sendStatus(403);
      res.type('text/plain').send(challenge);
    } catch (err) { next(err); }
  });
  app.post('/api/whatsapp/hook/:hookId', express.raw({ type: () => true, limit: '1mb' }), async (req, res, next) => {
    try {
      res.sendStatus(await whatsapp.receiveHook(req.params.hookId, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), req.get('x-hub-signature-256')));
    } catch (err) { next(err); }
  });
  app.use('/api',
    requestTiming({ log, slowMs: config.logSlowMs, summaryEveryMs: (config.logSummaryMinutes ?? 15) * 60_000 }),
    clientIp(config),
    sameOriginWrites(config),
    // Stock from a file sends up to 256 KB, read only once the owner is known (its routes); every other body stays at 64 KB.
    (req, res, next) => (BIG_BODY.test(req.path) ? next() : smallJson(req, res, next)),
    loadSession(config, auth),
    (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); },
    apiRoutes({ config, auth, shops: shopsApi, cache, catalog, customers, invoices, exportsService, whatsapp, importsService, places: placesService, credit }));

  const index = path.join(DIST, 'index.html');
  if (fs.existsSync(index)) {
    const html = fs.readFileSync(index, 'utf8');
    app.get(['/', '/index.html'], (req, res) => { res.set('Cache-Control', 'no-cache'); res.type('html').send(html); });
    app.use(express.static(DIST, {
      etag: true, index: false,
      setHeaders: (res, file) => res.set('Cache-Control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache'),
    }));
  }
  app.use(errorHandler(log, pool));

  return { app, auth, pool, users, shops, whatsapp };
}
