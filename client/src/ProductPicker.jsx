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
 * describe(p): { note, disabled } shown on each row (stock left and so on).
 * findSerial(text): optional; resolves to { product, designId, unitId, serial } or null, for a serial typed in full.
 * onPick(productId, serialHit?): called with the picked product.
 * addHref: where to add a product when nothing matches (only for people allowed to).
 */
export default function ProductPicker({ label, id, products, value, onPick, describe, findSerial, addHref, placeholder = 'Type to find a product' }) {
  const listId = useId();
  const box = useRef(null);
  const [text, setText] = useState(null); // null: not typing, so the box shows the picked product
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [serialHit, setSerialHit] = useState(null);
  const index = useMemo(() => buildIndex(products), [products]);
  const picked = products.find((p) => p.id === value);
  const query = text ?? '';
  const all = useMemo(() => (open ? searchProducts(index, query) : []), [index, query, open]);
  const rows = all.slice(0, SHOWN);

  useEffect(() => { // a whole serial number typed: look for that piece
    setSerialHit(null);
    const t = query.trim();
    if (!findSerial || !open || t.length < 3 || /\s/.test(t) || !/\d/.test(t)) return undefined;
    let live = true;
    const timer = setTimeout(async () => { const hit = await findSerial(t).catch(() => null); if (live) setSerialHit(hit); }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [query, open, findSerial]);

  const options = [...(serialHit ? [{ serial: serialHit }] : []), ...rows.map((p) => ({ p }))];
  const info = (p) => (describe ? describe(p) : {});
  const choose = (o) => {
    if (!o) return;
    if (o.serial) { onPick(o.serial.productId, o.serial); } else {
      if (info(o.p).disabled) return;
      onPick(o.p.id);
    }
    setText(null); setOpen(false);
  };
  const show = () => { setOpen(true); setActive(0); box.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }); }; // keep the list above a phone's keyboard
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) show(); else setActive((a) => Math.min(a + 1, options.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter') { if (open) { e.preventDefault(); choose(options[active]); } }
    else if (e.key === 'Escape') { if (open) { e.preventDefault(); setOpen(false); setText(null); } }
  };

  return (
    <div className="picker" ref={box}>
      <input id={id} type="search" role="combobox" aria-label={label} aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
        autoComplete="off" spellCheck={false} placeholder={placeholder}
        value={text ?? (picked ? picked.name : '')}
        onFocus={show} onClick={() => { if (!open) show(); }}
        onChange={(e) => { setText(e.target.value); setOpen(true); setActive(0); }}
        onKeyDown={onKey}
        onBlur={() => setTimeout(() => { setOpen(false); setText(null); }, 150)} />
      {open && (
        <ul className="picker-list" role="listbox" id={listId} aria-label={`${label}: matches`}>
          {options.map((o, k) => {
            if (o.serial) {
              return (
                <li key="serial" id={`${listId}-${k}`} role="option" aria-selected={k === active} className={k === active ? 'active' : ''}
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
                <span className="picker-note">{money(o.p.pricePaise)}{d.note ? ` · ${d.note}` : ''}</span>
              </li>
            );
          })}
          {!options.length && (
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
