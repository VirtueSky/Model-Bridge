import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { conditions: ['@modelbridge/source'] },
  ssr: { resolve: { conditions: ['@modelbridge/source'] } },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'tests/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['tests/global-setup.ts'],
    testTimeout: 20000,
  },
});
