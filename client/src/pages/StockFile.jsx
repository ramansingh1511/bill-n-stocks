import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { ApiError, get, newClientKey, post } from '../api.js';
import { go } from '../App.jsx';
import { BackButton, ErrorBox, PaidAhead, Segmented, money, plural, qty, todayIso, useLoad } from '../ui.jsx';
import { PlacePick, usualOf } from '../places.jsx';
import { useConfirm } from '../dialog.jsx';
import { GST_RATES_BP, formatRate, parseRupees, withGst } from '../../../shared/gst.js';
import { printDate } from '../../../shared/dates.js';
import { EMPTY_SHEET, IMPORT_LIMITS, UNITS, decodeFile, fileErrorWords, nameKey, readRows, rowsKey } from '../../../shared/importCsv.js';

// Add stock from a file (plan step 2). The file is read here; the server checks it after every change the owner makes
// (a choice, or a box they leave), and nothing is saved before Save stock. Save stock goes only with the proof of a
// finished check of exactly what the screen shows, and the server refuses anything else. It sends one exact import,
// kept on this device with its key before it goes: while it waits the page is locked, pressing again sends the same
// import, only a definite answer ends the wait, and an answer only ever touches its own import while this page is open.
// What the owner types is kept by row and field, and nothing moves, clears or becomes ready while they type.

export const KEEP_PREFIX = 'stock-file-';
const keepKey = (me) => `${KEEP_PREFIX}${me.shop?.id || me.shop?.code || ''}-${me.user?.id || ''}`;
const ANSWER_MS = 60_000;

function load(me) { try { return JSON.parse(window.sessionStorage.getItem(keepKey(me)) || 'null'); } catch { return null; } }
function keep(me, w) { try { if (w) window.sessionStorage.setItem(keepKey(me), JSON.stringify(w)); else window.sessionStorage.removeItem(keepKey(me)); } catch { /* storage blocked */ } }

