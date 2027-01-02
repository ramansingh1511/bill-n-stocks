import { Fragment, useEffect, useRef, useState } from 'react';
import { countMove, useStackedTables } from './ui.jsx';
import { DialogProvider, anyUnsaved, clearLeaveGuard, guardActive, okToLeave, useConfirm } from './dialog.jsx';
import { get, post, setSignedOutHandler } from './api.js';
import Login, { ChangePassword } from './pages/Login.jsx';
import Dashboard from './pages/Dashboard.jsx';
import NewBill, { EditBill } from './pages/NewBill.jsx';
import BillView from './pages/BillView.jsx';
import Bills from './pages/Bills.jsx';
import Customers from './pages/Customers.jsx';
import StockFile from './pages/StockFile.jsx';
import Stock from './pages/Stock.jsx';
import ProductHistory from './pages/ProductHistory.jsx';
import Products from './pages/Products.jsx';
import Settings from './pages/Settings.jsx';
import AdminShops from './pages/AdminShops.jsx';
import Warehouses from './pages/Warehouses.jsx';
import Credit, { NotRecorded } from './pages/Credit.jsx';
import CreditAccount from './pages/CreditAccount.jsx';
import Dealers from './pages/Dealers.jsx';

/** The current page from the address after #, like #bill/abc123. */
function useRoute() {
  const read = () => (window.location.hash.slice(1).split('?')[0] || '').split('/').filter(Boolean);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    let shown = window.location.hash;
    let restoring = false; // the next hashchange is our own putting-back, not a move
    const on = async () => {
      if (restoring) { restoring = false; return; }
      const target = window.location.hash;
      if (target === shown) return;
      if (guardActive()) {
        // Unsaved work: put the address back while asking, and only then move.
        restoring = true; window.location.hash = shown;
        if (!(await okToLeave())) return;
        restoring = true; window.location.hash = target;
      }
      shown = target; countMove(); setRoute(read()); window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}
export const go = (path) => { window.location.hash = path; };
/** The ?name=value part after the page in the address. */
export const hashQuery = () => new URLSearchParams(window.location.hash.split('?')[1] || '');

const SHOP_NAV = [
  ['dashboard', 'Dashboard'], ['new', 'New bill'], ['bills', 'Bills'], ['customers', 'Customers'], ['stock', 'Stock'],
];
const OWNER_NAV = [['products', 'Products'], ['settings', 'Settings']];

/** The half-made bills kept in this tab, as New bill keeps them. */
export function keptDrafts() {
  const out = [];
  try {
    const store = window.sessionStorage;
    for (let i = 0; i < store.length; i += 1) {
      const k = store.key(i);
      if (k?.startsWith('new-bill-')) { try { out.push(JSON.parse(store.getItem(k)) || {}); } catch { out.push({}); } }
    }
  } catch { /* storage blocked */ }
  return out;
}

/** Removes every half-made bill kept in this tab (New bill keeps one until it is saved). */
export function forgetDrafts() {
  try {
    const store = window.sessionStorage;
    // A half-made bill, and a stock file being checked (supplier, costs), don't stay in the tab after sign-out.
    const ours = (k) => k?.startsWith('new-bill-') || k?.startsWith('stock-file-') || k?.startsWith('saved-note-');
    for (const k of Object.keys(store)) if (ours(k)) store.removeItem(k);
    for (let i = store.length - 1; i >= 0; i -= 1) { const k = store.key(i); if (ours(k)) store.removeItem(k); }
  } catch { /* storage blocked: nothing kept */ }
}

export default function App() {
  return <DialogProvider><Shell /></DialogProvider>;
}

function Shell() {
  const confirm = useConfirm();
  const [me, setMe] = useState(undefined); // undefined: loading; null: signed out
  const route = useRoute();
  const [menuOpen, setMenuOpen] = useState(false);
  const [flash, setFlash] = useState('');
  const mainRef = useRef(null);
  useStackedTables(mainRef);
  useEffect(() => { if (!flash) return undefined; const t = setTimeout(() => setFlash(''), 8000); return () => clearTimeout(t); }, [flash]);

  const [again, setAgain] = useState(false); // signed out with unsaved work: sign in over the page
  async function loadMe() {
    try { setMe(await get('/me')); } catch { setMe(null); }
  }
  useEffect(() => {
    setSignedOutHandler(() => { if (anyUnsaved()) setAgain(true); else setMe(null); });
    loadMe();
  }, []);
  // The shop's switches and details, read again every half minute while the page is open, so a change made on
  // another device reaches this one, as Settings promises.
  useEffect(() => {
    if (!me || again) return undefined;
    const tick = async () => {
      if (window.document.visibilityState !== 'visible') return;
      const now = await get('/me').catch(() => null);
      // Someone else signed in on this device (another tab): this page starts afresh for them, and nothing typed by
      // the person before stays.
      if (now && me?.user && now.user.id !== me.user.id) { forgetDrafts(); clearLeaveGuard(); setMe(now); go(''); return; }
      if (now && JSON.stringify(now) !== JSON.stringify(me)) setMe(now);
    };
    const t = setInterval(tick, 30_000);
    window.document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(t); window.document.removeEventListener('visibilitychange', tick); };
  }, [me, again]);
  const [pending, setPending] = useState(null); // signed in again with a temporary password: choose a new one first
  async function signedInAgain() {
    const now = await get('/me').catch(() => null);
    if (!now) return;
    if (now.user.id !== me?.user?.id) { forgetDrafts(); clearLeaveGuard(); setAgain(false); setMe(now); go(''); return; } // someone else: their own fresh page
    // A temporary password (the owner reset it): the new password is chosen in the same box, so the page stays.
    if (now.user.mustChangePassword) { setPending(now); return; }
    setMe(now); setAgain(false);
  }
  async function passwordChosen() {
    const now = await get('/me').catch(() => null);
    setPending(null); setAgain(false);
    if (now) setMe(now);
  }
  useEffect(() => setMenuOpen(false), [route.join('/')]);

  if (me === undefined) return <div className="center muted">Loading…</div>;
  if (!me) return <Login onDone={loadMe} />;
  if (me.user.mustChangePassword) return <ChangePassword forced user={me.user} onDone={loadMe} />;

  const signOut = async () => {
    const unsaved = guardActive();
    const kept = keptDrafts();
    const billNote = !kept.length ? ''
      : kept.some((d) => d.sent || d.unanswered)
        ? ' Your half-made bill will be deleted. Its last Save got no answer, so it may already be saved: check Bills before typing it again, so it isn\'t billed twice.'
        : ' Your half-made bill will be deleted.';
    let fileNote = '';
    try {
      const store = window.sessionStorage;
      for (let i = 0; i < store.length; i += 1) {
        const k = store.key(i);
        if (k?.startsWith('stock-file-')) fileNote = JSON.parse(store.getItem(k) || '{}')?.pending
          ? ' The stock file you were checking will be closed. Its last Save got no answer, so it may already be saved: if you choose the file again, the app tells you.'
          : ' The stock file you were checking will be closed. Nothing of it was saved.';
      }
    } catch { /* storage blocked */ }
    const ok = await confirm({
      title: 'Sign out?',
      body: `${unsaved ? 'What you typed on this page is not saved and will be lost.' : ''}${billNote}${fileNote} You will need your username and password to sign in again${unsaved || kept.length ? '' : ' on this device'}.`.trim(),
      confirmLabel: 'Sign out', danger: unsaved || kept.length > 0 || Boolean(fileNote),
    });
    if (!ok) return;
    clearLeaveGuard(); forgetDrafts(); // a half-made bill, with a customer's name and phone, doesn't stay in the tab
    await post('/auth/logout').catch(() => {}); setMe(null); go('');
  };
  const isAdmin = me.user.role === 'platform_admin';
  const isOwner = me.user.role === 'owner';
  const [page, arg] = route;
  const ctx = { me, reloadMe: loadMe, isOwner };

  let body;
  // A shop page starts fresh whenever its address changes, even when only the part after ? does (like #new?book=ng),
  // so links and the side menu always open what they name. Unsaved work is asked about before the address changes.
  const pageKey = window.location.hash || '#';
  if (page === 'password') body = <ChangePassword user={me.user} onDone={(m) => { setFlash(m || ''); go(''); }} />;
  else if (isAdmin) body = <AdminShops arg={page === 'shops' ? arg : undefined} />;
  else if (page === 'new') body = <NewBill ctx={ctx} />;
  else if (page === 'bill' && arg) body = <BillView ctx={ctx} id={arg} />;
  else if (page === 'edit-bill' && arg) body = <EditBill key={arg} ctx={ctx} id={arg} />;
  else if (page === 'bills') body = <Bills ctx={ctx} />;
  else if (page === 'customers') body = <Customers ctx={ctx} />;
  else if (page === 'stock') body = <Stock ctx={ctx} />;
  else if (page === 'stock-file') body = <StockFile ctx={ctx} />;
  else if (page === 'product' && arg) body = <ProductHistory ctx={ctx} id={arg} />;
  else if (page === 'warehouses' && me.warehouses) body = isOwner ? <Warehouses ctx={ctx} /> : <div className="page"><h1>Warehouses</h1><p>Only the shop owner can see warehouses.</p></div>;
  else if (page === 'credit' && me.credit) body = <Credit ctx={ctx} side={hashQuery().get('side')} />;
  else if (page === 'credit-account' && arg && me.credit) body = <CreditAccount key={arg} ctx={ctx} id={arg} />;
  else if (page === 'credit-not-recorded' && me.credit) body = <NotRecorded ctx={ctx} />;
  else if (page === 'dealers' && me.credit) body = <Dealers ctx={ctx} />;
  else if (page === 'products' && isOwner) body = <Products ctx={ctx} />;
  else if (page === 'settings' && isOwner) body = <Settings ctx={ctx} />;
  else body = <Dashboard ctx={ctx} />;
  if (!isAdmin) body = <Fragment key={pageKey}>{body}</Fragment>;

  // Warehouses: the owner's own record, in the menu after Stock while the administrator has it switched on.
  const shopNav = isOwner && me.warehouses ? SHOP_NAV.flatMap((x) => (x[0] === 'stock' ? [x, ['warehouses', 'Warehouses']] : [x])) : SHOP_NAV;
  // Credit: Dealers and Credit after Customers, while the administrator has it switched on and this person may see it.
  const seesCredit = me.credit && (isOwner || me.credit.staff || me.flags?.staff_see_costs);
  const creditNav = seesCredit ? shopNav.flatMap((x) => (x[0] === 'customers' ? [x, ...(isOwner || me.credit.staff ? [['dealers', 'Dealers']] : []), ['credit', 'Credit']] : [x])) : shopNav;
  const nav = isAdmin ? [['shops', 'Shops']] : [...creditNav, ...(isOwner ? OWNER_NAV : [])];
  const current = page || (isAdmin ? 'shops' : 'dashboard');
  return (
    <div className="shell">
      <header className="topbar no-print">
        <button type="button" className="menu-btn" aria-label="Menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((o) => !o)}>☰</button>
        <span className="brand">{me.shop?.name || 'Shop Billing admin'}</span>
      </header>
      <nav className={`side no-print ${menuOpen ? 'open' : ''}`} aria-label="Main">
        <div className="brand-side">{me.shop?.name || 'Shop Billing'}</div>
        {me.shop && <div className="shop-code">Shop ID {me.shop.code}</div>}
        {nav.map(([k, label]) => (
          <a key={k} href={`#${k}`} className={current === k || (k === 'bills' && (current === 'bill' || current === 'edit-bill')) || (k === 'stock' && current === 'product') || (k === 'credit' && current.startsWith('credit')) ? 'active' : ''}>{label}</a>
        ))}
        <div className="grow" />
        <div className="who">{me.user.name} · {me.user.role === 'platform_admin' ? 'Admin' : me.user.role === 'owner' ? 'Owner' : 'Staff'}</div>
        <a href="#password">Change password</a>
        <button type="button" className="link-btn" onClick={signOut}>Sign out</button>
      </nav>
      <main className="main" ref={mainRef}>
        {flash && <div className="ok flash" role="status">{flash} <button type="button" className="link-btn" onClick={() => setFlash('')}>Dismiss</button></div>}
        {body}
      </main>
      {again && (
        <KeepFocus key={pending ? 'password' : 'sign-in'}>
          {pending ? <ChangePassword forced inBox user={pending.user} onDone={passwordChosen} /> : <Login again who={me.user.name} onDone={signedInAgain} />}
        </KeepFocus>
      )}
    </div>
  );
}

/** The "Sign in again" box: Tab and Shift+Tab stay inside it, as in the other pop-ups, and it opens on its first box. */
function KeepFocus({ children }) {
  const box = useRef(null);
  useEffect(() => { box.current?.querySelector('input')?.focus(); }, []);
  const onKeyDown = (e) => {
    if (e.key !== 'Tab') return;
    const items = [...box.current.querySelectorAll('input, button, a[href], select, textarea')].filter((x) => !x.disabled);
    if (!items.length) return;
    const first = items[0]; const last = items[items.length - 1];
    const at = window.document.activeElement;
    if (e.shiftKey && (at === first || !box.current.contains(at))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (at === last || !box.current.contains(at))) { e.preventDefault(); first.focus(); }
  };
  return (
    <div className="modal-backdrop">
      <div className="modal" ref={box} role="dialog" aria-modal="true" aria-labelledby="modal-title" onKeyDown={onKeyDown}>{children}</div>
    </div>
  );
}
