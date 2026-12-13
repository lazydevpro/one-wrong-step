// Serve the built site locally with the same cross-origin-isolation headers as production (vercel.json).
//   node scripts/serve-site.mjs [dir] [port]
// Dev mode (`DEV=1 node scripts/serve-site.mjs . 5173`): serves prototype/ as-is, never cached, and without
// isolation (the SDK's root-level worker file only exists in the built site).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(here, '..', process.argv[2] ?? '../deploy/one-wrong-step');
const port = Number(process.argv[3] ?? process.env.PORT ?? 5180);
const dev = process.env.DEV === '1';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.woff2': 'font/woff2', '.woff': 'font/woff', '.png': 'image/png' };

http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = path.join(dir, url.endsWith('/') ? url + 'index.html' : url);
  if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, {
    'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
    ...(dev ? { 'Cache-Control': 'no-store' } : {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    }),
  });
  fs.createReadStream(file).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`serving ${dir} on http://localhost:${port}`));
