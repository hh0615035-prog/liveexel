// Error tracking (P48) for apps/api and apps/worker, and for the web app's reports the API
// receives. Every error is turned into a TrackedError with personal data and secrets scrubbed
// (contracts' scrubText / scrubValue) before any sink sees it, then handed to the sinks. The
// built-in sink writes it to the redacting log as one "error.captured" line; a hosted service
// (such as Sentry) would be another sink, which needs its SDK added as a dependency first.
import {
  maxErrorMessageChars,
  maxErrorStackChars,
  maxNameLength,
  scrubAndCut,
  scrubPath,
  scrubValue,
} from '@livetables/contracts';
import type { Logger } from '@livetables/logger';
import { METRICS, type Metrics } from './metrics.js';

export type ErrorSource = 'api' | 'web' | 'worker';

/** Where an error happened; every field is optional and scrubbed. */
export interface ErrorContext {
  readonly requestId?: string;
  readonly method?: string;
  /** A route pattern ("/workbooks/:id"), never a raw path with IDs or tokens. */
  readonly route?: string;
  /** A page path (web reports), without query or fragment. */
  readonly path?: string;
  /** What the code was doing ("run-cell job", "send emails"). */
  readonly operation?: string;
  readonly extra?: Readonly<Record<string, unknown>>;
}

/** An error as the sinks receive it: scrubbed, cut, and with a fingerprint to group repeats. */
export interface TrackedError {
  readonly source: ErrorSource;
  readonly name: string;
  readonly message: string;
  readonly stack?: string;
  readonly context: Readonly<Record<string, unknown>>;
  /** Same source, name and message (after scrubbing): the same error. */
  readonly fingerprint: string;
}

export type ErrorSink = (error: TrackedError) => void;

export interface ErrorTracker {
  /** Scrubs and reports one error. Never throws: a failing sink is ignored. */
  capture(error: unknown, source: ErrorSource, context?: ErrorContext): TrackedError;
  /** Reports an error already described by its parts (the web app's reports). */
  captureReport(
    report: { readonly name: string; readonly message: string; readonly stack?: string },
    source: ErrorSource,
    context?: ErrorContext,
  ): TrackedError;
}

const NAME = /^[A-Za-z_$][A-Za-z0-9_$.]*$/;

const nameOf = (error: unknown): string => {
  if (error instanceof Error && NAME.test(error.name)) return error.name.slice(0, maxNameLength);
  return error instanceof Error ? 'Error' : 'NonError';
};

const messageOf = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return typeof error;
};

/** A short, stable hash (FNV-1a, 32 bits) for grouping; not for security. */
const fingerprintOf = (text: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};

const contextOf = (context: ErrorContext): Record<string, unknown> => {
  const scrubbed: Record<string, unknown> = {};
  if (context.requestId !== undefined) scrubbed['requestId'] = context.requestId;
  if (context.method !== undefined) scrubbed['method'] = context.method;
  if (context.route !== undefined) scrubbed['route'] = scrubPath(context.route);
  if (context.path !== undefined) scrubbed['path'] = scrubPath(context.path);
  if (context.operation !== undefined) scrubbed['operation'] = scrubValue(context.operation);
  if (context.extra !== undefined) scrubbed['extra'] = scrubValue(context.extra);
  return scrubbed;
};

/** Describes an error for the sinks, scrubbed and cut to the report limits. */
export const trackedErrorOf = (
  parts: { readonly name: string; readonly message: string; readonly stack?: string | undefined },
  source: ErrorSource,
  context: ErrorContext = {},
): TrackedError => {
  const name = NAME.test(parts.name) ? parts.name.slice(0, maxNameLength) : 'Error';
  const message = scrubAndCut(parts.message, maxErrorMessageChars);
  return {
    source,
    name,
    message,
    ...(parts.stack === undefined ? {} : { stack: scrubAndCut(parts.stack, maxErrorStackChars) }),
    context: contextOf(context),
    fingerprint: fingerprintOf(`${source}\u0000${name}\u0000${message}`),
  };
};

/** The built-in sink: one "error.captured" line on the redacting log. */
export const logErrorSink =
  (logger: Logger): ErrorSink =>
  (error) => {
    logger.error(
      {
        event: 'error.captured',
        source: error.source,
        errorName: error.name,
        errorMessage: error.message,
        ...(error.stack === undefined ? {} : { errorStack: error.stack }),
        fingerprint: error.fingerprint,
        ...error.context,
      },
      'error captured',
    );
  };

export interface ErrorTrackerOptions {
  readonly sinks: readonly ErrorSink[];
  /** Counts errors_captured_total by source. */
  readonly metrics?: Metrics;
}

export const createErrorTracker = (options: ErrorTrackerOptions): ErrorTracker => {
  const deliver = (tracked: TrackedError): TrackedError => {
    options.metrics?.increment(METRICS.errorsCaptured, { source: tracked.source });
    for (const sink of options.sinks) {
      try {
        sink(tracked);
      } catch {
        // A broken sink must never hide the original error or crash the caller.
      }
    }
    return tracked;
  };
  return {
    capture: (error, source, context) =>
      deliver(
        trackedErrorOf(
          {
            name: nameOf(error),
            message: messageOf(error),
            ...(error instanceof Error && error.stack !== undefined ? { stack: error.stack } : {}),
          },
          source,
          context,
        ),
      ),
    captureReport: (report, source, context) => deliver(trackedErrorOf(report, source, context)),
  };
};
