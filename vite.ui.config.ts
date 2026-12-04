import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import fs from 'node:fs';
import path from 'node:path';

const pkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')
) as { version: string };

/**
 * `vite-plugin-singlefile` inlines every dynamic `import()` into `app.html`.
 * `@codemirror/language-data` statically references 130+ language parsers (COBOL, Fortran,
 * Brainfuck, MUMPS, TiddlyWiki, etc.), bloating the cold-start single-file HTML by >1.4 MB.
 * Prune legacy/esoteric language packs during single-file bundling while keeping all mainstream
 * programming, config, and markup languages intact.
 */
const KEPT_CODEMIRROR_LANG_IMPORTS = new Set([
  '@codemirror/lang-cpp',
  '@codemirror/lang-css',
  '@codemirror/lang-go',
  '@codemirror/lang-html',
  '@codemirror/lang-java',
  '@codemirror/lang-javascript',
  '@codemirror/lang-json',
  '@codemirror/lang-markdown',
  '@codemirror/lang-python',
  '@codemirror/lang-rust',
  '@codemirror/lang-sql',
  '@codemirror/lang-xml',
  '@codemirror/lang-yaml',
  '@codemirror/legacy-modes/mode/shell',
  '@codemirror/legacy-modes/mode/powershell',
  '@codemirror/legacy-modes/mode/toml',
  '@codemirror/legacy-modes/mode/diff',
  '@codemirror/legacy-modes/mode/dockerfile',
  '@codemirror/legacy-modes/mode/swift',
  '@codemirror/legacy-modes/mode/ruby',
  '@codemirror/legacy-modes/mode/lua',
  '@codemirror/legacy-modes/mode/properties',
  '@codemirror/legacy-modes/mode/nginx',
  '@codemirror/legacy-modes/mode/protobuf',
  '@codemirror/legacy-modes/mode/clike',
]);

function pruneEsotericCodeMirrorLanguages(): Plugin {
  const STUB_ID = '\0amark-pruned-cm-lang';
  return {
    name: 'amark-prune-esoteric-cm-languages',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || !importer.includes('language-data')) return null;
      if (
        (source.startsWith('@codemirror/lang-') || source.startsWith('@codemirror/legacy-modes/')) &&
        !KEPT_CODEMIRROR_LANG_IMPORTS.has(source)
      ) {
        return STUB_ID;
      }
      return null;
    },
    load(id) {
      if (id !== STUB_ID) return null;
      return 'export default {}; export const __pruned = true;';
    },
  };
}

export default defineConfig({
  root: path.resolve(__dirname, 'src/ui'),
  plugins: [pruneEsotericCodeMirrorLanguages(), react(), viteSingleFile()],
  define: {
    __AMARK_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    outDir: path.resolve(__dirname, 'dist/ui'),
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    rollupOptions: {
      input: path.resolve(__dirname, 'src/ui/index.html'),
      output: {
        entryFileNames: 'assets/app.js',
      },
    },
  },
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
    },
  },
});
