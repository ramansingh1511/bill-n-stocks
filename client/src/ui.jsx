import { useCallback, useEffect, useRef, useState } from 'react';
import { formatPaise, formatQty } from '../../shared/gst.js';

export const money = (p) => `₹${formatPaise(p)}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "1 Dec" for 2026-12-01; "today" for today. */
export const dayWord = (iso) => (iso === todayIso() ? 'today' : `on ${Number(iso.slice(8))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`);
/** Credit: money paid without a bill named, shown beside Paid now as a line to read (never a question). */
export const PaidAhead = ({ list }) => (list?.length ? <div className="paid-ahead small" role="note">{list.map((x, i) => <p key={i}>{money(x.amountPaise)} was paid {dayWord(x.day)}. If it was for this bill, don't count it again.</p>)}</div> : null);
export const qty = formatQty;

/** Loads data, again when `deps` change, and every `pollMs` while the page is visible (other devices' changes). */
export function useLoad(fn, deps = [], { pollMs = 0 } = {}) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const alive = useRef(true);
  const latest = useRef(0); // an older answer that arrives late never replaces a newer one (a fast-typed search)
  const run = useCallback(async (quiet = false) => {
    const mine = ++latest.current;
    if (!quiet) setState((s) => ({ ...s, loading: true }));
    try {
      const data = await fn();
      if (alive.current && mine === latest.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (alive.current && mine === latest.current) setState((s) => ({ data: quiet ? s.data : null, error, loading: false }));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    alive.current = true;
    run();
    let timer;
    const tick = () => { if (document.visibilityState === 'visible') run(true); };
    if (pollMs) timer = setInterval(tick, pollMs);
    const onVis = () => { if (pollMs && document.visibilityState === 'visible') run(true); };
    document.addEventListener('visibilitychange', onVis);
    return () => { alive.current = false; clearInterval(timer); document.removeEventListener('visibilitychange', onVis); };
  }, [run, pollMs]);
  return { ...state, reload: () => run(true) };
}

/** The error from a save. With `showFields`, each field's message is listed too, for forms without labelled fields. */
export function ErrorBox({ error, showFields = false }) {
  const ref = useRef(null);
  // A message the person can't see looks like a button that did nothing, above all on a phone: bring it into view.
  useEffect(() => { if (error) ref.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }); }, [error]);
  if (!error) return null;
  const fields = showFields && error.fields ? Object.values(error.fields) : [];
  return (
    <div className="error" role="alert" ref={ref}>
      {fields.length ? fields.map((m) => <div key={m}>{m}</div>) : error.message}
    </div>
  );
}

export function Field({ label, error, hint, children, id }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error && <div className="field-error" id={id ? `${id}-error` : undefined} role="alert">{error}</div>}
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

export function Toggle({ on, onChange, label, disabled }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className={`switch ${on ? 'on' : ''}`} disabled={disabled} onClick={() => onChange(!on)}>
      <span />
    </button>
  );
}

export function Segmented({ value, options, onChange, label }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([v, text, cls]) => (
        <button key={v} type="button" aria-pressed={value === v} className={value === v ? `active ${cls || ''}` : ''} onClick={() => onChange(v)}>{text}</button>
      ))}
    </div>
  );
}

export const BookTag = ({ book }) => <span className={`tag ${book === 'gst' ? 'tag-gst' : 'tag-ng'}`}>{book === 'gst' ? 'With GSTIN' : 'Without GSTIN'}</span>;

export function StatusTag({ status }) {
  return <span className={`tag ${status === 'cancelled' ? 'tag-bad' : 'tag-ok'}`}>{status === 'cancelled' ? 'Cancelled' : 'Saved'}</span>;
}

/** A small form state helper: values, per-field errors from the server, and a busy flag. */
/**
 * Form state. `checks` maps a field to the same check the server runs (from shared/validate.js), so a field can be
 * checked when it is left (`blur`) and its message cleared or updated as soon as it is edited, instead of waiting
 * for Save. The server still checks everything again.
 */
export function useForm(initial, checks = {}, { onConflict } = {}) {
  const [values, setValuesRaw] = useState(initial);
  const [baseline, setBaseline] = useState(initial);
  // setValues starts afresh (after a save, or to clear the form): nothing is unsaved then.
  const setValues = (v) => { setValuesRaw(v); setBaseline(v); };
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false); // a second press before the page redraws must not send the form again
  const recheck = (k, value) => setErrors((old) => {
    if (!(k in old) || !old[k]) return old;
    const next = { ...old };
    const msg = checks[k] ? checks[k](value) : null;
    if (msg) next[k] = msg; else delete next[k];
    return next;
  });
  const setValue = (k, value) => { setValuesRaw((v) => ({ ...v, [k]: value })); recheck(k, value); };
  const set = (k) => (e) => setValue(k, e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e);
  const blur = (k) => () => {
    if (!checks[k]) return;
    setValuesRaw((v) => {
      const msg = String(v[k] ?? '') === '' ? null : checks[k](v[k]);
      setErrors((old) => { const next = { ...old }; if (msg) next[k] = msg; else delete next[k]; return next; });
      return v;
    });
  };
  async function submit(fn) {
    if (running.current) return undefined;
    running.current = true;
    setBusy(true); setError(null); setErrors({});
    try { const r = await fn(values); setBaseline((b) => (b === baseline ? values : b)); return r; } catch (e) {
      // Someone else saved first: hand over their version so the form can show it, as the message says.
      if (e.code === 'changed' && e.extra?.current && onConflict) { onConflict(e.extra.current, e); return undefined; }
      setError(e); setErrors(e.fields || {}); return undefined;
    } finally { running.current = false; setBusy(false); }
  }
  const dirty = Object.keys(values).some((k) => String(values[k] ?? '') !== String(baseline[k] ?? ''));
  return { values, setValues, set, setValue, blur, errors, error, busy, submit, setError, dirty };
}

// The test pages set window.__today to the test server's own day; a real browser never has it.
export const todayIso = () => (typeof window !== 'undefined' && window.__today) || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
export const monthStart = () => `${todayIso().slice(0, 8)}01`;
export const when = (ms) => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/**
 * The title row of a side panel, with a Hide panel button that also answers the Escape key. "Hide" on purpose:
 * it only folds the panel away and is never confused with an action such as closing a shop.
 */
export function PanelHead({ title, onHide, children }) {
  const ref = useRef(null);
  // On a narrow screen the panel opens below the list: scroll to it so the tap visibly did something.
  useEffect(() => { if (window.innerWidth <= 860) ref.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) onHide(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onHide]);
  return (
    <div className="panel-head" ref={ref}>
      <h2>{title}{children}</h2>
      <button type="button" className="btn small" onClick={onHide} aria-label="Hide this panel" title="Hide this panel (Esc)">✕ Hide panel</button>
    </div>
  );
}

// In-app page moves, so Back can step back inside the app and never off it.
let moves = 0;
export const countMove = () => { moves += 1; };

/** Back to the page the person came from (or `fallback` when the page was opened directly). Unsaved work is asked about by the page guard. */
export function BackButton({ fallback = '', label = 'Back' }) {
  return (
    <button type="button" className="btn small back no-print" onClick={() => { if (moves > 0) window.history.back(); else window.location.hash = fallback; }}>
      ← {label}
    </button>
  );
}

/**
 * Labels every table cell with its column heading (data-label), so that on a phone each row can be shown as a small
 * card with "Heading: value" lines instead of a table wider than the screen. Printed bills are left alone.
 */
export function useStackedTables(root) {
  useEffect(() => {
    // The page's main area may not exist yet when this first runs (Loading…, Sign in), so watch the whole page:
    // tables that appear later still get their phone layout.
    const el = window.document.body;
    const label = () => {
      for (const table of el.querySelectorAll('table:not(.lines)')) {
        if (table.closest('.bill') || !table.closest('main')) continue;
        table.classList.add('stack');
        const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
        for (const tr of table.querySelectorAll('tbody tr')) {
          [...tr.children].forEach((td, i) => { if (heads[i] !== undefined && td.getAttribute('data-label') !== heads[i]) td.setAttribute('data-label', heads[i]); });
        }
      }
    };
    label();
    const obs = new window.MutationObserver(label);
    obs.observe(el, { childList: true, subtree: true });
    return () => obs.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
}

/** "1 bill", "2 bills". */
export const plural = (n, one, many = `${one}s`) => `${n} ${Number(n) === 1 ? one : many}`;

/**
 * For a box that starts with a value (a quantity of 1, a rate, "Cash customer"): tapping it selects the whole value,
 * so what is typed replaces it ("5", not "15" or "51"). The mouse-up right after a tap would undo the selection.
 */
export const selectOnTap = {
  onFocus: (e) => { e.target.select?.(); e.target.dataset.tapped = '1'; },
  onMouseUp: (e) => { if (e.target.dataset.tapped) { e.preventDefault(); delete e.target.dataset.tapped; } },
};

/** A "saved" message, brought into view each time it changes, so a save never looks like a press that did nothing. */
export function OkBox({ children, show = true, id }) {
  const ref = useRef(null);
  const key = show ? String(id ?? (typeof children === 'string' ? children : 'shown')) : '';
  useEffect(() => { if (show) ref.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!show) return null;
  return <div className="ok" role="status" ref={ref}>{children}</div>;
}
