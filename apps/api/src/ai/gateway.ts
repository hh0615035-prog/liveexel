// The AI gateway (P45): the only way the API calls a model. Before every call it checks the
// service's daily token cap (AI_DAILY_TOKEN_CAP, one UTC day, the whole service); after every
// call it meters the provider's token usage against the member and the service. Logs carry the
// task, the model, the outcome and token counts only: never the prompt, the answer or the key.
import { maxAiAnswerChars, type AiTask, type RequestId } from '@livetables/contracts';
import type { Logger } from '@livetables/logger';
import { usageDayOf, type Actor } from '@livetables/server-core';
import type { AiTaskConfig } from './config.js';
import { SYSTEM_PROMPTS } from './prompt.js';
import { NO_USAGE, type AiProvider, type ProviderResult, type ProviderUsage } from './provider.js';
import type { AiStore } from './store.js';

export interface AiGatewayDeps {
  readonly provider: AiProvider;
  readonly store: Pick<AiStore, 'recordAiUsage' | 'serviceAiTokens'>;
  /** AI_DAILY_TOKEN_CAP: input plus output tokens of the whole service per UTC day. */
  readonly dailyTokenCap: number;
  readonly tasks: Readonly<Record<AiTask, AiTaskConfig>>;
  /** Clock, epoch milliseconds: the UTC day of the metering. */
  readonly now: () => number;
  readonly logger: Logger;
}

export type GatewayResult =
  | {
      readonly status: 'ok';
      /** Plain text for the member, cut at maxAiAnswerChars. Never executed or applied. */
      readonly text: string;
      readonly truncated: boolean;
      readonly tokens: ProviderUsage;
    }
  /** The service's daily cap is reached: no call was made. */
  | { readonly status: 'cap_reached' }
  | { readonly status: 'refused'; readonly tokens: ProviderUsage }
  | { readonly status: 'failed'; readonly tokens: ProviderUsage };

export interface AiGateway {
  /** Whether the service may still make AI calls today (the daily cap is not reached). */
  available(): Promise<boolean>;
  /**
   * Runs `task` for `actor` with `prompt`, the user message built by prompt.ts (data blocks
   * only). The system prompt and the model come from the server.
   */
  run(actor: Actor, task: AiTask, prompt: string, requestId: RequestId): Promise<GatewayResult>;
}

export const createAiGateway = (deps: AiGatewayDeps): AiGateway => {
  if (!Number.isSafeInteger(deps.dailyTokenCap) || deps.dailyTokenCap < 1) {
    throw new RangeError('the daily AI token cap must be a positive whole number');
  }
  const available = async (): Promise<boolean> =>
    (await deps.store.serviceAiTokens(usageDayOf(deps.now()))) < deps.dailyTokenCap;

  return {
    available,
    run: async (actor, task, prompt, requestId) => {
      const config = deps.tasks[task];
      const log = { requestId, task, model: config.model, provider: deps.provider.name };
      if (!(await available())) {
        deps.logger.warn({ ...log, outcome: 'cap_reached' }, 'AI call refused: daily token cap');
        return { status: 'cap_reached' };
      }
      const day = usageDayOf(deps.now());
      let result: ProviderResult;
      try {
        result = await deps.provider.complete({
          model: config.model,
          system: SYSTEM_PROMPTS[task],
          prompt,
          maxOutputTokens: config.maxOutputTokens,
          effort: config.effort,
        });
      } catch {
        // Providers report failures as results; a thrown error is treated alike, and its
        // message (which might quote the request) is not logged.
        result = { status: 'failed', reason: 'network', usage: NO_USAGE };
      }
      const tokens = result.usage;
      if (tokens.input + tokens.output > 0) await deps.store.recordAiUsage(actor, day, tokens);
      // Not named like "tokens": the log redaction masks such fields.
      const counts = { usageIn: tokens.input, usageOut: tokens.output };
      switch (result.status) {
        case 'ok': {
          const cut = result.text.length > maxAiAnswerChars;
          deps.logger.info(
            { ...log, ...counts, outcome: 'ok', truncated: result.truncated || cut },
            'AI call',
          );
          return {
            status: 'ok',
            text: cut ? result.text.slice(0, maxAiAnswerChars) : result.text,
            truncated: result.truncated || cut,
            tokens,
          };
        }
        case 'refused':
          deps.logger.info({ ...log, ...counts, outcome: 'refused' }, 'AI call');
          return { status: 'refused', tokens };
        case 'failed':
          deps.logger.warn(
            {
              ...log,
              ...counts,
              outcome: 'failed',
              reason: result.reason,
              ...(result.httpStatus === undefined ? {} : { httpStatus: result.httpStatus }),
            },
            'AI call failed',
          );
          return { status: 'failed', tokens };
      }
    },
  };
};
