import { loadConfig } from './config.js';
import { openDatabase } from './db/index.js';
import { createApp } from './app.js';
import { bootstrapAdmin } from './cli/bootstrap.js';

const config = loadConfig();
const db = await openDatabase(config.databaseUrl, { authToken: config.databaseAuthToken, kind: 'main' });
const { app, auth, pool, whatsapp } = createApp({ config, db });
await bootstrapAdmin({ db, auth, env: process.env, log: console });

// Also on start: a free host sleeps when idle, so an hourly timer alone might not run for days.
auth.purgeExpired().catch((e) => console.error('Clean-up failed:', e.message));
setInterval(() => auth.purgeExpired().catch((e) => console.error('Clean-up failed:', e.message)), 60 * 60 * 1000).unref();

// Bills left waiting to go on WhatsApp (the server restarted or slept) are picked up on start and every minute.
setTimeout(() => whatsapp.sweep().catch((e) => console.error('WhatsApp sweep failed:', e.message)), 5000).unref();
setInterval(() => whatsapp.sweep().catch((e) => console.error('WhatsApp sweep failed:', e.message)), 60 * 1000).unref();

const server = app.listen(config.port, () => console.log(`Shop billing is running at ${config.appOrigin} (${config.env})`));
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => { pool.closeAll(); db.close(); process.exit(0); }));
}
