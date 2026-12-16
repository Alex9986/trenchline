// Build a single self-contained HTML file: inline CSS + bundled JS.
// Usage: node build.mjs [--minify]
import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const minify = process.argv.includes('--minify');

const t0 = Date.now();
const result = await build({
  entryPoints: [resolve(root, 'src/main.js')],
  absWorkingDir: root,
  bundle: true,
  write: false,
  format: 'iife',
  target: ['es2020'],
  minify,
  legalComments: 'none',
  logLevel: 'warning',
});
const js = result.outputFiles[0].text;
const css = await readFile(resolve(root, 'src/style.css'), 'utf8');
const template = await readFile(resolve(root, 'src/template.html'), 'utf8');

if (!template.includes('/*__STYLE__*/') || !template.includes('/*__SCRIPT__*/')) {
  throw new Error('src/template.html is missing /*__STYLE__*/ or /*__SCRIPT__*/ placeholders.');
}
// Use replacer functions so "$&" etc. in the bundles are treated literally.
let html = template.replace('/*__STYLE__*/', () => css).replace('/*__SCRIPT__*/', () => js);
html = html.replace('</head>', '<meta name="theme-color" content="#17150f">\n</head>');

await writeFile(resolve(root, 'index.html'), html, 'utf8');
const kb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(0);
console.log(`Built index.html (${kb} kB)${minify ? ' [minified]' : ''} in ${Date.now() - t0} ms`);