/** POST with a time limit: { ok, status, body } for any answer; throws only when none came. */
async function send(path, body, ms = ANSWER_MS) {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), ms) : null;
  try {
    const res = await fetch(`api${path}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl?.signal });
    return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) };
  } finally { if (timer) clearTimeout(timer); }
}

const empty = () => ({ rows: [], ignored: [], rowsKey: '', name: '', bill: null, choices: {}, newProducts: {}, seen: [], switchOn: [], mode: '', pending: null, prices: false });

// While a box is being typed in, nothing moves the cursor, changes that row's place or takes its value as finished: a
// check that answers meanwhile is shown only when the owner leaves the box.
const Typing = createContext({ start() {}, end() {} });

/** A text box that keeps what is typed and hands it over when the owner leaves the box or presses Enter. */
function Box({ value, onDone, label, ...rest }) {
  const typingCtx = useContext(Typing);
  const [v, setV] = useState(value ?? '');
  const typing = useRef(false);
  useEffect(() => { if (!typing.current) setV(value ?? ''); }, [value]);
  const done = () => { typing.current = false; if ((v ?? '') !== (value ?? '')) onDone(v); };
  return <input aria-label={label} value={v} {...rest} onChange={(e) => { typing.current = true; typingCtx.start(); setV(e.target.value); }}
    onBlur={() => { done(); typingCtx.end(); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); done(); typingCtx.end(); } }} />;
}

export default function StockFile({ ctx }) {
  const me = ctx.me;
  const confirm = useConfirm();
  const [w, setW] = useState(() => load(me) || empty());
  const [check, setCheck] = useState(null); // { for: the body it checked, result }
  const [checking, setChecking] = useState(false);
  const [checkFailed, setCheckFailed] = useState(null);
  const [error, setError] = useState(null);
  const [fileError, setFileError] = useState('');
  const [paste, setPaste] = useState(null);
  const [busy, setBusy] = useState(false);
  const [noAnswers, setNoAnswers] = useState(0);
  const [notSame, setNotSame] = useState(false);
  const [open, setOpen] = useState({}); // product text → its rows shown
  const [all, setAll] = useState(null);
  const [again, setAgain] = useState(0);
  // Credit (agency's check, C): the supplier bill's total and what was paid, as on Add stock, with the same questions.
  const credit = Boolean(me.credit);
  const noMoney = { total: '', mode: '', paid: '', how: 'bank' };
  const [money_, setMoney] = useState(noMoney);
  const moneyAnswers = useRef({});
  useEffect(() => { moneyAnswers.current = {}; }, [w.bill?.supplier, w.bill?.billNo, w.bill?.billDate, money_.total, money_.mode, money_.paid]);
  // Another file: its own supplier bill, so the last file's total and answers are forgotten (agency's second check, point 2).
  const forFile = useRef(w.rowsKey);
  useEffect(() => { if (forFile.current !== w.rowsKey) { forFile.current = w.rowsKey; setMoney(noMoney); moneyAnswers.current = {}; } }, [w.rowsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const forgetMoney = () => { setMoney(noMoney); moneyAnswers.current = {}; };
  // As on Add stock: "Did you mean", a known bill, the other year, and money paid to this supplier without a bill named.
  const billNow = w.bill || {};
  const billKey = (b) => JSON.stringify([(b.supplier || '').trim(), (b.billNo || '').trim(), /^\d{4}-\d{2}-\d{2}$/.test(b.billDate || '') ? b.billDate : '']);
  const supCheck = useLoad(async () => { const k = billKey(billNow); const r = credit && billNow.supplier?.trim() ? await post('/credit/supplier-bills/check', { supplier: billNow.supplier, billNo: billNow.billNo || '', billDate: /^\d{4}-\d{2}-\d{2}$/.test(billNow.billDate || '') ? billNow.billDate : undefined }) : null; return r && { ...r, forKey: k }; }, [credit, billNow.supplier, billNow.billNo, billNow.billDate]);
  const moneyDone = (m) => { const t = parseRupees(String(m.total || '').trim()); if (!m.mode || t == null || t <= 0) return false; if (m.mode === 'full') return true; const p = parseRupees(String(m.paid || '').trim()); return String(m.paid || '').trim() !== '' && p != null && p <= t; };
  const moneyFor = (mm) => (credit && mm.total.trim() ? { money: { total: mm.total.trim(), mode: mm.mode, paid: mm.mode === 'full' ? '' : mm.paid, how: mm.how, ...moneyAnswers.current } } : {});
  const round = useRef(0);
  const alive = useRef(true);
  const running = useRef(false);
  const nextFocus = useRef(false);
  const fileInput = useRef(null);
  useEffect(() => () => { alive.current = false; }, []);
  // A check's answer that came while a box was being typed in waits here until the box is left.
  const typingNow = useRef(false);
  const held = useRef(null);
  const typingHooks = useRef({
    start() { typingNow.current = true; },
    end() { typingNow.current = false; setTimeout(() => { if (!typingNow.current && held.current) { const h = held.current; held.current = null; setCheck(h); } }, 0); },
  }).current;
  const waiting = Boolean(w.pending);
  const finalDefault = Boolean(me.flags?.final_price_billing);
  const mode = w.mode || (finalDefault ? 'final' : 'extra');
  const canAddProducts = Boolean(me.flags?.product_listing);
  // The file has price columns, or the owner asked to add prices: only then are prices shown.
  const hasPrices = w.prices || w.rows.some((r) => 'cost' in r || 'salePrice' in r);

  useEffect(() => { if (w.rows.length) keep(me, w); }, [w]); // eslint-disable-line react-hooks/exhaustive-deps
  // Warehouses (only while the administrator has them on): one warehouse for the whole file, starting on the usual one.
  const [places, setPlaces] = useState(null);
  useEffect(() => { get('/products?all=1').then((r) => { setAll(r.products); setPlaces(r.places || null); }).catch(() => setAll([])); }, []);
  const intoId = places ? (places.some((x) => x.id === w.placeId) ? w.placeId : usualOf(places)?.id) : null;
  const intoName = places?.find((x) => x.id === intoId)?.name || '';

  const shownProducts = check?.result?.products || [];
  const isNewByCheck = (text) => Boolean(shownProducts.find((p) => p.text === text)?.isNew);
  const body = (x = w) => ({
    rowsKey: x.rowsKey, rows: x.rows.map(({ keptSerial, keptQty, ...r }) => r), ...(x.bill ? { bill: x.bill } : {}),
    choices: Object.entries(x.choices).map(([text, c]) => ({ text, ...c })),
    newProducts: Object.entries(x.newProducts).filter(([text]) => x.choices[text]?.new || isNewByCheck(text))
      .map(([text, n]) => ({ text, ...n, priceIncludesTax: (x.mode || (finalDefault ? 'final' : 'extra')) === 'final' })),
    switchOn: x.switchOn, seen: x.seen, pricesIncludeTax: (x.mode || (finalDefault ? 'final' : 'extra')) === 'final',
    ...(intoId ? { placeId: intoId } : {}),
  });
  const bodyText = JSON.stringify(body());
  const current = check && check.for === bodyText && !checkFailed ? check.result : null; // a finished check of exactly this

  // Checked again after every change; an older, slower answer never replaces a newer one.
  useEffect(() => {
    if (!w.rows.length || waiting) return undefined;
    const mine = ++round.current;
    setChecking(true); setCheckFailed(null);
    const sentText = bodyText;
    const t = setTimeout(async () => {
      try {
        const r = await send('/stock/imports/check', JSON.parse(sentText));
        if (mine !== round.current || !alive.current) return;
        if (r.ok) { if (typingNow.current) held.current = { for: sentText, result: r.body }; else setCheck({ for: sentText, result: r.body }); }
        else setCheckFailed(new ApiError(r.status, r.body));
      } catch {
        if (mine === round.current && alive.current) setCheckFailed({ message: 'No connection to the server, so the file could not be checked.' });
      } finally { if (mine === round.current && alive.current) setChecking(false); }
    }, 150);
    return () => clearTimeout(t);
  }, [bodyText, waiting, again]); // eslint-disable-line react-hooks/exhaustive-deps

  // After each choice, the next question, or Save stock, gets the focus.
  useEffect(() => {
    if (!nextFocus.current || !current) return;
    nextFocus.current = false;
    if (typingNow.current) return; // the owner is typing in a box
    const next = window.document.querySelector('.needs-you [data-q] button, .needs-you [data-q] input') || window.document.querySelector('.save-bar .btn.primary');
    next?.focus?.();
  }, [current]);

  async function start(text, name) {
    setFileError(''); setError(null); setCheck(null);
    const r = readRows(text);
    if (r.error) { setFileError(fileErrorWords(r)); return; }
    setW({ ...empty(), rows: r.rows.map((x) => ({ ...x })), ignored: r.ignored, rowsKey: await rowsKey(r.rows), name });
  }
  async function chooseFile(e) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > IMPORT_LIMITS.bytes) { setFileError(fileErrorWords({ error: 'too_large' })); return; }
    const d = decodeFile(await f.arrayBuffer());
    if (d.error) { setFileError(fileErrorWords(d)); return; }
    start(d.text, f.name);
  }

  // Every change is the owner's own: the reason of an earlier refusal stays until then.
  const change = (fn, { focus = false } = {}) => { if (waiting) return; setError(null); if (focus) nextFocus.current = true; setW((x) => fn({ ...x })); };
  const setRow = (line, patch, opts) => change((x) => ({ ...x, rows: x.rows.map((r) => (r.line === line ? { ...r, ...patch } : r)) }), opts);
  // A product name typed once is used on every row that had that same name; a missing name only on its own row.
  const renameProduct = (line, from, to) => change((x) => ({ ...x, rows: x.rows.map((r) => ((from ? r.product === from : r.line === line) ? { ...r, product: to } : r)) }));
  // Another product for these rows: serials set aside by "Add by count" come back, so they aren't asked for again.
  const choose = (text, c) => change((x) => ({ ...x, choices: { ...x.choices, [text]: c },
    rows: x.rows.map((r) => (nameKey(r.product) === nameKey(text) && r.keptSerial ? { ...r, serial: r.keptSerial, qty: r.keptQty ?? '', keptSerial: undefined, keptQty: undefined } : r)) }), { focus: true });
  const setNew = (text, patch) => change((x) => ({ ...x, newProducts: { ...x.newProducts, [text]: { ...x.newProducts[text], ...patch } } }));
  const chooseDesign = (text, designText, d) => change((x) => {
    const c = { ...(x.choices[text] || {}) };
    if (!c.productId) { const p = shownProducts.find((y) => y.text === text); if (p?.match) c.productId = p.match.productId; }
    const designs = (c.designs || []).filter((y) => y.text.toLowerCase() !== designText.toLowerCase());
    return { ...x, choices: { ...x.choices, [text]: { ...c, designs: [...designs, { text: designText, ...d }] } } };
  }, { focus: true });
  // Serial numbers are never deleted: counted keeps them aside, and they come back with "Each piece has a serial number".
  const setSerials = (text, on) => change((x) => ({
    ...x,
    rows: x.rows.map((r) => (nameKey(r.product) !== nameKey(text) ? r : on
      ? (r.keptSerial ? { ...r, serial: r.keptSerial, qty: r.keptQty ?? '', keptSerial: undefined, keptQty: undefined } : r)
      : (r.serial ? { ...r, keptSerial: r.serial, keptQty: r.qty ?? '', serial: '', qty: '1' } : r))),
    newProducts: { ...x.newProducts, [text]: { ...x.newProducts[text], trackSerials: on } },
  }));

  async function startOver(why) {
    if (waiting) return;
    const ok = await confirm({ title: why === 'no' ? 'Don\'t add this file?' : 'Choose another file?', body: 'Nothing of this file is saved, and what you settled on this page is cleared.', confirmLabel: why === 'no' ? 'Don\'t add it' : 'Choose another file', danger: true });
    if (!ok) return;
    keep(me, null); setW(empty()); setCheck(null); setError(null); setFileError(''); forgetMoney();
  }

  async function save() {
    if (running.current) return; // a second press while the first is on its way sends nothing more
    let pending = w.pending;
    if (!pending) {
      if (checkFailed) { setError({ message: 'The last check didn\'t finish, so nothing can be saved yet. Press Check again.' }); return; }
      if (!current || checking) { setError({ message: 'Still checking the page. Press Save stock again in a moment.' }); return; }
      const needs = (current.needs || 0) + current.problems.length;
      if (needs) {
        setError({ message: `${plural(needs, 'thing needs', 'things need')} you before saving.` });
        (window.document.querySelector('.needs-you [data-q] button, .needs-you [data-q] input') || window.document.querySelector('.import-card [aria-invalid="true"]'))?.focus?.();
        return;
      }
      if (current.repeats.file.length) { setError({ message: 'This file is already saved. Nothing was added.' }); return; }
      // The check said this very bill is known, so its boxes are gone: half-typed money is left out, not asked about with no box to answer in.
      let mm = money_;
      if (credit && mm.total.trim() && supCheck.data?.known && supCheck.data.forKey === billKey(billNow) && !moneyDone(mm)) { forgetMoney(); mm = noMoney; }
      if (credit && mm.total.trim() && !mm.mode) { setError({ message: 'Is the supplier\'s bill paid in full, or is some on credit?' }); return; }
      // The exact import, with the proof of its check, its key and a waiting mark, is kept before it is sent.
      pending = { ...JSON.parse(bodyText), proof: current.proof, requestKey: newClientKey(), ...moneyFor(mm) }; // what was typed is always sent: the server decides whether the bill is known
      const next = { ...w, pending };
      keep(me, next); setW(next);
    }
    setError(null); setBusy(true); running.current = true;
    const key = pending.requestKey;
    let r;
    try { r = await send('/stock/imports', pending); } catch { r = null; } finally { running.current = false; }
    if (!alive.current) { // the page was left: the answer touches only the kept copy of this very import
      const k = load(me);
      if (k?.pending?.requestKey === key) {
        if (r?.ok) keep(me, null);
        else if (r && r.status >= 400 && r.status < 500 && ![401, 408, 429].includes(r.status)) keep(me, { ...k, pending: null });
      }
      return;
    }
    setBusy(false);
    if (!r || r.status >= 500 || [401, 408, 429].includes(r.status)) {
      const n = noAnswers + 1; setNoAnswers(n);
      const why = !r ? 'No answer came' : r.status === 401 ? 'You were signed out' : r.status === 429 ? (r.body?.error?.message || 'Too many saves just now') : 'The server had a problem and gave no clear answer';
      setError({ message: `${why}, so it isn't known yet whether the stock was saved. ${r?.status === 401 ? 'Sign in again, then press Save stock: ' : 'Press Save stock again: '}the same stock is sent, and it is never saved twice.${n >= 3
        ? ' Still nothing? You can close this file: if it was saved, choosing it again says so, and nothing is added twice.' : ''}` });
      return;
    }
    if (r.ok) {
      keep(me, null);
      window.sessionStorage.setItem('stock-flash', `Saved. ${r.body.summary}${r.body.into && places?.length > 1 ? ` Into ${r.body.into}.` : ''}`);
      go('stock');
      return;
    }
    // A definite answer: nothing was saved. The page opens again, and the reason stays until the owner changes something.
    setW((x) => { const n = x.pending?.requestKey === key ? { ...x, pending: null } : x; keep(me, n); return n; });
    setNoAnswers(0);
    // Credit's questions about the supplier bill's money: answered here, then Save stock is pressed again.
    if (r.body?.error?.code === 'account_changed') moneyAnswers.current = {};
    const e = r.body?.error || {}; const x = { ...e, ...(e.extra || {}) }; // the server puts the figures on the error itself (agency's second check, point 3)
    if (e.code === 'bill_total_known') { // the bill's total is known after all: the stock goes on it, the money typed here doesn't
      const t = parseRupees(money_.total.trim() || ''); const paid = t == null ? 0 : money_.mode === 'full' ? t : Math.max(0, parseRupees(money_.paid.trim() || '0') || 0);
      forgetMoney(); supCheck.reload();
      setError({ message: `This bill's total is already recorded. Press Save stock again: the stock goes on that bill.${paid > 0 ? ` ${money(paid)} typed as paid won't be recorded with it: after saving, press Add payment on this supplier under Credit.` : ''}` });
      return;
    }
    if (['has_extra', 'has_opening', 'looks_repeated', 'already_paid'].includes(e.code)) {
      if (e.code === 'has_extra') {
        const a = await confirm({ title: 'Money already with this supplier', body: `${x.extraPaise != null ? `${money(x.extraPaise)} of yours` : 'Money of yours'} is already with this supplier. Is this payment new money, or the money already with them?`,
          confirmLabel: 'It\'s new money', also: { label: 'It\'s the money already with them', value: 'theirs' }, cancelLabel: 'Back' });
        if (a === true) moneyAnswers.current = { ...moneyAnswers.current, newMoney: true };
        if (a === 'theirs') setMoney((m) => ({ ...m, mode: 'credit', paid: '0' }));
        setError({ message: a ? 'Press Save stock again.' : 'Nothing was saved.' }); return;
      }
      if (e.code === 'already_paid' && x.paidPaise == null) {
        const a = await confirm({ title: 'A payment is already recorded', body: 'A payment is already recorded for this bill. Ask the owner to add the total. The stock can be saved now without it.', confirmLabel: 'Leave the total out', cancelLabel: 'Back' });
        if (a) setMoney(noMoney);
        setError({ message: a ? 'Press Save stock again.' : 'Nothing was saved.' }); return;
      }
      const q = { has_opening: ['The old balance', 'The old balance of this supplier is dated on or after this bill. If the bill is already in it, don\'t add it again. Add it anyway?', 'Add it', { okOpening: true }],
        looks_repeated: ['The same bill again?', `A bill of the same amount from this supplier is already here${x.billNo ? `: ${x.billNo}` : ''}${x.day ? `, ${x.day}` : ''}. Is this another bill?`, 'Yes, another bill', { okRepeat: true }],
        already_paid: ['Money already recorded for this bill', `${money(x.paidPaise || 0)} is already recorded as paid for this bill. Type only what was paid besides it. Is "Paid now" typed that way?`, 'Yes, only what was paid besides', { seenPaid: x.paidPaise }] }[e.code];
      if (e.code === 'already_paid') { // the owner sees the figure: only what was paid besides it
        const yes = await confirm({ title: q[0], body: q[1], confirmLabel: q[2], cancelLabel: 'Back' });
        if (yes) moneyAnswers.current = { ...moneyAnswers.current, ...q[3] };
        setError({ message: yes ? 'Type in Paid now only what was paid besides, then press Save stock again.' : 'Nothing was saved.' }); return;
      }
      const yes = await confirm({ title: q[0], body: q[1], confirmLabel: q[2], cancelLabel: 'Back' });
      if (yes) moneyAnswers.current = { ...moneyAnswers.current, ...q[3] };
      setError({ message: yes ? 'Press Save stock again.' : 'Nothing was saved.' }); return;
    }
    setError(new ApiError(r.status, r.body));
    setAgain((a) => a + 1);
  }
  async function closeWaiting() {
    const ok = await confirm({ title: 'Close this file?', body: 'It is not known whether it was saved. If it was, choosing the file again says so, and nothing is added twice.', confirmLabel: 'Close this file', danger: true });
    if (!ok) return;
    keep(me, null); setW(empty()); setCheck(null); setError(null); setNoAnswers(0); forgetMoney();
  }

  // ---- the page ---------------------------------------------------------------------------------------------------
  if (!w.rows.length) {
    const sheet = `data:text/csv;charset=utf-8,${encodeURIComponent(EMPTY_SHEET)}`;
    return (
      <div className="page narrow">
        <BackButton fallback="stock" />
        <h1>Add stock from a file</h1>
        <p>You check everything before it is saved.</p>
        {!ctx.isOwner ? <p className="hint">Only the shop owner can add stock from a file. You can type it in: <a href="#stock?do=add">Add stock received</a>.</p> : (
          <section className="card">
            <div className="actions">
              <button type="button" className="btn primary" onClick={() => fileInput.current?.click()}>Choose file</button>
              <button type="button" className="btn" onClick={() => setPaste(paste === null ? '' : null)}>Paste rows</button>
            </div>
            <input ref={fileInput} type="file" accept=".csv,.txt,text/csv,text/plain" aria-label="Stock file" hidden onChange={chooseFile} />
            <p className="small muted">The file ends in .csv. Your list is in Excel? Copy the rows there and paste them here: a file saved by Excel can lose the zeros in serial numbers.</p>
            <p className="small"><a href={sheet} download="stock-headings.csv">Get an empty sheet with the headings</a></p>
            {paste !== null && (
              <div className="field">
                <label htmlFor="paste-rows">Rows, with the headings first</label>
                <textarea id="paste-rows" rows={8} value={paste} onChange={(e) => setPaste(e.target.value)} />
                <button type="button" className="btn" onClick={() => start(paste, 'Pasted rows')} disabled={!paste.trim()}>Check rows</button>
              </div>
            )}
            {fileError && <div className="error" role="alert">{fileError}{/Missing: Product/.test(fileError) && <> <a href={sheet} download="stock-headings.csv">Get an empty sheet</a></>}</div>}
          </section>
        )}
      </div>
    );
  }

  const shown = current || check?.result; // the last finished check, shown while the page checks again
  const t = shown?.totals;
  const problems = shown?.problems || [];
  const products = shown?.products || [];
  const inCard = (p) => problems.filter((x) => x.product === p.text);
  const rowProblems = problems.filter((x) => !x.product);
  const questions = products.filter((p) => !p.isNew && (!p.match || inCard(p).length || p.designs.some((d) => !d.designId && !d.isNew)));
  const fresh = products.filter((p) => p.isNew);
  const ready = products.filter((p) => p.match && !questions.includes(p));
  const leftOut = w.rows.filter((r) => r.out);
  const bill = w.bill || shown?.bill || { supplier: '', billNo: '', billDate: '' };
  const setBill = (patch) => change((x) => ({ ...x, bill: { ...(x.bill || shown?.bill || { supplier: '', billNo: '', billDate: '' }), ...patch } }));
  const needCount = (shown?.needs || 0) + problems.length;
  const rowsOf = (text) => w.rows.filter((r) => nameKey(r.product) === nameKey(text) && !r.out);
  const ask = { setRow, renameProduct, setBill };

  return (
    <Typing.Provider value={typingHooks}>
    <div className="page">
      <div className="head">
        <div><BackButton fallback="stock" /><h1>Check before saving</h1><div className="muted">{w.name} · Nothing is saved yet.</div></div>
        <div className="actions"><button type="button" className="btn" onClick={() => startOver('other')} disabled={waiting}>Choose another file</button></div>
      </div>
      {w.ignored?.length > 0 && <p className="small muted">Not used: {w.ignored.join(', ')}.</p>}
      {shown && <Repeats check={shown} seen={w.seen} onYes={(ids) => change((x) => ({ ...x, seen: [...new Set([...x.seen, ...ids])] }), { focus: true })} onNo={() => startOver('no')} />}
      <fieldset disabled={waiting} className="plain">
        <div className="row">
          <div className="grow2">
            <section className="card">
              <h2>{t ? `${plural(t.pieces, 'piece')} · ${plural(t.products, 'product')}` : 'Checking…'}</h2>
              {leftOut.length > 0 && <p>{w.rows.length - leftOut.length} of {w.rows.length} rows. {leftOut.length} left out: add {leftOut.length === 1 ? 'it' : 'them'} later with Add stock received.</p>}
              {t && hasPrices && t.costPaise > 0 && <>
                <p><b>{money(t.costPaise)}</b> before GST</p>
                <p className="small">Same as the paper? <button type="button" className="link-btn" onClick={() => setNotSame(!notSame)}>Not the same?</button></p>
                {notSame && <ul className="small">
                  <li>Fewer pieces than the paper: a row is missing. Save these, then type the rest in Add stock received with the same bill number.</li>
                  <li>Same pieces, other money: a cost was read wrong. Open each product and compare it with the paper.</li>
                  <li>This total is before GST. Compare it with the paper's amount before GST.</li>
                </ul>}
              </>}
            </section>

            {places?.length > 1 && (
              <section className="card">
                <PlacePick id="file-into" label="Goods come into" places={places} value={intoId} disabled={!shown || waiting} onChange={(id) => setW((x) => ({ ...x, placeId: id }))}
                  hint="The whole file goes into one warehouse. Part of it belongs elsewhere? Move it afterwards with Move stock." />
              </section>
            )}
            <section className="card">
              <h2>The supplier's bill</h2>
              <div className="import-grid">
                <label className="field"><span>Supplier</span><Box label="Supplier" value={bill.supplier} disabled={!shown} onDone={(v) => setBill({ supplier: v })} /></label>
                <label className="field"><span>Bill no.</span><Box label="Bill no." value={bill.billNo} disabled={!shown} onDone={(v) => setBill({ billNo: v })} /></label>
                <label className="field"><span>Bill date</span><input aria-label="Bill date" type="date" disabled={!shown} max={todayIso()} value={/^\d{4}-\d{2}-\d{2}$/.test(bill.billDate) ? bill.billDate : ''} onChange={(e) => setBill({ billDate: e.target.value })} /></label>
              </div>
              {/^\d{4}-\d{2}-\d{2}$/.test(bill.billDate) && <p className="small muted">{printDate(bill.billDate)}</p>}
              <p className="small muted">Stock you already had, with no bill? Leave these empty.</p>
              {credit && (
                <div className="import-money">
                  {supCheck.data?.near?.length > 0 && <p className="small">Did you mean {supCheck.data.near.join(' or ')}?</p>}
                  {supCheck.data?.known && <p className="small">This bill's total{supCheck.data.totalPaise != null ? `, ${money(supCheck.data.totalPaise)},` : ''} is already recorded, so it isn't asked again.</p>}
                  {supCheck.data?.otherYear && <p className="small">Is this the bill of {supCheck.data.otherYear.day}? Bill {supCheck.data.otherYear.billNo} is known in the other year.</p>}
                  {!supCheck.data?.known && <>
                  <label className="field"><span>Supplier bill's total (₹), with GST (optional)</span><input aria-label="Supplier bill's total (₹), with GST (optional)" inputMode="decimal" disabled={!shown} value={money_.total} onChange={(e) => setMoney({ ...money_, total: e.target.value })} /></label>
                  {money_.total.trim() && <Segmented label="Supplier bill paid" value={money_.mode} onChange={(m) => setMoney({ ...money_, mode: m })} options={[['full', 'Paid in full'], ['credit', 'Some on credit']]} />}
                  {money_.total.trim() && money_.mode === 'credit' && <label className="field"><span>Paid now (₹)</span><input aria-label="Paid now (₹)" inputMode="decimal" value={money_.paid} onChange={(e) => setMoney({ ...money_, paid: e.target.value })} /></label>}
                  {money_.total.trim() && money_.mode && (money_.mode === 'full' || parseRupees(money_.paid || '0') > 0) && <PaidAhead list={supCheck.data?.ahead} />}
                  {money_.total.trim() && money_.mode && <Segmented label="How paid" value={money_.how} onChange={(how) => setMoney({ ...money_, how })} options={[['cash', 'Cash'], ['upi', 'UPI'], ['bank', 'Bank']]} />}
                  </>}
                </div>
              )}
            </section>

            {(questions.length > 0 || rowProblems.length > 0) && (
              <section className="card needs-you">
                <h2>Needs you ({questions.length + rowProblems.length})</h2>
                {rowProblems.map((p) => <RowProblem key={`${p.line}:${p.field}:${p.code}`} p={p} row={w.rows.find((r) => r.line === p.line)} {...ask} />)}
                {questions.map((p) => (
                  <ProductCard key={`q:${p.text}`} p={p} problems={inCard(p)} rows={rowsOf(p.text)} all={all} choose={choose} chooseDesign={chooseDesign} ask={ask}
                    switchOn={(id) => change((x) => ({ ...x, switchOn: [...new Set([...x.switchOn, id])] }), { focus: true })} />
                ))}
              </section>
            )}
          </div>
          <div className="grow2">
            {fresh.length > 0 && (
              <section className="card">
                <h2>New products ({fresh.length})</h2>
                {!canAddProducts && <p className="error">Adding products is switched off. Turn on Product listing in Settings.</p>}
                {hasPrices ? (
                  <div className="field"><span>Sale prices are</span>
                    <Segmented label="Sale prices are" value={mode} onChange={(v) => change((x) => ({ ...x, mode: v }))} options={[['final', 'Final price'], ['extra', 'GST extra']]} />
                    <span className="small muted">A sale price can be left empty: New bill then asks for it.</span>
                  </div>
                ) : <p className="small muted">No sale prices in this file. New bill asks for each product's price every time it is sold, until you add the price in Products. <button type="button" className="link-btn" onClick={() => change((x) => ({ ...x, prices: true }))}>Add sale prices now (optional)</button></p>}
                {fresh.map((p) => <NewProduct key={`n:${p.text}`} p={p} problems={inCard(p)} rows={rowsOf(p.text)} details={w.newProducts[p.text]} setNew={setNew}
                  mode={mode} hasPrices={hasPrices} choose={choose} setSerials={setSerials} ask={ask} open={open[p.text]} toggle={() => setOpen({ ...open, [p.text]: !open[p.text] })} />)}
              </section>
            )}
            {ready.length > 0 && (
              <section className="card">
                <h2>Ready ({ready.length})</h2>
                {ready.map((p) => (
                  <div key={`r:${p.text}`} className="import-ready">
                    <b>✓ {p.match.name}</b> · {plural(p.pieces, 'piece')}
                    {nameKey(p.text) !== nameKey(p.match.name) && <span className="small muted"> (the bill says "{p.text}")</span>}
                    <div className="small muted">will be {qty(p.match.stockMilli + Math.round(p.pieces * 1000))} in stock</div>
                    {p.designs.some((d) => d.isNew) && <div className="small">New designs: {p.designs.filter((d) => d.isNew).map((d) => d.text || 'Default').join(', ')}</div>}
                    {p.warnings.map((x) => <div key={x.code} className="small warn">{x.message}</div>)}
                    <button type="button" className="link-btn" onClick={() => setOpen({ ...open, [p.text]: !open[p.text] })}>{open[p.text] ? 'Hide' : 'See and change'}</button>
                    {open[p.text] && <>
                      <button type="button" className="link-btn" onClick={() => choose(p.text, { ask: true })}>Wrong product?</button>
                      <RowsTable rows={rowsOf(p.text)} setRow={setRow} hasPrices={hasPrices} />
                    </>}
                  </div>
                ))}
              </section>
            )}
            {leftOut.length > 0 && (
              <section className="card">
                <h2>Left out ({leftOut.length})</h2>
                {leftOut.map((r) => <div key={r.line} className="small">Row {r.line}: {r.product || 'no product'}{r.serial ? ` · ${r.serial}` : r.qty ? ` · ${r.qty}` : ''}
                  {' '}<button type="button" className="link-btn" onClick={() => setRow(r.line, { out: false }, { focus: true })}>Put back</button></div>)}
              </section>
            )}
            {(shown?.warnings || []).length > 0 && <section className="card">{shown.warnings.map((x, i) => <p key={i} className="small warn">{x.message}</p>)}</section>}
          </div>
        </div>
      </fieldset>
      <ErrorBox error={error} />
      <div className="save-bar card">
        <div>{t ? plural(t.pieces, 'piece') : ''}{t && places?.length > 1 && intoName ? ` into ${intoName}` : ''}{checking && !waiting ? ' · Checking…' : ''}
          <div className="small">{waiting ? 'Waiting for an answer. The stock on this page is kept as it was sent.'
            : checkFailed ? `${checkFailed.message || 'The check didn\'t finish.'}`
              : needCount ? `${plural(needCount, 'thing needs', 'things need')} you`
                : t ? `Adds ${[t.newProducts ? plural(t.newProducts, 'product') : '', t.newDesigns ? plural(t.newDesigns, 'design') : ''].filter(Boolean).join(', ') || 'stock only'}` : ''}</div>
        </div>
        <div className="actions">
          {checkFailed && !waiting && <button type="button" className="btn" onClick={() => setAgain((a) => a + 1)}>Check again</button>}
          {waiting && noAnswers >= 3 && <button type="button" className="btn" onClick={closeWaiting}>Close this file</button>}
          <button type="button" className="btn primary" onClick={save} disabled={busy}>{busy ? `Saving ${t ? plural(t.pieces, 'piece') : ''}… Keep this page open.` : waiting ? 'Save stock again' : 'Save stock'}</button>
        </div>
      </div>
    </div>
    </Typing.Provider>
  );
}

