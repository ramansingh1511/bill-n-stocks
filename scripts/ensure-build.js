// Runs before "npm start" and "npm test": builds the front end into dist/ if it has not been built yet, so the
// server can start even where the deploy's build command was left as "npm ci --omit=dev".
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) {
  console.log('Building the front end (dist/ is missing)…');
  execFileSync(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: root, stdio: 'inherit' });
}
