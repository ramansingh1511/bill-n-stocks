#!/usr/bin/env node
// Makes a platform admin account from your own computer:
//   TURSO_DATABASE_URL=libsql://… TURSO_AUTH_TOKEN=… npm run create-admin -- <username> "<name>"
// The password is asked for on the screen and never shown or saved in the shell history.
import readline from 'node:readline';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/index.js';
import { createPasswordHasher } from '../lib/crypto.js';
import { usersRepo } from '../repositories/users.js';
import { checkName, checkPassword, checkUsername, normalizeUsername } from '../../shared/validate.js';

function askHidden(q) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.startsWith(q)) rl.output.write(q); };
    rl.question(q, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
  });
}

const [rawUser, name = 'Administrator'] = process.argv.slice(2);
const username = normalizeUsername(rawUser);
const err = checkUsername(username) || checkName(name);
if (err) { console.error(`Usage: npm run create-admin -- <username> "<name>"\n${err}`); process.exit(1); }
const config = loadConfig({ ...process.env, NODE_ENV: 'development' });
const db = await openDatabase(config.databaseUrl, { authToken: config.databaseAuthToken, kind: 'main' });
const users = usersRepo(db);
if (await users.findByUsername(username)) { console.error('That username is taken.'); process.exit(1); }
const pw = await askHidden('Password: ');
const pErr = checkPassword(pw, { username, name });
if (pErr) { console.error(pErr); process.exit(1); }
const hasher = createPasswordHasher(config.scrypt);
await users.create({ username, name, role: 'platform_admin', passwordHash: await hasher.hash(pw), now: Date.now() });
console.log(`Made admin "${username}".`);
db.close();
