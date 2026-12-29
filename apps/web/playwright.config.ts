// End-to-end smoke tests (P49): the built web app in Chromium, served by `vite preview` with the
// static hosting's security headers, and the API answered by contract-checked mocks in the
// browser (e2e/mock-api.ts): no API server or database is needed. Run with `pnpm test:e2e` after
// `pnpm exec playwright install chromium` (once per machine).
import { defineConfig, devices } from '@playwright/test';
import { API_URL, APP_ORIGIN, E2E_PORT } from './e2e/origins.js';

export default defineConfig({
  testDir: 'e2e',
  // Build output and test artifacts stay under e2e/dist (ignored by git, ESLint and Prettier).
  outputDir: 'e2e/dist/results',
  forbidOnly: process.env['CI'] !== undefined,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: APP_ORIGIN,
    locale: 'en-US',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `pnpm exec vite build --mode e2e --outDir e2e/dist/app --emptyOutDir && pnpm exec vite preview --mode e2e --outDir e2e/dist/app --host 127.0.0.1 --port ${String(E2E_PORT)} --strictPort`,
    url: APP_ORIGIN,
    reuseExistingServer: false,
    timeout: 180_000,
    // Values from the shell win over apps/web/.env, so a local .env never changes the tests.
    env: { VITE_PUBLIC_API_URL: API_URL, VITE_PUBLIC_SITE_URL: APP_ORIGIN },
  },
});
