// Test support only (excluded from the build): an AiProvider that records every request and
// answers with the next queued result (by default a short answer that used 100 + 20 tokens).
import type { AiProvider, ProviderRequest, ProviderResult } from '../ai/provider.js';

export const DEFAULT_AI_RESULT: ProviderResult = {
  status: 'ok',
  text: 'The workbook has one table.',
  truncated: false,
  usage: { input: 100, output: 20 },
};

export const createFakeAiProvider = () => {
  const requests: ProviderRequest[] = [];
  const queue: ProviderResult[] = [];
  const provider: AiProvider = {
    name: 'fake',
    complete: (request) => {
      requests.push(request);
      return Promise.resolve(queue.shift() ?? DEFAULT_AI_RESULT);
    },
  };
  /** The result of the next call. */
  const answerNext = (result: ProviderResult) => {
    queue.push(result);
  };
  return { provider, requests, answerNext };
};
