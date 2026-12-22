// The Countersign ledger export page (D77): the one Custom UI resource. Build it before forge
// deploy with `npm run build:ledger-export`; manifest.yml serves static/ledger-export/build.
// Custom UI needs relative asset paths (base './'). Nothing is inlined, so the page needs no
// content security policy beyond Forge's default: no inline script, no inline style.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: './',
  publicDir: false,
  // The repo's TSX uses the classic runtime (tsconfig "jsx": "react"), so each file imports React.
  oxc: { jsx: { runtime: 'classic' } },
  build: {
    outDir: 'build',
    emptyOutDir: true,
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    modulePreload: { polyfill: false },
    sourcemap: false,
  },
});
