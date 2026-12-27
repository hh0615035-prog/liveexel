// Error tracking of the web app (P48): uncaught errors, unhandled promise rejections and render
// errors are sent to the API (POST /client-errors), never to a third party. Each report is
// scrubbed of personal data here (and again by the API): no query string or fragment of the page
// (they may carry tokens), no email addresses, IP addresses, long numbers or tokens. At most
// maxClientErrorReportsPerPage distinct errors are sent per page load; a repeat is not sent.
import {
  ClientErrorReport,
  maxClientErrorReportsPerPage,
  maxErrorMessageChars,
  maxErrorStackChars,
  maxNameLength,
  scrubAndCut,
  scrubPath,
  type ClientErrorKind,
} from '@livetables/contracts';

const NAME = /^[A-Za-z_$][A-Za-z0-9_$.]*$/;

const nameOf = (error: unknown): string =>
  error instanceof Error && NAME.test(error.name)
    ? error.name.slice(0, maxNameLength)
    : error instanceof Error
      ? 'Error'
      : 'NonError';

/** Only an Error's own message or a plain string: never the content of another value. */
const messageOf = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return typeof error;
};

/** The page path as the report may carry it: no query, no fragment, no whitespace. */
export const reportPathOf = (pathname: string): string => {
  const path = scrubPath(pathname).replace(/\s/g, '');
  return path.startsWith('/') ? path : '/';
};

/** The scrubbed report of one error, or null when it cannot be described. */
export const clientErrorReportOf = (
  error: unknown,
  kind: ClientErrorKind,
  pathname: string,
  at: Date,
): ClientErrorReport | null => {
  const stack = error instanceof Error ? error.stack : undefined;
  const parsed = ClientErrorReport.safeParse({
    kind,
    name: nameOf(error),
    message: scrubAndCut(messageOf(error), maxErrorMessageChars),
    ...(stack === undefined ? {} : { stack: scrubAndCut(stack, maxErrorStackChars) }),
    path: reportPathOf(pathname),
    occurredAt: at.toISOString(),
  });
  return parsed.success ? parsed.data : null;
};

export interface ErrorReporterDeps {
  /** Sends one report; a failure is ignored (reporting must never cause more errors). */
  readonly send: (report: ClientErrorReport) => Promise<unknown>;
  /** The current page path (location.pathname). */
  readonly pathname: () => string;
  readonly now: () => Date;
  /** maxClientErrorReportsPerPage by default. */
  readonly maxReports?: number;
}

export interface ErrorReporter {
  /** Reports `error` unless the same one was reported already or the page's budget is spent. */
  report(error: unknown, kind: ClientErrorKind): void;
}

export const createErrorReporter = (deps: ErrorReporterDeps): ErrorReporter => {
  const seen = new Set<string>();
  const max = deps.maxReports ?? maxClientErrorReportsPerPage;
  return {
    report: (error, kind) => {
      if (seen.size >= max) return;
      let report: ClientErrorReport | null;
      try {
        report = clientErrorReportOf(error, kind, deps.pathname(), deps.now());
      } catch {
        return;
      }
      if (report === null) return;
      const key = `${report.name}\u0000${report.message}`;
      if (seen.has(key)) return;
      seen.add(key);
      deps.send(report).catch(() => undefined);
    },
  };
};

/** What the global handlers listen on (the window in the browser). */
export type ErrorEventTarget = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

const errorOfEvent = (event: Event): unknown =>
  'error' in event && event.error !== null && event.error !== undefined
    ? event.error
    : 'message' in event
      ? event.message
      : undefined;

const reasonOfEvent = (event: Event): unknown => ('reason' in event ? event.reason : undefined);

/**
 * Reports uncaught errors ("error") and unhandled promise rejections ("unhandledrejection") of
 * `target`. Returns a function that removes the listeners.
 */
export const installErrorHandlers = (
  target: ErrorEventTarget,
  reporter: ErrorReporter,
): (() => void) => {
  const onError = (event: Event) => {
    reporter.report(errorOfEvent(event), 'error');
  };
  const onRejection = (event: Event) => {
    reporter.report(reasonOfEvent(event), 'unhandledRejection');
  };
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
};
