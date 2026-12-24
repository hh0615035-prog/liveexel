import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const source = (path: string): string => fileURLToPath(new URL(`../${path}`, import.meta.url));

// Tests use workspace packages from source, so they need no prior build.
export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@livetables\/contracts\/server-env$/,
        replacement: source('contracts/src/server-env.ts'),
      },
      { find: /^@livetables\/contracts$/, replacement: source('contracts/src/index.ts') },
      { find: /^@livetables\/logger$/, replacement: source('logger/src/index.ts') },
    ],
  },
  test: {
    // The database tests share one database: run test files one after another.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
