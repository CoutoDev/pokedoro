import { defineConfig, devices } from '@playwright/test'

import { APP_PORT, BASE_URL, CONTROL_PORT } from './e2e/support/env'

const isCI = !!process.env.CI

export default defineConfig({
  testDir: './e2e',
  // `.e2e.ts` (not `.spec.ts`/`.test.ts`) so `bun test` never picks these up.
  testMatch: '**/*.e2e.ts',
  outputDir: './e2e/.tmp/test-results',
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  workers: isCI ? 2 : undefined,
  reporter: isCI
    ? [['github'], ['html', { open: 'never', outputFolder: 'playwright-report' }]]
    : [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],

  use: {
    // 127.0.0.1, not localhost: avoids ::1 vs IPv4 resolution surprises, and
    // must match the domain of the session cookies the fixtures seed.
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },

  projects: [
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } },
    // Mobile runs only the layout-sensitive subset tagged @mobile. It must
    // never include auth.e2e.ts: both projects share one server and its
    // in-memory OTP rate limiter.
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] }, grep: /@mobile/, testIgnore: /auth\.e2e\.ts/ },
  ],

  webServer: {
    // --no-env-file: never load the developer's .env (real Resend key, dev DB).
    command: 'bun --no-env-file e2e/support/server.ts',
    url: BASE_URL,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      NODE_ENV: 'development',
      PORT: String(APP_PORT),
      E2E_CONTROL_PORT: String(CONTROL_PORT),
      DATABASE_PATH: 'e2e/.tmp/e2e.db',
      RESEND_API_KEY: '',
      OTP_SECRET: 'e2e-insecure-otp-secret',
    },
  },
})
