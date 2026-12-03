import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'electron-vite';

// Workspace packages are consumed from TypeScript source and bundled into main;
// only native modules (see package.json "dependencies") stay external (ADR 0005).
const sourceConditions = { conditions: ['@modelbridge/source', 'node', 'import', 'default'] };

export default defineConfig({
  main: {
    resolve: sourceConditions,
    build: {
      externalizeDeps: true,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          'csv-worker': resolve(__dirname, 'src/main/usage/csv-worker.ts'),
        },
      },
    },
  },
  preload: {
    resolve: sourceConditions,
    build: {
      externalizeDeps: true,
      // Sandboxed preloads must be CommonJS.
      rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } },
    },
  },
  renderer: {
    resolve: {
      alias: { '@': resolve(__dirname, 'src/renderer/src'), '@shared': resolve(__dirname, 'src/shared') },
    },
    plugins: [react(), tailwindcss()],
  },
});
