// Warehouses on the screens: shared pieces. The words are Warehouse, Main shop (the first one's own name), Usual,
// "Goods from", "Goods come into" and Move stock. Never shown on a bill, a print, a PDF or a WhatsApp copy.
import { qty } from './ui.jsx';

/**
 * Picks a warehouse: two to a row on a phone, the chosen one marked with ✓ (not only a colour), at least 44 px high.
 * Its own component, not the shared Segmented, so the screens that use that never change.
 */
export function PlacePick({ label, places, value, onChange, hint, id, disabled = false }) {
  return (
    <fieldset className="place-pick" id={id} disabled={disabled}>
      <legend>{label}</legend>
      <div className="place-pick-row" role="group" aria-label={label}>
        {places.map((p) => (
          <button key={p.id} type="button" aria-pressed={value === p.id} className={value === p.id ? 'on' : ''} onClick={() => onChange(p.id)}>
            {value === p.id ? '✓ ' : ''}{p.name}
          </button>
        ))}
      </div>
      {hint && <div className="small muted">{hint}</div>}
    </fieldset>
  );
}

/** The usual warehouse (where bills and deliveries start), else the first one listed. */
export const usualOf = (places) => (places.find((p) => p.isUsual) || places[0] || null);

/** "3 (Red: 2 below zero)": a product's count in one warehouse, naming each design that is below zero. */
export function countWords(product, placeId) {
  let total = 0; const minus = [];
  for (const d of product.designs) {
    const n = d.places?.find((x) => x.placeId === placeId)?.stockMilli || 0;
    total += n;
    if (n < 0) minus.push(`${product.designs.length > 1 ? `${d.design || 'Default'}: ` : ''}${qty(-n)} below zero`);
  }
  return { total, text: `${qty(total)}${minus.length ? ` (${minus.join(', ')})` : ''}`, below: minus.length > 0 };
}

/** "Main shop 2 · Godown 8": one muted line under a product, for the owner, from the second warehouse on. */
export function PlaceLine({ product, places }) {
  if (!places || places.length < 2 || !product.designs.some((d) => d.places)) return null;
  const parts = places.map((p) => ({ p, w: countWords(product, p.id) })).filter(({ w }) => w.total || w.below);
  if (!parts.length) return null;
  return (
    <div className="small muted place-line">
      {parts.map(({ p, w }, i) => <span key={p.id}>{i ? ' · ' : ''}{p.name} <span className={w.below ? 'bad' : ''}>{w.text}</span></span>)}
    </div>
  );
}
