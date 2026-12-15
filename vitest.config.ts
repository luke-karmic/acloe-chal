import { defineConfig } from 'vitest/config';

// Plain Node tests.
//
//   unit         no network, no database: `pnpm test`
//   integration  needs Postgres (docker compose up -d): `pnpm test:integration`
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: 'node',
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['tests/**/*.test.ts'],
          exclude: ['tests/integration/**'],
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          // One database, shared: files run one after another.
          fileParallelism: false,
        },
      },
    ],
  },
});