function Repeats({ check, seen, onYes, onNo }) {
  const r = check.repeats;
  if (r.file.length) {
    return <section className="card error" role="alert"><b>This file is already saved.</b> {r.file[0].words} Nothing was added now. A new delivery with the same goods? Type its own bill number or date under The supplier's bill. Took it off with Correct stock? Type it again in Add stock received.</section>;
  }
  const ask = [['rows', 'The same rows were saved before', 'Yes, a new delivery', 'Is this a new delivery?'], ['bill', 'This bill is already saved', 'Yes, another part', 'Is this another part of that bill?']]
    .map(([k, head, yes, q]) => [r[k].filter((x) => !seen.includes(x.id)), head, yes, q]).filter(([list]) => list.length);
  if (!ask.length) return null;
  const [list, head, yes, q] = ask[0];
  return (
    <section className="card warn-box" role="alert">
      <b>{head}.</b> {list.map((x) => <div key={x.id} className="small">{x.words}</div>)}
      <p>{q}</p>
      <div className="actions"><button type="button" className="btn" onClick={() => onYes(list.map((x) => x.id))}>{yes}</button><button type="button" className="btn" onClick={onNo}>No, don't add it</button></div>
    </section>
  );
}

/** One problem of one row: what is typed is kept by row and field until it is used. */
function RowProblem({ p, row, setRow, renameProduct, setBill }) {
  const typingCtx = useContext(Typing);
  const billField = ['supplier', 'billNo', 'billDate'].includes(p.field);
  const [v, setV] = useState('');
  const use = () => {
    const x = v.trim(); if (!x) return;
    if (billField) setBill({ [p.field]: x });
    else if (p.field === 'product' && row) renameProduct(row.line, row.product, x);
    // A cost typed for "split by its comma": the sale price read from the rest of that number goes too.
    else if (p.code === 'split_number') setRow(p.line, { cost: x, salePrice: '' }, { focus: true });
    else setRow(p.line, { [p.field]: x }, { focus: true });
    // Enter (a scanner sends one) finishes this box: the next scan goes to the next question, never joins this one.
    setV(''); typingCtx.end();
  };
  const typable = p.field && (row || billField) && !['two_bills', 'bill_details', 'extra_cells'].includes(p.code);
  return (
    <div className="import-problem" data-q>
      <div>{p.message}</div>
      <div className="actions">
        {typable && <>
          <input aria-label={`Row ${p.line} ${p.field}`} value={v} onBlur={typingCtx.end} onChange={(e) => { typingCtx.start(); setV(e.target.value); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); use(); } }} placeholder="Type it" />
          <button type="button" className="btn" disabled={!v.trim()} onClick={use}>Use this</button>
        </>}
        {p.code === 'serial_is_one_piece' && <button type="button" className="btn" onClick={() => setRow(p.line, { qty: '1' }, { focus: true })}>Use 1</button>}
        {p.code === 'split_number' && <button type="button" className="btn" onClick={() => setRow(p.line, { splitOk: true }, { focus: true })}>The two are right</button>}
        {row && p.code !== 'bill_details' && <button type="button" className="btn" onClick={() => setRow(p.line, { out: true }, { focus: true })}>{p.code === 'two_bills' ? `Leave row ${p.line} out` : 'Leave this out'}</button>}
      </div>
    </div>
  );
}

