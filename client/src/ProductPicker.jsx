// Find a product by typing, in place of scrolling a long drop-down. Words can come in any order and any capitals, and
// each word matches the start of a word in the product's name, design, code or HSN ("blu cha" finds "Atta Chakki,
// Blue Star"). If nothing matches, small typing slips are forgiven ("chaki" finds "Chakki"). A serial number typed in
// full finds the piece itself, where the page allows it. Works with the keyboard (arrows, Enter, Escape) and by tap.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { money } from './ui.jsx';
import { buildIndex, searchProducts } from './productSearch.js';

const SHOWN = 50; // rows listed at once; type more to narrow a longer list

/**
 * label: the box's name for screen readers and tests ("Line 1 product").
 * describe(p): { note, disabled, why, price } shown on each row (stock left and so on; price in place of the stored price).
 * findSerial(text): optional; resolves to { product, designId, unitId, serial } or null, for a serial typed in full.
 * onPick(productId, serialHit?): called with the picked product.
 * addHref: where to add a product when nothing matches (only for people allowed to).
 * onTyped(text | null): optional. When given, words typed but not picked stay in the box after leaving it (they are
 *   not quietly dropped or swapped for the product picked before), and the page hears of them so it can stop a save.
 * loading, loadError, onRetry: the product list is still loading, or failed to load (with a way to try again).
 */
