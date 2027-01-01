import express from 'express';
import { AppError, badRequest } from '../lib/errors.js';
import {
  SHOP_ROLES, clearSessionCookie, jsonBody, requestMeta, requireAuth, requireRole, setSessionCookie,
} from './middleware.js';
import { publicUser } from '../services/authService.js';
import { publicShop } from '../services/shopService.js';

// Every route below that touches shop data reads the shop from req.user (the signed-in account, found on the server
// from the session cookie). No route takes a shop from the URL or the body.

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const shop = requireRole(...SHOP_ROLES);
const owner = requireRole('owner');
const platform = requireRole('platform_admin');

const bigJson = express.json({ limit: '256kb' });

export function apiRoutes({ config, auth, shops, cache, catalog, customers, invoices, exportsService, whatsapp, importsService, places, credit }) {
  const r = express.Router();

  r.get('/health', (req, res) => res.json({ ok: true }));

  // ---- signing in -----------------------------------------------------------------------------------------------
  r.post('/auth/login', wrap(async (req, res) => {
    const { user, token } = await auth.login(jsonBody(req), requestMeta(req));
    setSessionCookie(res, config, token);
    res.json({ user: publicUser(user) });
  }));
  r.post('/auth/logout', wrap(async (req, res) => {
    if (req.sessionHash) await auth.logout(req.sessionHash);
    clearSessionCookie(res, config);
    res.json({ ok: true });
  }));
  r.post('/auth/logout-everywhere', requireAuth, wrap(async (req, res) => {
    await auth.logoutEverywhere(req.user.id);
    clearSessionCookie(res, config);
    res.json({ ok: true });
  }));
  r.post('/me/password', requireAuth, wrap(async (req, res) => res.json(await auth.changePassword(req.user, req.sessionHash, jsonBody(req)))));

  /** Who is signed in, their shop and its switches: everything the page needs to start. */
  r.get('/me', requireAuth, wrap(async (req, res) => {
    if (!req.user.shopId) return res.json({ user: publicUser(req.user), shop: null, flags: null });
    const { shop: s, flags, features, staffCredit } = await cache.get(req.user.shopId);
    // warehouses and credit: only when the administrator switched them on, so a shop without them gets the same answer as before.
    res.json({ user: publicUser(req.user), shop: publicShop(s), flags, whatsapp: await whatsapp.status(req.user), ...(features?.warehouses ? { warehouses: true } : {}),
      ...(features?.credit ? { credit: { staff: Boolean(staffCredit) } } : {}) });
  }));

  // ---- the shop's day -------------------------------------------------------------------------------------------
  r.get('/dashboard', shop, wrap(async (req, res) => res.json(await invoices.dashboard(req.user))));

  r.get('/products', shop, wrap(async (req, res) => {
    const { products, places } = await catalog.listFull(req.user, { all: req.query.all === '1' });
    res.json({ products, units: catalog.UNITS, ...(places ? { places } : {}) });
  }));
  // Products with no price yet, by name: to read before going back to an app version older than this, which bills them at ₹0.
  r.get('/products/without-price', owner, wrap(async (req, res) => res.json({ products: (await catalog.list(req.user, { all: true })).filter((p) => p.pricePaise == null).map((p) => ({ id: p.id, name: p.name })) })));
  r.get('/products/:id', shop, wrap(async (req, res) => res.json(await catalog.get(req.user, req.params.id))));
  r.post('/products', owner, wrap(async (req, res) => res.status(201).json(await catalog.create(req.user, jsonBody(req)))));
  r.patch('/products/:id', owner, wrap(async (req, res) => res.json(await catalog.update(req.user, req.params.id, jsonBody(req)))));
  // Two products can have the same serial number (two suppliers): then `unit` is null and `units` lists one per product.
  r.get('/units/find', shop, wrap(async (req, res) => { const units = await catalog.findSerial(req.user, req.query.serial); res.json({ unit: units.length === 1 ? units[0] : null, units }); }));
  r.get('/products/:id/units', shop, wrap(async (req, res) => res.json({ units: await catalog.units(req.user, req.params.id) })));
  r.get('/products/:id/history', shop, wrap(async (req, res) => res.json(await catalog.history(req.user, req.params.id, req.query.before, req.query.limit))));
  r.post('/stock/receipts', shop, wrap(async (req, res) => res.status(201).json(await catalog.addStock(req.user, jsonBody(req)))));
  // Stock from a file: the owner is checked before the larger body is read.
  r.post('/stock/imports/check', owner, bigJson, wrap(async (req, res) => res.json(await importsService.check(req.user, jsonBody(req)))));
  r.post('/stock/imports', owner, bigJson, wrap(async (req, res) => res.status(201).json(await importsService.save(req.user, jsonBody(req)))));
  r.post('/stock/adjustments', owner, wrap(async (req, res) => res.status(201).json(await catalog.adjust(req.user, jsonBody(req)))));

  // Warehouses: the owner's private record of where goods are kept (only while the administrator has it switched on).
  r.get('/places', owner, wrap(async (req, res) => res.json(await places.list(req.user))));
  r.post('/places', owner, wrap(async (req, res) => res.status(201).json({ place: await places.add(req.user, jsonBody(req)) })));
  r.patch('/places/:id', owner, wrap(async (req, res) => res.json(await places.change(req.user, req.params.id, jsonBody(req)))));
  r.get('/places/:id/log', owner, wrap(async (req, res) => res.json(await places.log(req.user, req.params.id, req.query))));
  r.post('/stock/moves', owner, wrap(async (req, res) => res.status(201).json(await places.move(req.user, jsonBody(req)))));

  r.get('/customers', shop, wrap(async (req, res) => res.json(await customers.list(req.user, req.query))));
  r.post('/customers', shop, wrap(async (req, res) => res.status(201).json(await customers.create(req.user, jsonBody(req)))));
  r.patch('/customers/:id', shop, wrap(async (req, res) => res.json(await customers.update(req.user, req.params.id, jsonBody(req)))));

  r.get('/invoices', shop, wrap(async (req, res) => res.json(await invoices.list(req.user, req.query))));
  r.post('/invoices', shop, wrap(async (req, res) => {
    const body = jsonBody(req);
    const out = await invoices.create(req.user, body);
    // Sending on WhatsApp comes after the save and never undoes it: a problem is reported beside the saved bill.
    if (body.whatsapp?.send === true) {
      try {
        out.whatsapp = await whatsapp.send(req.user, out.invoice.id, { phone: body.whatsapp.phone, requestKey: `bill-${body.clientKey}` });
      } catch (err) {
        out.whatsapp = { error: err instanceof AppError ? err.message : 'The bill was saved, but it could not be queued for WhatsApp. Open the bill and press Send on WhatsApp.' };
        // Kept on the bill and counted for the owner, unless it is only busy or already sent (a repeat).
        if (!['whatsapp_busy', 'whatsapp_already_sent'].includes(err?.code)) {
          await whatsapp.recordNotSent(req.user, out.invoice.id, { phone: body.whatsapp.phone, requestKey: `bill-${body.clientKey}`, reason: out.whatsapp.error }).catch(() => {});
        }
      }
    }
    res.status(out.replayed ? 200 : 201).json(out);
  }));
  r.get('/invoices/by-key/:key', shop, wrap(async (req, res) => res.json(await invoices.byClientKey(req.user, req.params.key))));
  r.get('/invoices/:id', shop, wrap(async (req, res) => res.json(await invoices.get(req.user, req.params.id))));
  r.get('/invoices/:id/edit', shop, wrap(async (req, res) => res.json(await invoices.forEdit(req.user, req.params.id))));
  r.get('/invoices/:id/revisions', shop, wrap(async (req, res) => res.json(await invoices.revisions(req.user, req.params.id))));
  r.post('/invoices/:id/edit', shop, wrap(async (req, res) => res.json(await invoices.edit(req.user, req.params.id, jsonBody(req)))));
  r.get('/invoices/:id/whatsapp', shop, wrap(async (req, res) => res.json(await whatsapp.list(req.user, req.params.id))));
  r.post('/invoices/:id/whatsapp/dismiss', owner, wrap(async (req, res) => res.json(await whatsapp.dismiss(req.user, req.params.id))));
  r.post('/invoices/:id/whatsapp', shop, wrap(async (req, res) => res.status(202).json(await whatsapp.send(req.user, req.params.id, jsonBody(req)))));
  r.get('/invoices/:id/places', owner, wrap(async (req, res) => res.json(await places.forInvoice(req.user, req.params.id))));
  r.post('/invoices/:id/places', owner, wrap(async (req, res) => res.status(201).json(await places.fix(req.user, req.params.id, jsonBody(req)))));
  r.post('/invoices/:id/cancel', shop, wrap(async (req, res) => res.json(await invoices.cancel(req.user, req.params.id, jsonBody(req)))));

  // ---- credit: the shop's own record of money to receive and to pay (never on a bill) ------------------------------
  r.get('/credit', shop, wrap(async (req, res) => res.json(await credit.list(req.user, req.query))));
  r.get('/credit/not-recorded', shop, wrap(async (req, res) => res.json(await credit.notRecorded(req.user, req.query))));
  r.post('/credit/not-recorded/start-again', shop, wrap(async (req, res) => res.json(await credit.startAgain(req.user))));
  r.get('/credit/customer/:id', shop, wrap(async (req, res) => res.json(await credit.forCustomer(req.user, req.params.id))));
  r.post('/credit/accounts', shop, wrap(async (req, res) => res.json(await credit.openAccount(req.user, jsonBody(req)))));
  r.get('/credit/accounts/:id', shop, wrap(async (req, res) => res.json(await credit.account(req.user, req.params.id, req.query))));
  for (const kind of ['payments', 'let-off', 'settle', 'returns', 'opening']) {
    r.post(`/credit/accounts/:id/${kind}`, shop, wrap(async (req, res) => { const out = await credit.onAccount(req.user, req.params.id, kind, jsonBody(req)); res.status(out.replayed ? 200 : 201).json(out); }));
  }
  r.post('/credit/entries/:id/correct', shop, wrap(async (req, res) => res.json(await credit.correct(req.user, req.params.id, jsonBody(req)))));
  r.post('/credit/set-off', shop, wrap(async (req, res) => { const out = await credit.setOff(req.user, jsonBody(req)); res.status(out.replayed ? 200 : 201).json(out); }));
  r.post('/invoices/:id/cancel-answer', shop, wrap(async (req, res) => res.json(await credit.answerCancel(req.user, req.params.id, jsonBody(req)))));
  r.post('/credit/supplier-bills', shop, wrap(async (req, res) => { const out = await credit.addSupplierBill(req.user, jsonBody(req)); res.status(out.replayed ? 200 : 201).json(out); }));
  r.post('/credit/supplier-bills/check', shop, wrap(async (req, res) => res.json(await credit.checkSupplierBill(req.user, jsonBody(req)))));
  r.get('/invoices/:id/money', shop, wrap(async (req, res) => res.json(await credit.billMoney(req.user, req.params.id))));
  r.post('/invoices/:id/money', shop, wrap(async (req, res) => res.json(await credit.recordBill(req.user, req.params.id, jsonBody(req)))));
  r.post('/invoices/:id/money/undo', shop, wrap(async (req, res) => res.json(await credit.unrecordBill(req.user, req.params.id, jsonBody(req)))));
  r.get('/dealers', shop, wrap(async (req, res) => res.json(await credit.dealers(req.user))));
  r.get('/dealers/supplies', shop, wrap(async (req, res) => res.json(await credit.supplies(req.user, req.query))));
  r.put('/customers/:id/dealer', shop, wrap(async (req, res) => res.json(await credit.setDealer(req.user, req.params.id, jsonBody(req).on))));

  r.get('/exports/:kind.csv', owner, wrap(async (req, res) => {
    const text = await exportsService.gstr1(req.user, req.params.kind, String(req.query.from || ''), String(req.query.to || ''));
    res.set('Content-Disposition', `attachment; filename="${req.params.kind}-${req.query.from}-to-${req.query.to}.csv"`);
    res.type('text/csv').send(text);
  }));

  // ---- the shop owner's settings --------------------------------------------------------------------------------
  r.put('/shop', owner, wrap(async (req, res) => res.json(await shops.updateOwnShop(req.user, jsonBody(req)))));
  r.put('/shop/settings/staff-credit', owner, wrap(async (req, res) => res.json(await shops.setStaffCredit(req.user, jsonBody(req).on))));
  r.get('/shop/next-bill-number', owner, wrap(async (req, res) => res.json(await shops.nextBillNumber(req.user, req.query.letters))));
  r.put('/shop/bill-number-start', owner, wrap(async (req, res) => res.json(await shops.setBillNumberStart(req.user, jsonBody(req)))));
  r.put('/shop/flags/:key', owner, wrap(async (req, res) => res.json(await shops.setFlag(req.user, req.params.key, jsonBody(req).on))));
  r.get('/shop/users', owner, wrap(async (req, res) => res.json({ users: await shops.listStaff(req.user) })));
  r.post('/shop/users', owner, wrap(async (req, res) => res.status(201).json(await shops.addStaff(req.user, jsonBody(req)))));
  r.patch('/shop/users/:id', owner, wrap(async (req, res) => res.json(await shops.updateStaff(req.user, req.params.id, jsonBody(req)))));
  r.post('/shop/users/:id/password', owner, wrap(async (req, res) => res.json(await shops.resetStaffPassword(req.user, req.params.id, jsonBody(req).password))));
  r.post('/shop/users/:id/sign-out', owner, wrap(async (req, res) => res.json(await shops.signOutStaff(req.user, req.params.id))));
  r.get('/shop/whatsapp', owner, wrap(async (req, res) => res.json(await whatsapp.get(req.user))));
  r.put('/shop/whatsapp', owner, wrap(async (req, res) => res.json(await whatsapp.connect(req.user, jsonBody(req)))));
  r.patch('/shop/whatsapp', owner, wrap(async (req, res) => res.json(await whatsapp.setOptions(req.user, jsonBody(req)))));
  r.post('/shop/whatsapp/template-check', owner, wrap(async (req, res) => res.json(await whatsapp.checkTemplate(req.user))));
  r.post('/shop/whatsapp/test', owner, wrap(async (req, res) => res.json(await whatsapp.sendTest(req.user, jsonBody(req)))));
  r.get('/shop/whatsapp/problems', owner, wrap(async (req, res) => res.json(await whatsapp.problems(req.user))));
  r.post('/shop/whatsapp/disconnect', owner, wrap(async (req, res) => res.json(await whatsapp.disconnect(req.user))));
  r.get('/shop/activity', owner, wrap(async (req, res) => res.json(await shops.audit(req.user, req.query.before, req.query.limit))));

  // ---- the platform admin's portal ------------------------------------------------------------------------------
  r.get('/admin/shops', platform, wrap(async (req, res) => res.json({ shops: await shops.listShops() })));
  r.post('/admin/shops', platform, wrap(async (req, res) => res.status(201).json(await shops.createShop(req.user, jsonBody(req)))));
  r.put('/admin/shops/:code', platform, wrap(async (req, res) => res.json(await shops.updateShopAsAdmin(req.user, req.params.code, jsonBody(req)))));
  r.put('/admin/shops/:code/database', platform, wrap(async (req, res) => res.json(await shops.setDatabase(req.user, req.params.code, jsonBody(req)))));
  r.post('/admin/shops/:code/database/retry', platform, wrap(async (req, res) => res.json(await shops.retryDatabase(req.user, req.params.code))));
  r.get('/admin/shops/:code/features/warehouses', platform, wrap(async (req, res) => res.json(await shops.warehousesWhere(req.params.code))));
  r.get('/admin/shops/:code/features/credit', platform, wrap(async (req, res) => res.json(await shops.creditCounts(req.params.code))));
  r.put('/admin/shops/:code/features/credit', platform, wrap(async (req, res) => res.json(await shops.setCredit(req.user, req.params.code, jsonBody(req).on))));
  r.put('/admin/shops/:code/features/warehouses', platform, wrap(async (req, res) => res.json(await shops.setWarehouses(req.user, req.params.code, jsonBody(req).on))));
  r.post('/admin/shops/:code/owner-password', platform, wrap(async (req, res) => res.json(await shops.adminResetOwner(req.user, req.params.code, jsonBody(req)))));

  r.use((req, res, next) => next(badRequest('No such address.')));
  return r;
}
