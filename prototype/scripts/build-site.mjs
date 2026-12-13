// Builds a self-contained static site for hosting (no bundler): the game's own files, the models, and only the
// node_modules files it actually loads. ES-module imports are traced from the entry points through the import map
// in index.html, so three.js addons pull in just their dependencies.
//   node scripts/build-site.mjs [outDir]   (default ../deploy/one-wrong-step)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(root, process.argv[2] ?? '../deploy/one-wrong-step');

const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const importMap = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;

const copied = new Set();
function copy(rel) {
  rel = path.normalize(rel);
  if (copied.has(rel)) return false;
  const src = path.join(root, rel);
  if (!fs.existsSync(src)) throw new Error(`missing ${rel}`);
  copied.add(rel);
  const dest = path.join(out, outPath(rel));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
  return true;
}
// Hosts (Vercel included) skip folders named node_modules on upload, so vendor files ship under lib/.
const outPath = (rel) => rel.replace(/^node_modules(?=\/)/, 'lib');

// Resolve a module specifier (bare via the import map, or relative to the importing file) to a repo-relative path.
function resolve(spec, fromRel) {
  for (const [key, target] of Object.entries(importMap)) {
    if (spec === key) return path.normalize(target);
    if (key.endsWith('/') && spec.startsWith(key)) return path.normalize(target + spec.slice(key.length));
  }
  if (spec.startsWith('.')) return path.normalize(path.join(path.dirname(fromRel), spec));
  return null; // URLs etc.
}

const IMPORT_RE = /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"?]+)(?:\?[^'"]*)?['"]\s*\)|import\s+['"]([^'"]+)['"]/g;
function trace(rel) {
  if (!copy(rel)) return;
  if (!rel.endsWith('.js') || rel.includes('relayer-sdk')) return; // the SDK bundle is copied whole below
  const src = fs.readFileSync(path.join(root, rel), 'utf8');
  for (const m of src.matchAll(IMPORT_RE)) {
    const target = resolve(m[1] ?? m[2] ?? m[3], rel);
    if (target) trace(target);
  }
}

// Clean the output but keep .vercel/ (the project link), so redeploys update the same site.
fs.mkdirSync(out, { recursive: true });
for (const e of fs.readdirSync(out)) if (e !== '.vercel') fs.rmSync(path.join(out, e), { recursive: true, force: true });

copy('index.html');
trace('main.js');
trace('chain.js'); // loaded lazily by main.js (dynamic import)
copy('odds.html'); // the odds & house-edge page
trace('odds.js');
copy('models');
// Fonts: CSS + the woff/woff2 files it points to.
for (const pkg of ['@fontsource/fredoka', '@fontsource/lilita-one']) copy(`node_modules/${pkg}`);
// Zama relayer SDK: ESM bundle + its WASM + the thread-pool worker helper (the UMD build isn't needed).
for (const f of ['relayer-sdk-js.js', 'tfhe_bg.wasm', 'kms_lib_bg.wasm', 'workerHelpers.js'])
  copy(`node_modules/@zama-fhe/relayer-sdk/bundle/${f}`);
// The SDK spawns its WASM thread workers from a hardcoded root path ("/workerHelpers.js").
fs.copyFileSync(path.join(root, 'node_modules/@zama-fhe/relayer-sdk/bundle/workerHelpers.js'), path.join(out, 'workerHelpers.js'));

// Point the page's own files at lib/ instead of node_modules/.
for (const f of fs.readdirSync(out)) {
  if (!/\.(html|js)$/.test(f)) continue;
  const p = path.join(out, f);
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replaceAll('./node_modules/', './lib/'));
}

// Never upload local env/credential files (`vercel link` writes .env.local with a project token).
fs.writeFileSync(path.join(out, '.vercelignore'), '.env*\n.gitignore\n');

// Cross-origin isolation lets the SDK use WASM threads (faster encryption); every resource here is same-origin
// and the relayer/RPC calls are CORS fetches, so require-corp is safe.
fs.writeFileSync(path.join(out, 'vercel.json'), JSON.stringify({
  headers: [
    {
      source: '/(.*)',
      headers: [
        { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
        { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' },
      ],
    },
    { source: '/(.*)\\.wasm', headers: [{ key: 'Content-Type', value: 'application/wasm' }] },
  ],
}, null, 2));

let bytes = 0, files = 0;
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else { files++; bytes += fs.statSync(p).size; }
  }
})(out);
console.log(`Built ${out}: ${files} files, ${(bytes / 1e6).toFixed(1)} MB`);
