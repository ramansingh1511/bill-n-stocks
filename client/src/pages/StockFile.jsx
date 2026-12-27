import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, get, newClientKey } from '../api.js';
import { go } from '../App.jsx';
import { BackButton, ErrorBox, Segmented, money, plural, qty, todayIso } from '../ui.jsx';
import { GST_RATES_BP, formatRate, parseRupees, withGst } from '../../../shared/gst.js';
import { printDate } from '../../../shared/dates.js';
import { EMPTY_SHEET, IMPORT_LIMITS, UNITS, decodeFile, fileErrorWords, keyOf, readRows, rowsKey } from '../../../shared/importCsv.js';

// Add stock from a file (plan step 2). The file is read here and checked by the server after every change; nothing is
// saved before the owner presses Save stock. Save stock sends one exact import, kept on this device with its key before
// it goes: while it waits for an answer the page is locked, and pressing again sends exactly the same import, so it is
// never saved twice. Only a definite answer ends the wait, and an answer only ever touches its own import.

export const KEEP_PREFIX = 'stock-file-';
const keepKey = (me) => `${KEEP_PREFIX}${me.shop?.id || me.shop?.code || ''}-${me.user?.id || ''}`;
const ANSWER_MS = 60_000; // a save with no answer after a minute is treated as "no answer came"

function load(me) { try { return JSON.parse(window.sessionStorage.getItem(keepKey(me)) || 'null'); } catch { return null; } }
function keep(me, w) { try { if (w) window.sessionStorage.setItem(keepKey(me), JSON.stringify(w)); else window.sessionStorage.removeItem(keepKey(me)); } catch { /* storage blocked */ } }

