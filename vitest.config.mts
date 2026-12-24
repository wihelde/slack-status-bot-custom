import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { helpDocsPlugin } from './src/build/helpDocs.mjs';

export default defineConfig({
  plugins: [helpDocsPlugin(fileURLToPath(new URL('.', import.meta.url)))],
  test: {
    environment: 'jsdom',
    globals: true,
    reporters: ['verbose'],
    root: 'src',
    include: ['**/__tests__/**/*.test.{ts,tsx}'],
    setupFiles: ['../vitest.setup.ts'],
    testTimeout: 10000,
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'json', 'html', 'cobertura'],
      reportsDirectory: '../coverage',
      // Patterns are relative to the test root (src), including unimported files.
      include: ['**/*.{ts,tsx}'],
      exclude: ['**/*.d.ts', '**/__tests__/**'],
    },
  },
});
