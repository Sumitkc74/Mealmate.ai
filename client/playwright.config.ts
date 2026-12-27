import { defineConfig, devices } from '@playwright/test';

/**
 * Browser E2E for the guest flow (pantry -> recipe -> planner -> grocery).
 *
 * The app under test is the local Vite dev server only. Every `/api/**`
 * request is answered by route interception in `e2e/fixtures.ts`, so the
 * suite never touches the live site, a real backend, or any credential.
 * Set E2E_BASE_URL to point at an already-running local preview instead;
 * the managed dev server is then skipped.
 */
const baseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:5173';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  outputDir: 'test-results',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: 'npm run dev -- --host 127.0.0.1 --port 5173 --strictPort',
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        // Same-origin /api so fixtures can intercept every backend call;
        // without this a developer's VITE_API_URL could leak requests to
        // a real server.
        env: { VITE_API_URL: '/api' },
      },
});
