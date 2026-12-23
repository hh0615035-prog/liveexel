// Connects an evaluation session to a message port: the Web Worker's global scope in the browser,
// a fake one in tests.
import { isWorkbookMessage, type WorkerReply } from './protocol.js';
import { createEvaluationSession, systemClock, type EvaluationSession } from './session.js';

/** The part of a worker's global scope the host uses. */
export interface WorkerScope {
  readonly postMessage: (message: WorkerReply) => void;
  readonly addEventListener: (
    type: 'message',
    listener: (event: { readonly data: unknown }) => void,
  ) => void;
}

/** Answers each workbook the page sends with the new evaluation. Other messages are ignored. */
export const serveEvaluation = (
  scope: WorkerScope,
  session: EvaluationSession = createEvaluationSession(systemClock),
): void => {
  scope.addEventListener('message', (event) => {
    if (!isWorkbookMessage(event.data)) return;
    const reply = session.update(event.data.workbook);
    if (reply !== undefined) scope.postMessage(reply);
  });
};
