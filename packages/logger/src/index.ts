// Server-side structured logger (pino) with secret redaction. Only apps/api, apps/worker and
// packages/server-core may import this package (see tooling/eslint-boundaries.js).
import pino from 'pino';
import { redactLine } from './redact.js';

export {
  REDACTED,
  REDACTED_EMAIL,
  STRING_CUT_MARKER,
  TRUNCATED,
  UNPARSABLE_LINE_MESSAGE,
  isRemovedKey,
  isSecretKey,
  redactLine,
  redactString,
  redactValue,
} from './redact.js';

export type Logger = pino.Logger;
export type LogLevel = pino.LevelWithSilent;

/** Where finished, already redacted log lines go (stdout in production, an array in tests). */
export interface LogDestination {
  write(line: string): unknown;
}

export interface CreateLoggerOptions {
  /** Service name, written as `name` on every line (`api`, `worker`). */
  readonly name: string;
  /** Lowest level written. Default `info`. */
  readonly level?: LogLevel;
  /** Defaults to synchronous stdout, so no line is lost when the process exits. */
  readonly destination?: LogDestination;
}

/**
 * Wraps `target` so every line pino writes is redacted before it reaches `target`. Redaction
 * runs on the final line, so message, child bindings, merged objects and serialized errors are
 * all covered and no code path can skip it.
 */
export const createRedactingDestination = (target: LogDestination): pino.DestinationStream => ({
  write: (chunk: string): void => {
    for (const line of chunk.split('\n')) {
      if (line.length > 0) target.write(redactLine(line));
    }
  },
});

/** Creates a JSON logger whose output is always redacted (see `redactValue`). */
export const createLogger = (options: CreateLoggerOptions): Logger => {
  const target = options.destination ?? pino.destination({ dest: 1, sync: true });
  return pino(
    {
      name: options.name,
      level: options.level ?? 'info',
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    createRedactingDestination(target),
  );
};