/** A product's rows: every serial, design, quantity and cost can be typed over, and each row left out. */
function RowsTable({ rows, setRow, hasPrices }) {
  return (
    <div className="scroll-x">
      <table className="small">
        <thead><tr><th>Row</th><th>Design</th><th>Serial no</th><th>Qty</th>{hasPrices && <th>Cost</th>}<th /></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.line}>
            <td>{r.line}</td>
            <td><Box label={`Row ${r.line} design`} value={r.design || ''} onDone={(v) => setRow(r.line, { design: v })} /></td>
            <td><Box label={`Row ${r.line} serial`} value={r.serial || ''} onDone={(v) => setRow(r.line, { serial: v })} /></td>
            <td><Box label={`Row ${r.line} qty`} value={r.qty || ''} inputMode="decimal" onDone={(v) => setRow(r.line, { qty: v })} /></td>
            {hasPrices && <td><Box label={`Row ${r.line} cost`} value={r.cost || ''} inputMode="decimal" onDone={(v) => setRow(r.line, { cost: v })} /></td>}
            <td><button type="button" className="link-btn" onClick={() => setRow(r.line, { out: true })}>Leave this out</button></td>
          </tr>))}</tbody>
      </table>
    </div>
  );
}

const ROW_CODES = ['missing_serial', 'not_read', 'serial_known', 'serial_twice', 'excel_number', 'looks_like_formula', 'too_long', 'bad_number', 'two_ways', 'serial_is_one_piece'];

