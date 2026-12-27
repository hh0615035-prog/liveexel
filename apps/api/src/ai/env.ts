import type { ApiEnv } from '@livetables/contracts/server-env';
import type { Logger } from '@livetables/logger';
import { createAnthropicProvider } from './anthropic.js';
import { AI_TASK_CONFIG } from './config.js';
import { createAiGateway, type AiGateway } from './gateway.js';
import type { AiStore } from './store.js';

export interface AiRuntime {
  readonly store: AiStore;
  readonly logger: Logger;
  /** Clock, epoch milliseconds. */
  readonly now: () => number;
  /** For requests to the AI provider; the global fetch by default. */
  readonly fetch?: typeof fetch;
}

/**
 * The AI gateway from the validated environment: null while FEATURE_AI is off (every AI route
 * then answers 404). With FEATURE_AI=true, parseApiEnv already required AI_API_KEY and
 * AI_DAILY_TOKEN_CAP.
 */
export const aiGatewayFromEnv = (env: ApiEnv, runtime: AiRuntime): AiGateway | null => {
  if (!env.FEATURE_AI) return null;
  if (env.AI_API_KEY === undefined || env.AI_DAILY_TOKEN_CAP === undefined) {
    throw new Error('FEATURE_AI=true requires AI_API_KEY and AI_DAILY_TOKEN_CAP');
  }
  return createAiGateway({
    provider: createAnthropicProvider({
      apiKey: env.AI_API_KEY,
      ...(runtime.fetch === undefined ? {} : { fetch: runtime.fetch }),
    }),
    store: runtime.store,
    dailyTokenCap: env.AI_DAILY_TOKEN_CAP,
    tasks: AI_TASK_CONFIG,
    now: runtime.now,
    logger: runtime.logger,
  });
};