/** POST with a time limit. Answers { ok, status, body } for every answer from the server, and throws only when none came. */
async function send(path, body, ms = ANSWER_MS) {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), ms) : null;
  try {
    const res = await fetch(`api${path}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl?.signal });
    const json = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, body: json };
  } finally { if (timer) clearTimeout(timer); }
}

const empty = () => ({ rows: [], ignored: [], rowsKey: '', name: '', bill: null, choices: {}, newProducts: {}, seen: [], switchOn: [], mode: '', pending: null });

export default function StockFile({ ctx }) {
  const me = ctx.me;
  const [w, setW] = useState(() => load(me) || empty());
  const [check, setCheck] = useState(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(null);
  const [fileError, setFileError] = useState('');
  const [paste, setPaste] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notSame, setNotSame] = useState(false);
  const [open, setOpen] = useState({}); // product text → "See and change" open
  const [all, setAll] = useState(null);
  const round = useRef(0);
  const fileInput = useRef(null);
  const waiting = Boolean(w.pending);
  const finalDefault = Boolean(me.flags?.final_price_billing);
  const mode = w.mode || (finalDefault ? 'final' : 'extra');
  const canAddProducts = Boolean(me.flags?.product_listing);

  useEffect(() => { if (w.rows.length) keep(me, w); }, [w]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { get('/products?all=1').then((r) => setAll(r.products)).catch(() => setAll([])); }, []);

  const body = (x = w) => ({
    rowsKey: x.rowsKey, rows: x.rows, ...(x.bill ? { bill: x.bill } : {}),
    choices: Object.entries(x.choices).map(([text, c]) => ({ text, ...c })),
    newProducts: Object.entries(x.newProducts).filter(([text]) => x.choices[text]?.new).map(([text, n]) => ({ text, ...n, priceIncludesTax: (x.mode || (finalDefault ? 'final' : 'extra')) === 'final' })),
    switchOn: x.switchOn, seen: x.seen,
  });

  // Checked again after every change; an older, slower answer never replaces a newer one.
  useEffect(() => {
    if (!w.rows.length || waiting) return undefined;
    const mine = ++round.current;
    setChecking(true);
    const t = setTimeout(async () => {
      try {
        const r = await send('/stock/imports/check', body());
        if (mine !== round.current) return;
        if (r.ok) { setCheck(r.body); setError(null); } else setError(new ApiError(r.status, r.body));
      } catch {
        if (mine === round.current) setError({ message: 'No connection to the server, so the file could not be checked. Check the internet; it is checked again when you change something.' });
      } finally { if (mine === round.current) setChecking(false); }
    }, 250);
    return () => clearTimeout(t);
  }, [JSON.stringify(body()), waiting]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start(text, name) {
    setFileError(''); setError(null); setCheck(null);
    const r = readRows(text);
    if (r.error) { setFileError(fileErrorWords(r)); return; }
    const k = await rowsKey(r.rows);
    setW({ ...empty(), rows: r.rows.map((x) => ({ ...x })), ignored: r.ignored, rowsKey: k, name });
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

  const change = (fn) => { if (!waiting) setW((x) => fn({ ...x })); };
  // A product name typed once is used on every row that had the same name.
  const renameProduct = (from, to) => change((x) => ({ ...x, rows: x.rows.map((r) => (r.product === from ? { ...r, product: to } : r)) }));
  const setRow = (line, patch) => change((x) => ({ ...x, rows: x.rows.map((r) => (r.line === line ? { ...r, ...patch } : r)) }));
  const choose = (text, c) => change((x) => ({ ...x, choices: { ...x.choices, [text]: c } }));
  const setNew = (text, patch) => change((x) => ({ ...x, newProducts: { ...x.newProducts, [text]: { ...x.newProducts[text], ...patch } } }));
  const chooseDesign = (text, designText, d) => change((x) => {
    const c = x.choices[text] || {};
    if (!c.productId) { const p = check?.products.find((y) => y.text === text); if (p?.match) c.productId = p.match.productId; }
    const designs = (c.designs || []).filter((y) => y.text.toLowerCase() !== designText.toLowerCase());
    return { ...x, choices: { ...x.choices, [text]: { ...c, designs: [...designs, { text: designText, ...d }] } } };
  });

  async function startOver() {
    if (waiting) return;
    keep(me, null); setW(empty()); setCheck(null); setError(null); setFileError('');
  }

  async function save() {
    setError(null);
    let pending = w.pending;
    if (!pending) {
      if (!check || checking) { setError({ message: 'Still checking the file. Press Save stock again in a moment.' }); return; }
      const needs = (check.needs || 0) + check.problems.length;
      if (needs) {
        setError({ message: `${plural(needs, 'thing needs', 'things need')} you before saving.` });
        window.document.querySelector('.needs-you')?.scrollIntoView?.({ block: 'start' });
        return;
      }
      if (check.repeats.file.length) { setError({ message: 'This file is already saved. Nothing was added.' }); return; }
      // The exact import, with its key and a waiting mark, is kept on this device before it is sent.
      pending = { ...body(), requestKey: newClientKey() };
      const next = { ...w, pending };
      keep(me, next); setW(next);
    }
    setBusy(true);
    let r;
    try { r = await send('/stock/imports', pending); } catch {
      setBusy(false);
      setError({ message: 'No answer came, so it is not known yet whether the stock was saved. Press Save stock again: the same stock is sent, and it is never saved twice.' });
      return;
    }
    setBusy(false);
    // The answer belongs to this import only: whatever the page shows now, it touches nothing else.
    const answered = (x) => (x.pending?.requestKey === pending.requestKey ? { ...x, pending: null } : x);
    if (r.ok) {
      keep(me, null);
      window.sessionStorage.setItem('stock-flash', `Saved. ${r.body.summary}`);
      go('stock');
      return;
    }
    if (r.status >= 500 || r.status === 429 || r.status === 0) {
      setError({ message: r.status === 429 ? (r.body?.error?.message || 'Too many saves. Wait a few minutes, then press Save stock again.') : 'The server could not save it just now. Press Save stock again: the same stock is sent, and it is never saved twice.' });
      return;
    }
    // A definite answer: nothing was saved. The page opens again for changes.
    setW((x) => { const n = answered(x); keep(me, n); return n; });
    setError(new ApiError(r.status, r.body));
    if (r.body?.error?.code === 'import_problems' || ['duplicate_rows', 'duplicate_bill', 'name_taken', 'serial_taken'].includes(r.body?.error?.code)) round.current += 1;
  }

  // ---- what the page shows ----------------------------------------------------------------------------------------
  if (!w.rows.length) {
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
            <p className="small"><a href={`data:text/csv;charset=utf-8,${encodeURIComponent(EMPTY_SHEET)}`} download="stock-headings.csv">Get an empty sheet with the headings</a></p>
            {paste !== null && (
              <div className="field">
                <label htmlFor="paste-rows">Rows, with the headings first</label>
                <textarea id="paste-rows" rows={8} value={paste} onChange={(e) => setPaste(e.target.value)} />
                <button type="button" className="btn" onClick={() => start(paste, 'Pasted rows')} disabled={!paste.trim()}>Check rows</button>
              </div>
            )}
            {fileError && <div className="error" role="alert">{fileError}{/Missing: Product/.test(fileError) && <> <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(EMPTY_SHEET)}`} download="stock-headings.csv">Get an empty sheet</a></>}</div>}
          </section>
        )}
      </div>
    );
  }

  const t = check?.totals;
  const problems = check?.problems || [];
  const byProduct = (text) => problems.filter((p) => p.product === text);
  const rowProblems = problems.filter((p) => !p.product);
  const products = check?.products || [];
  const unsettled = products.filter((p) => (!p.match && !p.isNew) || byProduct(p.text).length || p.designs.some((d) => !d.designId && !d.isNew));
  const fresh = products.filter((p) => p.isNew && !unsettled.includes(p));
  const ready = products.filter((p) => p.match && !unsettled.includes(p));
  const leftOut = w.rows.filter((r) => r.out).length;
  const left = w.rows.filter((r) => !r.out);
  const bill = w.bill || check?.bill || { supplier: '', billNo: '', billDate: '' };
  const setBill = (patch) => change((x) => ({ ...x, bill: { ...(x.bill || check?.bill || { supplier: '', billNo: '', billDate: '' }), ...patch } }));
  const needCount = (check?.needs || 0) + problems.length;
  const rowsOf = (text) => w.rows.filter((r) => keyOf(r.product) === keyOf(text));

  return (
    <div className="page">
      <div className="head">
        <div><BackButton fallback="stock" /><h1>Check before saving</h1><div className="muted">{w.name} · Nothing is saved yet.</div></div>
        <div className="actions"><button type="button" className="btn" onClick={startOver} disabled={waiting}>Choose another file</button></div>
      </div>
      {w.ignored?.length > 0 && <p className="small muted">Not used: {w.ignored.join(', ')}.</p>}
      <fieldset disabled={waiting} className="plain">
        <div className="row">
          <div className="grow2">
            <section className="card">
              <h2>{t ? `${plural(t.pieces, 'piece')} · ${plural(t.products, 'product')}` : 'Checking…'}</h2>
              {leftOut > 0 && <p>{left.length} of {w.rows.length} rows. {leftOut} left out: add {leftOut === 1 ? 'it' : 'them'} later with Add stock received.</p>}
              {t && <p><b>{money(t.costPaise)}</b> before GST</p>}
              <p className="small">Same as the paper? <button type="button" className="link-btn" onClick={() => setNotSame(!notSame)}>Not the same?</button></p>
              {notSame && <ul className="small">
                <li>Fewer pieces than the paper: a row is missing. Save these, then type the rest in Add stock received with the same bill number.</li>
                <li>Same pieces, other money: a cost was read wrong. Open each product and compare it with the paper.</li>
                <li>This total is before GST. Compare it with the paper's amount before GST.</li>
              </ul>}
            </section>

            {check && <Repeats check={check} seen={w.seen} onYes={(ids) => change((x) => ({ ...x, seen: [...new Set([...x.seen, ...ids])] }))} onNo={startOver} />}

            <section className="card">
              <h2>The supplier's bill</h2>
              <div className="grid2">
                <label className="field"><span>Supplier</span><input aria-label="Supplier" value={bill.supplier} onChange={(e) => setBill({ supplier: e.target.value })} /></label>
                <label className="field"><span>Bill no.</span><input aria-label="Bill no." value={bill.billNo} onChange={(e) => setBill({ billNo: e.target.value })} /></label>
                <label className="field"><span>Bill date</span><input aria-label="Bill date" type="date" max={todayIso()} value={/^\d{4}-\d{2}-\d{2}$/.test(bill.billDate) ? bill.billDate : ''} onChange={(e) => setBill({ billDate: e.target.value })} /></label>
              </div>
              {bill.billDate && /^\d{4}-\d{2}-\d{2}$/.test(bill.billDate) && <p className="small muted">{printDate(bill.billDate)}</p>}
              <p className="small muted">Stock you already had, with no bill? Leave these empty.</p>
            </section>

            {(unsettled.length > 0 || rowProblems.length > 0) && (
              <section className="card needs-you">
                <h2>Needs you ({unsettled.length + rowProblems.length})</h2>
                {rowProblems.map((p, i) => <RowProblem key={`${p.line}-${p.code}-${i}`} p={p} row={w.rows.find((r) => r.line === p.line)} setRow={setRow} setBill={setBill} renameProduct={renameProduct} />)}
                {unsettled.map((p) => (
                  <ProductCard key={p.text} p={p} problems={byProduct(p.text)} rows={rowsOf(p.text)} all={all} choose={choose} chooseDesign={chooseDesign}
                    setRow={setRow} switchOn={(id) => change((x) => ({ ...x, switchOn: [...new Set([...x.switchOn, id])] }))}
                    details={w.newProducts[p.text]} setNew={setNew} mode={mode} canAddProducts={canAddProducts} />
                ))}
              </section>
            )}
          </div>
          <div className="grow2">
            {fresh.length > 0 && (
              <section className="card">
                <h2>New products ({fresh.length})</h2>
                {!canAddProducts && <p className="error">Adding products is switched off. Turn on Product listing in Settings.</p>}
                <div className="field"><span>Sale prices are</span>
                  <Segmented label="Sale prices are" value={mode} onChange={(v) => change((x) => ({ ...x, mode: v }))} options={[['final', 'Final price'], ['extra', 'GST extra']]} />
                </div>
                {fresh.map((p) => <ProductCard key={p.text} p={p} problems={[]} rows={rowsOf(p.text)} all={all} choose={choose} chooseDesign={chooseDesign} setRow={setRow}
                  details={w.newProducts[p.text]} setNew={setNew} mode={mode} canAddProducts={canAddProducts} />)}
              </section>
            )}
            {ready.length > 0 && (
              <section className="card">
                <h2>Ready ({ready.length})</h2>
                {ready.map((p) => (
                  <div key={p.text} className="import-ready">
                    <b>✓ {p.match.name}</b> · {plural(p.pieces, 'piece')}
                    {p.match.how === 'chosen' || p.match.how === 'remembered' ? <span className="small muted"> (from "{p.text}")</span> : null}
                    <div className="small muted">will be {qty(p.match.stockMilli + Math.round(p.pieces * 1000))} in stock</div>
                    {p.designs.some((d) => d.isNew) && <div className="small">New designs: {p.designs.filter((d) => d.isNew).map((d) => d.text || 'Default').join(', ')}</div>}
                    {p.warnings.map((x) => <div key={x.code} className="small warn">{x.message}</div>)}
                    <button type="button" className="link-btn" onClick={() => setOpen({ ...open, [p.text]: !open[p.text] })}>{open[p.text] ? 'Hide' : 'See and change'}</button>
                    {open[p.text] && <>
                      <button type="button" className="link-btn" onClick={() => choose(p.text, { ask: true })}>Wrong product?</button>
                      <RowsTable rows={rowsOf(p.text)} setRow={setRow} />
                    </>}
                  </div>
                ))}
              </section>
            )}
            {(check?.warnings || []).length > 0 && <section className="card">{check.warnings.map((x, i) => <p key={i} className="small warn">{x.message}</p>)}</section>}
          </div>
        </div>
      </fieldset>
      <div className="save-bar card">
        <div>{t ? plural(t.pieces, 'piece') : ''}{checking && !waiting ? ' · Checking…' : ''}
          <div className="small">{waiting ? 'Waiting for an answer. The stock on this page is kept as it was sent.'
            : needCount ? `${plural(needCount, 'thing needs', 'things need')} you`
              : t ? `Adds ${[t.newProducts ? plural(t.newProducts, 'product') : '', t.newDesigns ? plural(t.newDesigns, 'design') : ''].filter(Boolean).join(', ') || 'stock only'}` : ''}</div>
        </div>
        <button type="button" className="btn primary" onClick={save} disabled={busy}>{busy ? `Saving ${t ? plural(t.pieces, 'piece') : ''}… Keep this page open.` : waiting ? 'Save stock again' : 'Save stock'}</button>
      </div>
      <ErrorBox error={error} />
    </div>
  );
}

