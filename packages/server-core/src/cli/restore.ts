// Entry point of `pnpm db:restore <file>` (built to dist/cli/restore.js). See ../scripts.ts.
import { createLogger } from '@livetables/logger';
import { restoreScript } from '../scripts.js';

await restoreScript(
  {
    env: process.env,
    io: {
      writeError: (text) => {
        process.stderr.write(text);
      },
      exit: (code) => process.exit(code),
    },
    logger: createLogger({ name: 'restore' }),
  },
  process.argv[2],
);
