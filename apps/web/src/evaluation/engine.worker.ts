// The Web Worker the engine runs in, so a long recompute never blocks the page.
import { serveEvaluation } from './worker-host.js';

serveEvaluation({
  postMessage: (message) => {
    self.postMessage(message);
  },
  addEventListener: (type, listener) => {
    self.addEventListener(type, listener);
  },
});