function Repeats({ check, seen, onYes, onNo }) {
  const r = check.repeats;
  if (r.file.length) {
    return <section className="card error" role="alert"><b>This file is already saved.</b> {r.file[0].words} Nothing was added now. A new delivery with the same goods? Type its own bill number or date above. Took it off with Correct stock? Type it again in Add stock received.</section>;
  }
  const ask = [['rows', 'The same rows were saved before', 'Yes, a new delivery'], ['bill', 'This bill is already saved', 'Yes, another part']]
    .map(([k, head, yes]) => [r[k].filter((x) => !seen.includes(x.id)), head, yes]).filter(([list]) => list.length);
  if (!ask.length) return null;
  const [list, head, yes] = ask[0];
  return (
    <section className="card warn-box" role="alert">
      <b>{head}.</b> {list.map((x) => <div key={x.id} className="small">{x.words}</div>)}
      <p>{yes === 'Yes, a new delivery' ? 'Is this a new delivery?' : 'Is this another part of that bill?'}</p>
      <div className="actions"><button type="button" className="btn" onClick={() => onYes(list.map((x) => x.id))}>{yes}</button><button type="button" className="btn" onClick={onNo}>No, don't add it</button></div>
    </section>
  );
}

function RowProblem({ p, row, setRow, setBill, renameProduct }) {
  const [v, setV] = useState('');
  const billField = ['supplier', 'billNo', 'billDate'].includes(p.field);
  return (
    <div className="import-problem">
      <div>{p.message}</div>
      {p.field && (row || billField) && p.code !== 'two_bills' && p.code !== 'bill_details' && (
        <div className="actions">
          <input aria-label={`Row ${p.line} ${p.field}`} value={v} onChange={(e) => setV(e.target.value)} placeholder="Type it" />
          <button type="button" className="btn" disabled={!v.trim()} onClick={() => (billField ? setBill({ [p.field]: v.trim() }) : p.field === 'product' && row ? renameProduct(row.product, v.trim()) : setRow(p.line, { [p.field]: v.trim() }))}>Use this</button>
          {p.code === 'serial_is_one_piece' && <button type="button" className="btn" onClick={() => setRow(p.line, { qty: '1' })}>Use 1</button>}
          {row && <button type="button" className="btn" onClick={() => setRow(p.line, { out: true })}>Leave this out</button>}
        </div>
      )}
      {p.code === 'two_bills' && row && <div className="actions"><button type="button" className="btn" onClick={() => setRow(p.line, { out: true })}>Leave row {p.line} out</button></div>}
    </div>
  );
}