export default function ProductPicker({ label, id, products, value, onPick, describe, findSerial, addHref, placeholder = 'Type to find a product',
  onTyped, unsettled = 'Pick a product from the list.', loading = false, loadError = null, onRetry }) {
  const listId = useId();
  const box = useRef(null);
  const [text, setText] = useState(null); // null: not typing, so the box shows the picked product
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [serialHit, setSerialHit] = useState(null);
  const [why, setWhy] = useState(''); // why the row just tapped can't be picked
  const [place, setPlace] = useState(null); // where the list opens: over the page, so no box around the lines cuts it off
  const index = useMemo(() => buildIndex(products), [products]);
  const picked = products.find((p) => p.id === value);
  const query = text ?? '';
  const all = useMemo(() => (open ? searchProducts(index, query) : []), [index, query, open]);
  const rows = all.slice(0, SHOWN);

  useEffect(() => { // a whole serial number typed: look for that piece
    setSerialHit(null);
    const t = query.trim();
    if (!findSerial || !open || t.length < 3 || !/\d/.test(t)) return undefined; // serials may have spaces, like "F 118 2GL-0252"
    let live = true;
    const timer = setTimeout(async () => { const hit = await findSerial(t).catch(() => null); if (live) setSerialHit(hit && !Array.isArray(hit) ? [hit] : hit?.length ? hit : null); }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [query, open, findSerial]);

  // A serial comes first only when the whole number matches; a match on its last digits comes after the products, so
  // Enter on a typed number like 2000 never takes a piece by its ending.
  const whole = (serialHit || []).filter((s) => s.serial.toLowerCase() === query.trim().toLowerCase());
  const ending = (serialHit || []).filter((s) => !whole.includes(s));
  const options = [...whole.map((s) => ({ serial: s })), ...rows.map((p) => ({ p })), ...ending.map((s) => ({ serial: s }))];
  const info = (p) => (describe ? describe(p) : {});
  const typed = (t) => onTyped?.(t != null && t.trim() && t !== picked?.name ? t : null);
  const choose = (o) => {
    if (!o) return;
    if (o.serial) { onPick(o.serial.productId, o.serial); } else {
      const d = info(o.p);
      if (d.disabled) { setWhy(d.why || `${o.p.name} can't be picked: ${d.note || 'none in stock'}.`); return; }
      onPick(o.p.id);
    }
    setText(null); setOpen(false); setWhy(''); onTyped?.(null);
  };
  const show = () => { setOpen(true); setActive(0); setWhy(''); box.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }); }; // keep the list above a phone's keyboard

  // The list is laid over the page at the box's place, and follows it while the page scrolls.
  useEffect(() => {
    if (!open) return undefined;
    const input = box.current?.querySelector('input');
    const measure = () => {
      const r = input?.getBoundingClientRect?.();
      if (!r || !r.width) { setPlace(null); return; }
      // The part of the screen that can be seen: on a phone the keyboard takes the bottom of it.
      const vv = window.visualViewport;
      const screenH = vv?.height || window.innerHeight;
      const below = screenH - r.bottom - 12; const above = r.top - 12;
      const up = below < 200 && above > below;
      // Both edges are always given: the style sheet's top: 100% must never stay in force (it put an upward list
      // below the screen's edge, where nothing could be tapped).
      setPlace({ left: r.left, width: Math.max(r.width, Math.min(320, window.innerWidth - r.left - 8)), marginTop: 0,
        ...(up ? { top: 'auto', bottom: window.innerHeight - r.top + 4, maxHeight: Math.max(Math.min(360, above), 96) }
          : { top: r.bottom + 4, bottom: 'auto', maxHeight: Math.max(Math.min(360, below), 96) }) });
    };
    measure();
    const vv = window.visualViewport;
    window.addEventListener('scroll', measure, true); window.addEventListener('resize', measure); vv?.addEventListener?.('resize', measure);
    return () => { window.removeEventListener('scroll', measure, true); window.removeEventListener('resize', measure); vv?.removeEventListener?.('resize', measure); };
  }, [open]);
  useEffect(() => { // the highlighted row stays in sight while the arrow keys move it
    if (open) window.document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [active, open, listId]);
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) show(); else setActive((a) => Math.min(a + 1, options.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter') { if (open) { e.preventDefault(); choose(options[active]); } }
    else if (e.key === 'Escape') { if (open) { e.preventDefault(); setOpen(false); setText(null); onTyped?.(null); } }
  };

  return (
    <div className="picker" ref={box}>
      <input id={id} type="search" role="combobox" aria-label={label} aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
        autoComplete="off" spellCheck={false} placeholder={placeholder}
        value={text ?? (picked ? picked.name : '')}
        onFocus={show} onClick={() => { if (!open) show(); }}
        aria-invalid={onTyped && text != null && text.trim() !== '' && text !== picked?.name && !open ? true : undefined}
        onChange={(e) => { setText(e.target.value); setOpen(true); setActive(0); setWhy(''); typed(e.target.value); }}
        onKeyDown={onKey}
        onBlur={() => setTimeout(() => {
          setOpen(false); setWhy('');
          // Words typed and not picked stay (where the page asks for that), so nothing is dropped without a word.
          setText((t) => (onTyped && t != null && t.trim() && t !== picked?.name ? t : null));
        }, 150)} />
      {onTyped && !open && text != null && text.trim() !== '' && text !== picked?.name && <div className="bad small" role="alert">{unsettled}</div>}
      {open && (
        <ul className="picker-list" role="listbox" id={listId} aria-label={`${label}: matches`} style={place ? { position: 'fixed', right: 'auto', ...place } : undefined}>
          {why && <li className="picker-why bad" role="presentation">{why}</li>}
          {options.map((o, k) => {
            if (o.serial) {
              return (
                <li key={`serial-${o.serial.unitId}`} id={`${listId}-${k}`} role="option" aria-selected={k === active} className={k === active ? 'active' : ''}
                  onMouseDown={(e) => e.preventDefault()} onClick={() => choose(o)}>
                  <b>Serial {o.serial.serial}</b> <span className="muted">· {o.serial.productName}{o.serial.design ? ` (${o.serial.design})` : ''}</span>
                </li>
              );
            }
            const d = info(o.p);
            return (
              <li key={o.p.id} id={`${listId}-${k}`} role="option" aria-selected={k === active} aria-disabled={d.disabled || undefined}
                className={`${k === active ? 'active' : ''} ${d.disabled ? 'disabled' : ''}`}
                onMouseDown={(e) => e.preventDefault()} onClick={() => choose(o)}>
                <span className="picker-name">{o.p.name}</span>
                <span className="picker-note">{d.price ?? (o.p.pricePaise == null ? 'No price yet' : money(o.p.pricePaise))}{d.note ? ` · ${d.note}` : ''}</span>
              </li>
            );
          })}
          {!options.length && (loading || loadError) && (
            <li className="picker-empty" role="presentation">
              {loading ? 'Loading the products…' : <>Could not load the products. {loadError.message || ''}
                {onRetry && <> <button type="button" className="btn small" onMouseDown={(e) => e.preventDefault()} onClick={onRetry}>Try again</button></>}</>}
            </li>
          )}
          {!options.length && !loading && !loadError && (
            <li className="picker-empty" role="presentation">
              {query.trim() ? `No product matches "${query.trim()}".` : 'No products yet.'}
              {addHref && <> <a className="btn small" href={addHref}>Add product</a></>}
            </li>
          )}
          {all.length > SHOWN && <li className="picker-more muted" role="presentation">Showing {SHOWN} of {all.length}. Type more to narrow the list.</li>}
        </ul>
      )}
    </div>
  );
}
