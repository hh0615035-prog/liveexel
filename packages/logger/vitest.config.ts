import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Tests use workspace packages from source, so they need no prior build.
export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@livetables\/contracts$/,
        replacement: fileURLToPath(
          new URL('../../packages/contracts/src/index.ts', import.meta.url),
        ),
      },
    ],
  },
});
