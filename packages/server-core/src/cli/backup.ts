// Entry point of `pnpm db:backup` (built to dist/cli/backup.js). See ../scripts.ts.
import { createLogger } from '@livetables/logger';
import { backupScript } from '../scripts.js';

await backupScript({
  env: process.env,
  io: {
    writeError: (text) => {
      process.stderr.write(text);
    },
    exit: (code) => process.exit(code),
  },
  logger: createLogger({ name: 'backup' }),
});
