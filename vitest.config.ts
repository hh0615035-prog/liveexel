import { defineConfig } from 'vitest/config';

// Root-level tests only (repository tooling). Each package runs its own tests via `pnpm -r test`.
export default defineConfig({
  test: {
    include: ['tooling/**/*.test.ts'],
  },
});
