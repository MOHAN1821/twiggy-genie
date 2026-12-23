import { defineConfig } from '@playwright/test';

/**
 * Browser interaction tests against a RUNNING app (backend + frontend):
 *   E2E_BASE_URL=http://localhost:4000 npx playwright test -c e2e
 * Uses the locally installed Chrome (channel "chrome"), or PW_CHROME_PATH=/path/to/chrome.
 * Needs OTP_DEV_MODE / EMAIL_DEV_MODE (default outside production) and the imported catalogue.
 * The whole suite sends >300 requests/min from one IP: start the backend with RATE_LIMIT_PER_MIN=2000 for this run.
 */
export default defineConfig({
  testDir: '.',
  timeout: 120_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['list'], ['json', { outputFile: 'results.json' }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:4000',
    viewport: { width: 1366, height: 900 },
    ...(process.env.PW_CHROME_PATH ? { launchOptions: { executablePath: process.env.PW_CHROME_PATH, args: ['--no-sandbox'] } } : { channel: 'chrome' }),
    trace: 'off',
  },
});
