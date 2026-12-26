import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  // Keep run artifacts at the repo root (gitignored), not beside this config.
  outputDir: '../test-results',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
});
