import { useCallback, useEffect, useRef, useState } from 'react';
import { formatPaise, formatQty } from '../../shared/gst.js';

export const money = (p) => `₹${formatPaise(p)}`;
export const qty = formatQty;

/** Loads data, again when `deps` change, and every `pollMs` while the page is visible (other devices' changes). */
export function useLoad(fn, deps = [], { pollMs = 0 } = {}) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const alive = useRef(true);
  const run = useCallback(async (quiet = false) => {
    if (!quiet) setState((s) => ({ ...s, loading: true }));
    try {
      const data = await fn();
      if (alive.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (alive.current) setState((s) => ({ data: quiet ? s.data : null, error, loading: false }));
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

export function ErrorBox({ error }) {
  if (!error) return null;
  return <div className="error" role="alert">{error.message}</div>;
}

export function Field({ label, error, hint, children, id }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error ? <div className="field-error">{error}</div> : hint ? <div className="hint">{hint}</div> : null}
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

export const BookTag = ({ book }) => <span className={`tag ${book === 'gst' ? 'tag-gst' : 'tag-ng'}`}>{book === 'gst' ? 'GST' : 'Non-GST'}</span>;

export function StatusTag({ status }) {
  return <span className={`tag ${status === 'cancelled' ? 'tag-bad' : 'tag-ok'}`}>{status === 'cancelled' ? 'Cancelled' : 'Saved'}</span>;
}

/** A small form state helper: values, per-field errors from the server, and a busy flag. */
export function useForm(initial) {
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setValues((v) => ({ ...v, [k]: e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e }));
  async function submit(fn) {
    setBusy(true); setError(null); setErrors({});
    try { return await fn(values); } catch (e) { setError(e); setErrors(e.fields || {}); return undefined; } finally { setBusy(false); }
  }
  return { values, setValues, set, errors, error, busy, submit, setError };
}

export const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
export const monthStart = () => `${todayIso().slice(0, 8)}01`;
export const when = (ms) => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
