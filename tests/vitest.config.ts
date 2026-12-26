import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// This config lives in tests/; every path below is from the repo root.
const root = resolve(import.meta.dirname, '..');

export default defineConfig({
  resolve: {
    alias: {
      '@main': resolve(root, 'src/main'),
      '@shared': resolve(root, 'src/shared'),
      '@renderer': resolve(root, 'src/renderer/src'),
    },
  },
  root,
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
});
