import { defineConfig, devices } from '@playwright/test';

const base = process.env.IRON_ACCORD_BASE ?? '/';
const baseURL = `http://127.0.0.1:4173${base}`;

export default defineConfig({
  testDir: './test/browser',
  testMatch: '**/*.spec.ts',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL,
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1200, height: 800 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
    ...(process.env.TEST_WEBKIT === '1' ? [{
      name: 'tablet', use: { ...devices['iPad (gen 7)'], browserName: 'webkit' as const },
    }] : []),
  ],
  webServer: {
    command: 'npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
    url: baseURL,
    reuseExistingServer: !process.env.CI,
  },
});
