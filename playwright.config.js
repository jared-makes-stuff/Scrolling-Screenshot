import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  timeout: 120000,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure'
  }
});
