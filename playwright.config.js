import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: false,
  // Mutating suites run serially. Cinema coverage has a separate disposable
  // database so it does not consume the shared login rate limit.
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['line'], ['html', { open: 'never' }]] : 'line',
  use: {
    baseURL: 'http://127.0.0.1:18084',
    browserName: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 900 },
  },
  webServer: [{
    command: 'python3 scripts/browser_test_server.py',
    url: 'http://127.0.0.1:18084/health',
    reuseExistingServer: false,
    timeout: 180_000,
  }, {
    command: 'python3 scripts/browser_test_server.py --port 18085',
    url: 'http://127.0.0.1:18085/health',
    reuseExistingServer: false,
    timeout: 180_000,
  }],
});
