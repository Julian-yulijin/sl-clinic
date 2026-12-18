import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

if (existsSync('.env')) process.loadEnvFile('.env');
const database = process.env.TEST_DATABASE_URL;
if (!database || !new URL(database).pathname.endsWith('_test'))
  throw new Error('E2E 必须配置独立的 TEST_DATABASE_URL（库名以 _test 结束）');
const wholeVideo = process.env.E2E_WHOLE_VIDEO === '1';
const env = {
  DATABASE_URL: database,
  PIPELINE_MODE: wholeVideo ? 'live' : 'mock',
  INFERENCE_BASE_URL: 'http://127.0.0.1:18010',
  MOCK_SEGMENT_SECONDS: '1',
  DATA_DIR: `${process.cwd()}/var/e2e`,
};
export default defineConfig({
  testDir: './web/e2e',
  testMatch: wholeVideo ? '**/whole-video.spec.ts' : '**/*.spec.ts',
  testIgnore: wholeVideo ? [] : ['**/whole-video.spec.ts'],
  fullyParallel: false,
  workers: 1,
  timeout: 40000,
  expect: { timeout: 10000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:5174',
    browserName: 'chromium',
    channel: process.env.E2E_EDGE === '1' ? 'msedge' : undefined,
    permissions: ['camera'],
    viewport: { width: 1280, height: 900 },
    launchOptions: {
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      name: 'API',
      command:
        'uv run --project backend signclinic-db && uv run --project backend uvicorn signclinic.api.app:create_app --factory --host 127.0.0.1 --port 8001',
      url: 'http://127.0.0.1:8001/api/health',
      env,
      reuseExistingServer: false,
    },
    {
      name: 'Worker',
      command: 'uv run --project backend python -m signclinic.worker.runner',
      wait: { stderr: wholeVideo ? /Live worker ready/ : /Mock worker ready/ },
      env,
      reuseExistingServer: false,
    },
    {
      name: 'Web',
      // Keep Vite in the process group Playwright cleans up.
      command: 'node ./node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5174',
      cwd: 'web',
      url: 'http://127.0.0.1:5174',
      env: { API_PROXY_TARGET: 'http://127.0.0.1:8001', DEV_HTTPS_CERT: '', DEV_HTTPS_KEY: '' },
      reuseExistingServer: false,
    },
  ],
});