function RowsTable({ rows, setRow }) {
  return (
    <div className="scroll-x">
      <table className="small">
        <thead><tr><th>Row</th><th>Design</th><th>Serial no</th><th>Qty</th><th>Cost</th><th /></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.line} className={r.out ? 'muted' : ''}>
            <td>{r.line}</td>
            <td><input aria-label={`Row ${r.line} design`} value={r.design || ''} disabled={r.out} onChange={(e) => setRow(r.line, { design: e.target.value })} /></td>
            <td><input aria-label={`Row ${r.line} serial`} value={r.serial || ''} disabled={r.out} onChange={(e) => setRow(r.line, { serial: e.target.value })} /></td>
            <td><input aria-label={`Row ${r.line} qty`} value={r.qty || ''} disabled={r.out} inputMode="decimal" onChange={(e) => setRow(r.line, { qty: e.target.value })} /></td>
            <td><input aria-label={`Row ${r.line} cost`} value={r.cost || ''} disabled={r.out} inputMode="decimal" onChange={(e) => setRow(r.line, { cost: e.target.value })} /></td>
            <td><button type="button" className="link-btn" onClick={() => setRow(r.line, { out: !r.out })}>{r.out ? 'Put back' : 'Leave this out'}</button></td>
          </tr>))}</tbody>
      </table>
    </div>
  );
}

