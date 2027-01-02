// One pop-up for every step that is hard to undo, locks someone out or throws away unsaved work.
// `useConfirm()` gives `confirm({ title, body, confirmLabel, cancelLabel, also, danger, input })`, which resolves to true or false
// (with `also: { label, value }`, a third button that resolves to its value)
// (or, with `input`, to the typed value or null). Cancel is focused first and Escape cancels, so the safe answer is
// always the easy one. Everyday steps (saving a bill, adding a product) never use it.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

const Ctx = createContext(null);
let current = null; // the provider's confirm, for code outside React (the page guard below)

export function DialogProvider({ children }) {
  const [ask, setAsk] = useState(null);
  const confirm = useCallback((opts) => new Promise((resolve) => setAsk({ ...opts, resolve })), []);
  current = confirm;
  const close = (answer) => { const a = ask; setAsk(null); a?.resolve(answer); };
  return (
    <Ctx.Provider value={confirm}>
      {children}
      {ask && <Dialog ask={ask} onAnswer={close} />}
    </Ctx.Provider>
  );
}

export const useConfirm = () => useContext(Ctx);

function Dialog({ ask, onAnswer }) {
  const box = useRef(null);
  const cancelBtn = useRef(null);
  const inputRef = useRef(null);
  const [value, setValue] = useState(ask.input?.value ?? '');
  // input.choices: [[value, label]], a pick shown with the input (like Cash, UPI, Bank); the answer is then { text, choice }.
  const [choice, setChoice] = useState(ask.input?.choices?.[0]?.[0] ?? '');
  const [error, setError] = useState('');
  useEffect(() => {
    const before = document.activeElement;
    (inputRef.current || cancelBtn.current)?.focus();
    return () => before?.focus?.();
  }, []);
  const yes = () => {
    if (ask.input) {
      const msg = ask.input.check ? ask.input.check(value) : null;
      if (msg) { setError(msg); inputRef.current?.focus(); return; }
      onAnswer(ask.input.choices ? { text: value, choice } : value);
    } else onAnswer(true);
  };
  const no = () => onAnswer(ask.input ? null : false);
  const onKeyDown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); no(); return; }
    if (e.key === 'Tab') { // keep the focus inside the pop-up
      const items = [...box.current.querySelectorAll('button, input')];
      const i = items.indexOf(document.activeElement);
      const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i === items.length - 1 ? 0 : i + 1);
      e.preventDefault(); items[next]?.focus();
    }
  };
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) no(); }}>
      <div className="modal" ref={box} role="alertdialog" aria-modal="true" aria-labelledby="modal-title" aria-describedby="modal-body" onKeyDown={onKeyDown}>
        <h2 id="modal-title">{ask.title}</h2>
        <div id="modal-body" className="modal-body">{ask.body}</div>
        {ask.input && (
          <form onSubmit={(e) => { e.preventDefault(); yes(); }} noValidate>
            <label htmlFor="modal-input">{ask.input.label}</label>
            <input id="modal-input" ref={inputRef} type={ask.input.type || 'text'} autoComplete="new-password" value={value}
              onChange={(e) => { setValue(e.target.value); setError(''); }} aria-invalid={Boolean(error)} />
            {error && <div className="field-error" role="alert">{error}</div>}
            {ask.input.hint && <div className="hint">{ask.input.hint}</div>}
            {ask.input.choices && (
              <fieldset className="plain modal-choices"><legend className="small">{ask.input.choiceLabel || 'How'}</legend>
                {ask.input.choices.map(([v, l]) => <label key={v} className="check"><input type="radio" name="modal-choice" checked={choice === v} onChange={() => setChoice(v)} /> {l}</label>)}
              </fieldset>
            )}
          </form>
        )}
        <div className="modal-actions">
          <button type="button" className="btn" ref={cancelBtn} onClick={no}>{ask.cancelLabel || 'Cancel'}</button>
          {ask.also && <button type="button" className="btn" onClick={() => onAnswer(ask.also.value)}>{ask.also.label}</button>}
          <button type="button" className={`btn ${ask.danger ? 'danger' : 'primary'}`} onClick={yes}>{ask.confirmLabel || 'OK'}</button>
        </div>
      </div>
    </div>
  );
}

// ---- Leaving a page with unsaved work ------------------------------------------------------------------------
// Each form with unsaved work registers here; leaving the page asks once for all of them.
const guards = new Map();
let nextId = 0;
const onUnload = (e) => { if (guards.size) { e.preventDefault(); e.returnValue = ''; } };

/**
 * While `dirty`, moving to another page asks first, and closing the tab gets the browser's own warning.
 * kept: the page keeps its work itself when left (New bill keeps the bill on this device), so moving to another page
 * doesn't ask; only closing the tab warns.
 */
export function useLeaveGuard(dirty, message, { kept = false } = {}) {
  const id = useRef(null);
  if (id.current === null) id.current = ++nextId;
  useEffect(() => {
    if (dirty) guards.set(id.current, { message, kept }); else guards.delete(id.current);
    if (guards.size) window.addEventListener('beforeunload', onUnload); else window.removeEventListener('beforeunload', onUnload);
  }, [dirty, message, kept]);
  useEffect(() => () => { guards.delete(id.current); if (!guards.size) window.removeEventListener('beforeunload', onUnload); }, []);
}

export const guardActive = () => [...guards.values()].some((g) => !g.kept);
/** Any unsaved work on the page, also work the page keeps by itself. */
export const anyUnsaved = () => guards.size > 0;

/** After a save, before moving on: nothing on the page is unsaved any more. */
export const clearLeaveGuard = () => { guards.clear(); window.removeEventListener('beforeunload', onUnload); };

/** Asks before leaving when the page has unsaved work. Resolves true when it is fine to go. */
export async function okToLeave() {
  if (!guardActive() || !current) return true;
  const messages = [...new Set([...guards.values()].filter((g) => !g.kept).map((g) => g.message))];
  const ok = await current({
    title: 'Leave without saving?',
    body: messages.length === 1 ? messages[0] : messages.join(' '),
    confirmLabel: 'Leave and discard', cancelLabel: 'Stay on this page', danger: true,
  });
  if (ok) { for (const [k, g] of guards) if (!g.kept) guards.delete(k); if (!guards.size) window.removeEventListener('beforeunload', onUnload); }
  return ok;
}
