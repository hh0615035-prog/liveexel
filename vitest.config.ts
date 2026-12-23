import { defineConfig } from 'vitest/config';

// Root-level tests only (repository tooling). Each package runs its own tests via `pnpm -r test`.
export default defineConfig({
  test: {
    include: ['tooling/**/*.test.ts'],
    // The ESLint checks start ESLint with typed linting: the first test of a file takes about
    // 3.5 s on an idle machine and went past Vitest's default 5 s under load.
    testTimeout: 30_000,
  },
});
