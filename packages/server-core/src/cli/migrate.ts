// Entry point of `pnpm db:migrate` (built to dist/cli/migrate.js). See ../scripts.ts.
import { createLogger } from '@livetables/logger';
import { migrateScript } from '../scripts.js';

await migrateScript({
  env: process.env,
  io: {
    writeError: (text) => {
      process.stderr.write(text);
    },
    exit: (code) => process.exit(code),
  },
  logger: createLogger({ name: 'migrate' }),
});
