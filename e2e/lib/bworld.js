import { world } from './world.js';
/** A made-up shop on the real clock, for the browser. */
export async function bworld(opts = {}) {
  const w = await world({ ...opts, server: { now: Date.now(), ...(opts.server || {}) } });
  w.srv.clock.now = () => Date.now();
  return w;
}
/** Runs `fn` with a fresh shop and closes it afterwards. */
export const withShop = (fn, opts) => async (c) => { const w = await bworld(opts); try { return await fn(w, c); } finally { await w.close(); } };
export const isoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
export const inr = (n) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
