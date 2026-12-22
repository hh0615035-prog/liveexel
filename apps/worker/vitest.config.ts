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
        find: /^@livetables\/logger$/,
        replacement: fileURLToPath(new URL('../../packages/logger/src/index.ts', import.meta.url)),
      },
    ],
  },
});
