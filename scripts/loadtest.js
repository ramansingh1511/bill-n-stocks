// Load test: builds 5 shops (products, stock, customers, earlier bills) on this computer, starts the real server on one
// CPU core with real password hashing, then measures logins, page loads and saving bills from many devices at once.
// Usage: npm run loadtest   (results as JSON on stdout; summarised in docs/LOAD-TEST.md)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import autocannon from 'autocannon';
import { randomToken } from '../src/lib/crypto.js';
import { PASSWORD, seed } from './lib/seed.js';

const SHOPS = Number(process.env.SHOPS || 5);
const PORT = 4331;
const base = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const t0 = Date.now();
const s = await seed({ shops: SHOPS, products: 100, customers: 100, bills: 300 });
console.error(`Seeded ${SHOPS} shops in ${Math.round((Date.now() - t0) / 1000)} s`);

const useTaskset = fs.existsSync('/usr/bin/taskset');
const args = useTaskset ? ['-c', '0', process.execPath, 'src/server.js'] : ['src/server.js'];
const server = spawn(useTaskset ? 'taskset' : process.execPath, args, {
  env: { ...process.env, PORT: String(PORT), DATABASE_URL: `file:${s.mainFile}`, NODE_ENV: 'development', LOG_SLOW_MS: '-1', LOG_SUMMARY_MINUTES: '0', APP_ORIGIN: base, TRUST_PROXY: '1' },
  stdio: ['ignore', 'ignore', 'pipe'],
});
let errors = ''; server.stderr.on('data', (d) => { if (errors.length < 4000) errors += d; });
let peak = 0; let phasePeak = 0;
const memTimer = setInterval(() => {
  try {
    const kids = fs.readFileSync(`/proc/${server.pid}/task/${server.pid}/children`, 'utf8').trim();
    const pid = useTaskset ? (kids.split(' ')[0] || server.pid) : server.pid;
    const kb = Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] || 0);
    peak = Math.max(peak, kb / 1024); phasePeak = Math.max(phasePeak, kb / 1024);
  } catch { /* starting */ }
}, 50);
for (let i = 0; i < 100; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* not up */ } await sleep(100); }

let n = 0;
const ip = () => `10.0.${(n >> 8) & 255}.${n++ & 255}`;
const shopOf = (i) => s.shops[i % s.shops.length];
async function run(name, opts) {
  phasePeak = 0;
  const r = await autocannon({ url: base, duration: 12, ...opts });
  const codes = {};
  for (const [k, v] of Object.entries(r.statusCodeStats || {})) codes[k] = v.count;
  return { name, connections: opts.connections, requestsPerSecond: Math.round(r.requests.average),
    latencyMs: { p50: r.latency.p50, p90: r.latency.p90, p99: r.latency.p99, max: r.latency.max }, statusCodes: codes, errors: r.errors, timeouts: r.timeouts,
    peakMemoryMb: Math.round(phasePeak) };
}
const authed = (method, path, body) => (i) => ({ method, path: typeof path === 'function' ? path(i) : path,
  headers: { cookie: `sid=${shopOf(i).token}`, origin: base, 'content-type': 'application/json', 'x-forwarded-for': ip() }, body: body ? JSON.stringify(body(i)) : undefined });
let k = 0;
const results = [];
results.push(await run('logins (real scrypt, 20 at once)', { connections: 20, timeout: 30, requests: [{ method: 'POST', path: '/api/auth/login',
  setupRequest: (req) => { const i = k++; return { ...req, headers: { origin: base, 'content-type': 'application/json', 'x-forwarded-for': `10.9.${(i >> 8) & 255}.${i & 255}` },
    body: JSON.stringify({ username: shopOf(i).username, password: PASSWORD }) }; } }] }));
for (const [name, path] of [['dashboard', '/api/dashboard'], ['product list (100 products)', '/api/products'], ['bills list', '/api/invoices?book=gst&from=2020-01-01&to=2030-12-31'],
  ['customer search', '/api/customers?book=gst&q=Customer%201']]) {
  results.push(await run(`${name}, 50 at once`, { connections: 50, requests: [{ setupRequest: (req) => ({ ...req, ...authed('GET', path)(k++) }) }] }));
}
results.push(await run('saving bills (3 lines each), 20 devices at once across shops', { connections: 20, requests: [{ setupRequest: (req) => {
  const i = k++; const sh = shopOf(i);
  return { ...req, ...authed('POST', '/api/invoices', () => ({ book: i % 3 ? 'gst' : 'ng', customerId: i % 3 ? sh.customers[i % sh.customers.length] : undefined, buyer: { name: 'Walk-in' },
    clientKey: randomToken(16), lines: [0, 1, 2].map((x) => ({ designId: sh.designs[(i * 3 + x) % sh.designs.length], qty: '1' })) }))(i) };
} }] }));
clearInterval(memTimer);
server.kill('SIGTERM');
await sleep(300);
console.log(JSON.stringify({ shops: SHOPS, cpu: useTaskset ? 'one core (taskset)' : 'all cores', peakMemoryMb: Math.round(peak), results, serverErrors: errors.slice(0, 1000) }, null, 2));
fs.rmSync(s.dir, { recursive: true, force: true });
process.exit(0);
