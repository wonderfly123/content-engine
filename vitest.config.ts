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
    ],
    exclude: ['node_modules/**', '.next/**'],
  },
});
