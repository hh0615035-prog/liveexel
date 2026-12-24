// Entry point of `pnpm db:seed` (built to dist/cli/seed.js). See ../scripts.ts.
import { createLogger } from '@livetables/logger';
import { seedScript } from '../scripts.js';

await seedScript({
  env: process.env,
  io: {
    writeError: (text) => {
      process.stderr.write(text);
    },
    exit: (code) => process.exit(code),
  },
  logger: createLogger({ name: 'seed' }),
});
