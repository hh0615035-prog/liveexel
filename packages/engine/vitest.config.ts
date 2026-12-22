import { defineConfig } from 'vitest/config';

// Tests use workspace packages from source (the `livetables-source` export condition), so they
// need no prior build. Conditions, not path aliases: the engine may not import Node builtins.
const sourceConditions = ['livetables-source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions: sourceConditions },
  ssr: { resolve: { conditions: sourceConditions } },
});