function NewProduct({ p, problems, rows, details, setNew, mode, hasPrices, choose, setSerials, ask, open, toggle }) {
  // The file's values (as corrected in its rows), under what the owner typed on this card: the server reads the same.
  const d = { name: p.text, price: p.fromFile.salePrice, gstRateBp: p.fromFile.gstRateBp ?? '', unit: p.fromFile.unit || 'No.', hsn: p.fromFile.hsn, trackSerials: p.hasSerials, ...details };
  const bad = new Set(problems.filter((x) => x.code === 'new_product').map((x) => x.field));
  const paise = d.price === '' || d.price == null ? null : parseRupees(d.price);
  const kept = rows.some((r) => r.keptSerial);
  const rowIssues = problems.filter((x) => x.line && rows.some((r) => r.line === x.line) && ROW_CODES.includes(x.code));
  const cardIssues = problems.filter((x) => !rowIssues.includes(x));
  return (
    <div className="import-card">
      <div className="small muted">+ New product · {plural(p.pieces, 'piece')}</div>
      <label className="field"><span>Name</span><Box label={`New product name for ${p.text}`} aria-invalid={bad.has('name') || undefined} value={d.name} onDone={(v) => setNew(p.text, { name: v })} /></label>
      <div className="import-grid">
        {hasPrices && <label className="field"><span>Sale price (optional)</span><Box label={`Sale price of ${p.text}`} aria-invalid={bad.has('price') || undefined} inputMode="decimal" value={d.price ?? ''} onDone={(v) => setNew(p.text, { price: v })} /></label>}
        <label className="field"><span>GST rate</span><select aria-label={`GST rate of ${p.text}`} aria-invalid={bad.has('gstRateBp') || undefined} value={d.gstRateBp} onChange={(e) => setNew(p.text, { gstRateBp: e.target.value === '' ? '' : Number(e.target.value) })}>
          <option value="">Pick</option>{GST_RATES_BP.map((bp) => <option key={bp} value={bp}>{formatRate(bp)}</option>)}</select></label>
        <label className="field"><span>Unit</span><select aria-label={`Unit of ${p.text}`} value={d.unit} onChange={(e) => setNew(p.text, { unit: e.target.value })}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select></label>
        <label className="field"><span>HSN</span><Box label={`HSN of ${p.text}`} aria-invalid={bad.has('hsn') || undefined} inputMode="numeric" value={d.hsn} onDone={(v) => setNew(p.text, { hsn: v })} /></label>
      </div>
      {hasPrices && paise != null && d.gstRateBp !== '' && <div className="small">Customer pays {money(mode === 'final' ? paise : withGst(paise, Number(d.gstRateBp)))} for each {d.unit}.</div>}
      {hasPrices && paise == null && <div className="small muted">No price yet: New bill asks for it.</div>}
      <label className="check"><input type="checkbox" checked={Boolean(d.trackSerials)} onChange={(e) => setSerials(p.text, e.target.checked)} /> Each piece has a serial number</label>
      {!d.trackSerials && kept && <div className="small warn">{plural(p.pieces, 'piece')} will be counted. Their serial numbers are kept aside and not saved; tick the box to use them again.</div>}
      {cardIssues.map((x, i) => <div key={`${x.code}:${i}`} className="small error">{x.message}</div>)}
      {rowIssues.map((x) => <RowProblem key={`${x.line}:${x.field}:${x.code}`} p={x} row={rows.find((r) => r.line === x.line)} {...ask} />)}
      <div className="actions">
        <button type="button" className="link-btn" onClick={toggle}>{open ? 'Hide rows' : `See and change (${plural(rows.length, 'row')})`}</button>
        <button type="button" className="link-btn" onClick={() => choose(p.text, { ask: true })}>I already have this</button>
      </div>
      {open && <RowsTable rows={rows} setRow={ask.setRow} hasPrices={hasPrices} />}
    </div>
  );
}

