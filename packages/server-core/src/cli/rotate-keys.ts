// Entry point of `pnpm secrets:rotate` (built to dist/cli/rotate-keys.js). See ../scripts.ts.
import { createLogger } from '@livetables/logger';
import { rotateKeysScript } from '../scripts.js';

await rotateKeysScript({
  env: process.env,
  io: {
    writeError: (text) => {
      process.stderr.write(text);
    },
    exit: (code) => process.exit(code),
  },
  logger: createLogger({ name: 'rotate-keys' }),
});
