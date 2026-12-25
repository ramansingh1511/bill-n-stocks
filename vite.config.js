// Builds the React front end in client/ into dist/, which the server serves.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'client',
  base: './',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2022', assetsDir: 'assets', sourcemap: false, modulePreload: { polyfill: false } },
  // npm run dev:client: instant reloads; the API goes to the server (npm run dev) on port 3000.
  server: { fs: { allow: ['..'] }, proxy: { '/api': 'http://localhost:3000' } },
});