function ProductCard({ p, problems, rows, all, choose, chooseDesign, setRow, switchOn, details, setNew, mode, canAddProducts }) {
  const [find, setFind] = useState(false);
  const d = { name: p.text, price: p.fromFile.salePrice, gstRateBp: p.fromFile.gstRateBp ?? '', unit: p.fromFile.unit || 'No.', hsn: p.fromFile.hsn, trackSerials: p.hasSerials, ...details };
  // A new product's details from the file are written in once, so the server checks what the screen shows.
  useEffect(() => { if (p.isNew && !details) setNew(p.text, d); }, [p.isNew, details]); // eslint-disable-line react-hooks/exhaustive-deps
  const label = `"${p.text}" · ${plural(p.pieces, 'piece')}`;
  if (p.isNew) {
    const paise = parseRupees(d.price);
    return (
      <div className="import-card">
        <div className="small muted">+ New product · {plural(p.pieces, 'piece')}</div>
        <label className="field"><span>Name</span><input aria-label={`New product name for ${p.text}`} value={d.name} onChange={(e) => setNew(p.text, { name: e.target.value })} /></label>
        <div className="grid2">
          <label className="field"><span>Sale price</span><input aria-label={`Sale price of ${p.text}`} inputMode="decimal" value={d.price} onChange={(e) => setNew(p.text, { price: e.target.value })} /></label>
          <label className="field"><span>GST rate</span><select aria-label={`GST rate of ${p.text}`} value={d.gstRateBp} onChange={(e) => setNew(p.text, { gstRateBp: e.target.value === '' ? '' : Number(e.target.value) })}>
            <option value="">Pick</option>{GST_RATES_BP.map((bp) => <option key={bp} value={bp}>{formatRate(bp)}</option>)}</select></label>
          <label className="field"><span>Unit</span><select aria-label={`Unit of ${p.text}`} value={d.unit} onChange={(e) => setNew(p.text, { unit: e.target.value })}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select></label>
          <label className="field"><span>HSN</span><input aria-label={`HSN of ${p.text}`} inputMode="numeric" value={d.hsn} onChange={(e) => setNew(p.text, { hsn: e.target.value })} /></label>
        </div>
        {paise != null && d.gstRateBp !== '' && <div className="small">Customer pays {money(mode === 'final' ? paise : withGst(paise, Number(d.gstRateBp)))} for each {d.unit}.</div>}
        <label className="check"><input type="checkbox" checked={d.trackSerials} onChange={(e) => {
          if (!e.target.checked && p.hasSerials) for (const r of rows) if (r.serial) setRow(r.line, { serial: '', qty: '1' });
          setNew(p.text, { trackSerials: e.target.checked });
        }} /> Each piece has a serial number</label>
        {!d.trackSerials && p.hasSerials && <div className="small warn">{plural(p.pieces, 'piece')} will be counted. Their serial numbers are not kept.</div>}
        {problems.map((x, i) => <div key={i} className="small error">{x.message}</div>)}
        {!canAddProducts && <div className="small error">Adding products is switched off. Turn on Product listing in Settings.</div>}
        <button type="button" className="link-btn" onClick={() => choose(p.text, { ask: true })}>I already have this</button>
      </div>
    );
  }
  const off = problems.find((x) => x.code === 'product_off');
  const counted = problems.find((x) => x.code === 'serials_not_tracked');
  return (
    <div className="import-card">
      <div><b>{label}</b>{p.match && <> → {p.match.name}</>}</div>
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
        <div key={d.text}>
          <p>Which design is "{d.text || 'no design'}"?</p>
          <div className="actions">
            {d.near.map((n) => <button key={n.designId} type="button" className="btn" onClick={() => chooseDesign(p.text, d.text, { designId: n.designId })}>{n.design || 'Default'}</button>)}
            <button type="button" className="btn" onClick={() => chooseDesign(p.text, d.text, { new: true })}>New design</button>
          </div>
        </div>
      ))}
      {off && <div><div>{off.message}</div><div className="actions"><button type="button" className="btn" onClick={() => switchOn(p.match.productId)}>Switch it on and add the stock</button><button type="button" className="btn" onClick={() => choose(p.text, { ask: true })}>Find another</button></div></div>}
      {counted && <div><div>{counted.message}</div><div className="actions"><button type="button" className="btn" onClick={() => { for (const r of rows) if (r.serial) setRow(r.line, { serial: '', qty: '1' }); }}>Add {plural(p.pieces, 'piece')} by count</button></div></div>}
      {problems.filter((x) => !['product_off', 'serials_not_tracked', 'unsettled'].includes(x.code)).map((x, i) => (
        <RowProblem key={i} p={x} row={rows.find((r) => r.line === x.line)} setRow={setRow} setBill={() => {}} renameProduct={() => {}} />
      ))}
      {p.match && <button type="button" className="link-btn" onClick={() => choose(p.text, { ask: true })}>Wrong product?</button>}
    </div>
  );
}
