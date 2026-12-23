import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  // Only VITE_PUBLIC_* variables reach the browser bundle. Must match PUBLIC_CLIENT_ENV_PREFIX
  // in packages/contracts/src/env.ts. Server variables must never be read here.
  envPrefix: 'VITE_PUBLIC_',
  resolve: {
    // Workspace packages are bundled and tested from source, so they need no prior build.
    alias: [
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
    ],
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    // Load the stylesheets as real text (tests check the design tokens in them).
    css: { include: [/\/src\/styles\/[^/]+\.css(\?.*)?$/] },
  },
});
