import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@': resolve(__dirname, '.'),
    },
  },
  test: {
    environment: 'node',
    // No test may spawn a real ffmpeg for library tagging.
    env: { TAGGING_FFMPEG: '0', ALERT_EMAIL_TO: '', SMTP_HOST: '' },
    include: [
      'lib/**/__tests__/**/*.test.ts',
      'app/**/__tests__/**/*.test.ts',
      // The frames service's pure parts (workers/frames/src/plan.ts) against the app's own rules.
      'workers/frames/test/**/*.test.ts',
      // The render service's pure parts (workers/render/src), its contract against the app's verifier.
      'workers/render/test/**/*.test.ts',
    ],
    exclude: ['node_modules/**', '**/node_modules/**', '.next/**'],
  },
});
