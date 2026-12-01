// Copies the .wasm binaries that the in-browser code editor needs
// (esbuild-wasm + tree-sitter-wasms) from node_modules into /public,
// so Next.js can serve them as static files at runtime.
//
// This used to be missing from the repo, which made `npm install`
// crash during the `postinstall` step on every fresh install (including
// Vercel's build) with:
//   Error: Cannot find module '/vercel/path0/scripts/copy-wasms.js'
//
// The script is defensive: it never throws and never fails the build.
// If a source package isn't installed, or a destination file already
// exists, it just skips that file and moves on.

const fs = require('fs');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..');
const publicDir = path.join(projectRoot, 'public');
const publicTsDir = path.join(publicDir, 'ts');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function copyIfMissing(src, dest) {
  try {
    if (!fs.existsSync(src)) {
      console.warn(`[copy-wasms] skip (source not found): ${src}`);
      return;
    }
    if (fs.existsSync(dest)) {
      // Already present (e.g. committed to git) — nothing to do.
      return;
    }
    ensureDir(path.dirname(dest));
    fs.copyFileSync(src, dest);
    console.log(`[copy-wasms] copied -> ${path.relative(projectRoot, dest)}`);
  } catch (err) {
    console.warn(`[copy-wasms] could not copy ${src} -> ${dest}: ${err.message}`);
  }
}

function main() {
  ensureDir(publicDir);
  ensureDir(publicTsDir);

  // 1) esbuild-wasm -> public/esbuild.wasm
  const esbuildWasmSrc = path.join(
    projectRoot,
    'node_modules',
    'esbuild-wasm',
    'esbuild.wasm'
  );
  copyIfMissing(esbuildWasmSrc, path.join(publicDir, 'esbuild.wasm'));

  // 2) tree-sitter-wasms -> public/ts/*.wasm
  const treeSitterWasmsDir = path.join(
    projectRoot,
    'node_modules',
    'tree-sitter-wasms',
    'out'
  );
  if (fs.existsSync(treeSitterWasmsDir)) {
    const files = fs.readdirSync(treeSitterWasmsDir).filter((f) => f.endsWith('.wasm'));
    for (const file of files) {
      copyIfMissing(
        path.join(treeSitterWasmsDir, file),
        path.join(publicTsDir, file)
      );
    }
  } else {
    console.warn(`[copy-wasms] skip (source dir not found): ${treeSitterWasmsDir}`);
  }

  // 3) web-tree-sitter's own core wasm -> public/ts/tree-sitter.wasm
  const webTreeSitterWasmSrc = path.join(
    projectRoot,
    'node_modules',
    'web-tree-sitter',
    'tree-sitter.wasm'
  );
  copyIfMissing(webTreeSitterWasmSrc, path.join(publicTsDir, 'tree-sitter.wasm'));

  console.log('[copy-wasms] done.');
}

main();
