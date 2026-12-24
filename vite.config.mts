import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { helpDocsPlugin } from './src/build/helpDocs.mjs';

export default defineConfig({
  plugins: [helpDocsPlugin(fileURLToPath(new URL('.', import.meta.url)))],
  base: './',
  build: {
    sourcemap: true,
    outDir: 'build',
  },
});
