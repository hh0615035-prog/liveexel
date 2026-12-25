import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Tests use workspace packages from source, so they need no prior build.
export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@livetables\/contracts\/server-env$/,
        replacement: fileURLToPath(
          new URL('../../packages/contracts/src/server-env.ts', import.meta.url),
        ),
      },
      {
        find: /^@livetables\/contracts$/,
        replacement: fileURLToPath(
          new URL('../../packages/contracts/src/index.ts', import.meta.url),
        ),
      },
      {
        find: /^@livetables\/engine$/,
        replacement: fileURLToPath(new URL('../../packages/engine/src/index.ts', import.meta.url)),
      },
      {
        find: /^@livetables\/logger$/,
        replacement: fileURLToPath(new URL('../../packages/logger/src/index.ts', import.meta.url)),
      },
      {
        find: /^@livetables\/server-core\/proxy$/,
        replacement: fileURLToPath(
          new URL('../../packages/server-core/src/proxy/index.ts', import.meta.url),
        ),
      },
      {
        find: /^@livetables\/server-core$/,
        replacement: fileURLToPath(
          new URL('../../packages/server-core/src/index.ts', import.meta.url),
        ),
      },
    ],
  },
  test: {
    // The database test shares the test database with packages/server-core (and starts pg-boss).
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