function ProductCard({ p, problems, rows, all, choose, chooseDesign, switchOn, ask }) {
  const [find, setFind] = useState(false);
  const off = problems.find((x) => x.code === 'product_off');
  const counted = problems.find((x) => x.code === 'serials_not_tracked');
  return (
    <div className="import-card" data-q>
      <div><b>"{p.text}" · {plural(p.pieces, 'piece')}</b>{p.match && <> → {p.match.name}</>}</div>
      {!p.match && <>
        <p>Which product is it?</p>
        <div className="actions">
          {p.near.map((n) => <button key={n.productId} type="button" className="btn" onClick={() => choose(p.text, { productId: n.productId })}>{n.name}</button>)}
          <button type="button" className="btn" onClick={() => setFind(!find)}>Find another</button>
          <button type="button" className="btn" onClick={() => choose(p.text, { new: true })}>New product</button>
        </div>
        {find && all && <select aria-label={`Pick the product for ${p.text}`} value="" onChange={(e) => e.target.value && choose(p.text, { productId: e.target.value })}>
          <option value="">Pick a product</option>{all.map((x) => <option key={x.id} value={x.id}>{x.name}{x.active ? '' : ' (switched off)'}</option>)}</select>}
      </>}
      {p.match && p.designs.filter((d) => !d.designId && !d.isNew).map((d) => (
        <div key={`d:${d.text}`}>
          <p>Which design is "{d.text || 'no design'}"?</p>
          <div className="actions">
            {d.near.map((n) => <button key={n.designId} type="button" className="btn" onClick={() => chooseDesign(p.text, d.text, { designId: n.designId })}>{n.design || 'Default'}</button>)}
            <button type="button" className="btn" onClick={() => chooseDesign(p.text, d.text, { new: true })}>New design</button>
          </div>
        </div>
      ))}
      {off && <div><div>{off.message}</div><div className="actions"><button type="button" className="btn" onClick={() => switchOn(p.match.productId)}>Switch it on and add the stock</button><button type="button" className="btn" onClick={() => choose(p.text, { ask: true })}>Find another</button></div></div>}
      {counted && <div><div>{counted.message}</div><div className="actions"><button type="button" className="btn" onClick={() => { for (const r of rows) if (r.serial) ask.setRow(r.line, { keptSerial: r.serial, keptQty: r.qty ?? '', serial: '', qty: '1' }); }}>Add {plural(p.pieces, 'piece')} by count</button></div></div>}
      {problems.filter((x) => !['product_off', 'serials_not_tracked', 'unsettled'].includes(x.code)).map((x) => (
        <RowProblem key={`${x.line}:${x.field}:${x.code}`} p={x} row={rows.find((r) => r.line === x.line)} {...ask} />
      ))}
      {p.match && <button type="button" className="link-btn" onClick={() => choose(p.text, { ask: true })}>Wrong product?</button>}
    </div>
  );
}
