import type { AiEffort } from './config.js';

/** What the gateway sends to a provider: one system prompt and one user message. */
export interface ProviderRequest {
  readonly model: string;
  /** Instructions of the service (never user data). */
  readonly system: string;
  /** The user message: delimited data blocks and the task's instruction (see prompt.ts). */
  readonly prompt: string;
  readonly maxOutputTokens: number;
  readonly effort: AiEffort;
}

/** Tokens of one call, from the provider's usage data. */
export interface ProviderUsage {
  readonly input: number;
  readonly output: number;
}

export const NO_USAGE: ProviderUsage = Object.freeze({ input: 0, output: 0 });

/** Why a call failed. Never carries the provider's response text (it may echo the prompt). */
export type ProviderFailure = 'timeout' | 'network' | 'http' | 'invalid_response' | 'too_large';

export type ProviderResult =
  | {
      readonly status: 'ok';
      /** The model's text, as is: shown to the member as plain text, never executed. */
      readonly text: string;
      /** The model stopped at its output token limit. */
      readonly truncated: boolean;
      readonly usage: ProviderUsage;
    }
  /** The model declined (safety); its tokens are still counted. */
  | { readonly status: 'refused'; readonly usage: ProviderUsage }
  | {
      readonly status: 'failed';
      readonly reason: ProviderFailure;
      /** The provider's HTTP status, for `http`. */
      readonly httpStatus?: number;
      readonly usage: ProviderUsage;
    };

/**
 * An AI provider. Implementations never throw: every problem is a `failed` result, so the
 * gateway can always meter and log the call the same way.
 */
export interface AiProvider {
  /** Short provider name for logs ("anthropic"). */
  readonly name: string;
  complete(request: ProviderRequest): Promise<ProviderResult>;
}
