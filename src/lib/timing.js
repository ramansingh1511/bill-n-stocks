import { AsyncLocalStorage } from 'node:async_hooks';

// Per-request timing: how long the request took and how much of it was spent on database queries.
// The database layer reports each query here; the middleware turns the totals into a Server-Timing
// header (visible in the browser's Network tab) and logs requests that are slow.
const store = new AsyncLocalStorage();

/** Called by the database layer around each query. */
export async function timeQuery(fn) {
  const s = store.getStore();
  if (!s) return fn();
  const t0 = performance.now();
  try { return await fn(); } finally {
    s.queries += 1;
    s.dbMs += performance.now() - t0;
  }
}

/** The kind of page, as its route is written (/api/chapters/:id/cards): never an id, a search or an email. */
const routeOf = (req) => `${req.method} ${req.baseUrl}${req.route?.path ?? ' (no such route)'}`;

/** Median, 95th percentile and slowest of a list of milliseconds. */
function spread(ms) {
  const s = [...ms].sort((a, b) => a - b);
  const at = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  return { median: at(0.5), p95: at(0.95), max: s[s.length - 1] };
}

/**
 * Times every API request. Slow ones are logged at once; every `summaryEveryMs` one line sums up each kind of page
 * (how many, median, 95th percentile, slowest, queries on average). Lines name the route, never what was asked for.
 */
export function requestTiming({ log, slowMs, summaryEveryMs = 15 * 60 * 1000 }) {
  const stats = new Map(); // route → { ms: [...up to 2000], queries }
  let since = Date.now();
  function summary() {
    if (!stats.size) return null;
    const mins = Math.max(1, Math.round((Date.now() - since) / 60000));
    const parts = [...stats].sort((x, y) => y[1].count - x[1].count).map(([route, st]) => {
      const { median, p95, max } = spread(st.ms);
      return `${route} ${st.count}x median ${Math.round(median)}ms p95 ${Math.round(p95)}ms max ${Math.round(max)}ms ${(st.queries / st.count).toFixed(1)} queries`;
    });
    stats.clear(); since = Date.now();
    return `API timing, last ${mins} min: ${parts.join(' | ')}`;
  }
  if (summaryEveryMs > 0) {
    setInterval(() => { const line = summary(); if (line) log.info(line); }, summaryEveryMs).unref?.();
  }
  const middleware = (req, res, next) => {
    const s = { queries: 0, dbMs: 0, start: performance.now() };
    const writeHead = res.writeHead;
    res.writeHead = function (...args) {
      const total = performance.now() - s.start;
      // dbMs adds up queries that ran side by side, so it can be larger than the total.
      if (!res.headersSent) {
        res.setHeader('Server-Timing', `db;dur=${s.dbMs.toFixed(1)};desc="${s.queries} queries", total;dur=${total.toFixed(1)}`);
      }
      const route = routeOf(req);
      const st = stats.get(route) || { count: 0, ms: [], queries: 0 };
      st.count += 1; st.queries += s.queries;
      if (st.ms.length < 2000) st.ms.push(total);
      stats.set(route, st);
      if (slowMs >= 0 && total >= slowMs) {
        log.info(`${route} ${res.statusCode} ${Math.round(total)}ms, ${s.queries} queries, ${Math.round(s.dbMs)}ms in the database`);
      }
      return writeHead.apply(this, args);
    };
    store.run(s, next);
  };
  middleware.summary = summary; // for tests
  return middleware;
}
