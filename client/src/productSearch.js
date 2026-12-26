// Product search for the pickers: plain functions, so they can be tested without a page.
const words = (s) => String(s || '').toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);

/** One slip: a letter missing, extra, changed or two swapped. Only for words of 4 or more letters. */
function nearly(a, b) {
  if (a.length < 4) return false;
  const w = b.slice(0, a.length + 1);
  for (const cand of [w, w.slice(0, a.length), w.slice(0, a.length - 1)]) {
    if (Math.abs(cand.length - a.length) > 1) continue;
    let i = 0; let j = 0; let slips = 0;
    while (i < a.length && j < cand.length) {
      if (a[i] === cand[j]) { i += 1; j += 1; continue; }
      slips += 1;
      if (slips > 1) break;
      if (a[i + 1] === cand[j] && a[i] === cand[j + 1]) { i += 2; j += 2; continue; } // swapped
      if (a.length > cand.length) i += 1; else if (a.length < cand.length) j += 1; else { i += 1; j += 1; }
    }
    slips += (a.length - i) + (cand.length - j);
    if (slips <= 1) return true;
  }
  return false;
}

/** The products that match `query`, best first. `index` is from buildIndex. */
export function searchProducts(index, query) {
  const q = words(query);
  if (!q.length) return index.map((x) => x.p);
  const exact = []; const loose = [];
  for (const x of index) {
    if (q.every((t) => x.words.some((w) => w.startsWith(t)))) exact.push(x);
  }
  if (!exact.length) {
    for (const x of index) if (q.every((t) => x.words.some((w) => w.startsWith(t) || nearly(t, w)))) loose.push(x);
  }
  const hits = exact.length ? exact : loose;
  const first = q[0];
  // Names that start with what was typed come first, then by name.
  return hits.sort((a, b) => (Number(b.name.startsWith(first)) - Number(a.name.startsWith(first))) || a.name.localeCompare(b.name)).map((x) => x.p);
}

export const buildIndex = (products) => products.map((p) => ({
  p, name: p.name.toLowerCase(),
  words: [...new Set([...words(p.name), ...p.designs.flatMap((d) => words(d.design)), ...words(p.sku), ...words(p.hsn)])],
}));
