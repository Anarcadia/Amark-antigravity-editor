import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  define: {
    __AMARK_VERSION__: JSON.stringify(pkg.version),
  },
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
};

await esbuild.build({
  ...common,
  entryPoints: [path.join(rootDir, 'src/server/index.ts')],
  outfile: path.join(rootDir, 'dist/server/index.mjs'),
});

await esbuild.build({
  ...common,
  entryPoints: [path.join(rootDir, 'src/hook/index.ts')],
  outfile: path.join(rootDir, 'dist/hook/index.mjs'),
});

await esbuild.build({
  ...common,
  entryPoints: [path.join(rootDir, 'src/chunker/index.ts')],
  outfile: path.join(rootDir, 'dist/chunk/index.mjs'),
});

console.log(`[build:node] Built server, hook & chunker bundles (v${pkg.version})`);
