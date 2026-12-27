// The Anthropic Messages API as an AiProvider, called with the runtime's fetch (no SDK: the
// repository adds no dependency for it). The API key goes only into the x-api-key header of
// requests to the fixed provider URL; it is never logged and never part of a result.
import { aiProviderTimeoutMs, maxAiProviderResponseBytes } from '@livetables/contracts';
import type { ReadableStreamReadResult } from 'node:stream/web';
import {
  NO_USAGE,
  type AiProvider,
  type ProviderFailure,
  type ProviderRequest,
  type ProviderResult,
} from './provider.js';

/** The Messages API endpoint. Fixed: no part of it comes from users or workbooks. */
export const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
/** API version header value. */
export const ANTHROPIC_VERSION = '2026-10-21';
/**
 * Server-side refusal fallbacks: when the model declines for safety, the API may re-run the
 * request on another model within the same call (`fallbacks: "default"`).
 */
export const ANTHROPIC_FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export interface AnthropicProviderOptions {
  /** AI_API_KEY. */
  readonly apiKey: string;
  /** The global fetch by default; tests pass a fake. */
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A token count: a whole number, never negative. */
const isTokenCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** An optional token count: absent or null is zero; anything else that is not a count is null. */
const optionalTokens = (value: unknown): number | null => {
  if (value === undefined || value === null) return 0;
  return isTokenCount(value) ? value : null;
};

interface MessageFields {
  readonly texts: readonly string[];
  readonly stopReason: string | null;
  readonly input: number;
  readonly output: number;
}

/**
 * The fields of a Messages API response the gateway reads, or null when they are missing or of
 * the wrong type. Other fields and other content block types are ignored.
 */
const messageFieldsOf = (body: unknown): MessageFields | null => {
  if (!isRecord(body) || !Array.isArray(body['content']) || !isRecord(body['usage'])) return null;
  const stopReason = body['stop_reason'];
  if (stopReason !== null && typeof stopReason !== 'string') return null;
  const usage = body['usage'];
  const cacheWrite = optionalTokens(usage['cache_creation_input_tokens']);
  const cacheRead = optionalTokens(usage['cache_read_input_tokens']);
  const input = usage['input_tokens'];
  const output = usage['output_tokens'];
  if (!isTokenCount(input) || !isTokenCount(output) || cacheWrite === null || cacheRead === null) {
    return null;
  }
  const texts: string[] = [];
  for (const block of body['content']) {
    if (!isRecord(block) || typeof block['type'] !== 'string') return null;
    if (block['type'] !== 'text') continue;
    if (typeof block['text'] !== 'string') return null;
    texts.push(block['text']);
  }
  return { texts, stopReason, input: input + cacheWrite + cacheRead, output };
};

/** The body as text, or null once it grows past `maxBytes` (the rest is not read) or is not bytes. */
const readBounded = async (response: Response, maxBytes: number): Promise<string | null> => {
  const length = Number(response.headers.get('content-length') ?? '0');
  if (length > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const read: ReadableStreamReadResult<unknown> = await reader.read();
    if (read.done) break;
    const chunk = read.value;
    if (!(chunk instanceof Uint8Array)) {
      await reader.cancel();
      return null;
    }
    size += chunk.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
};

const failed = (reason: ProviderFailure, httpStatus?: number): ProviderResult => ({
  status: 'failed',
  reason,
  ...(httpStatus === undefined ? {} : { httpStatus }),
  usage: NO_USAGE,
});

/** The provider result of a parsed Messages API response. */
export const resultOfMessage = (body: unknown): ProviderResult => {
  const fields = messageFieldsOf(body);
  if (fields === null) return failed('invalid_response');
  const tokens = { input: fields.input, output: fields.output };
  if (fields.stopReason === 'refusal') return { status: 'refused', usage: tokens };
  return {
    status: 'ok',
    text: fields.texts.join(''),
    truncated: fields.stopReason === 'max_tokens',
    usage: tokens,
  };
};

export const createAnthropicProvider = (options: AnthropicProviderOptions): AiProvider => {
  const send = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? aiProviderTimeoutMs;
  const maxBytes = options.maxResponseBytes ?? maxAiProviderResponseBytes;
  return {
    name: 'anthropic',
    complete: async (request: ProviderRequest): Promise<ProviderResult> => {
      const body = JSON.stringify({
        model: request.model,
        max_tokens: request.maxOutputTokens,
        system: request.system,
        messages: [{ role: 'user', content: request.prompt }],
        output_config: { effort: request.effort },
        fallbacks: 'default',
      });
      let response: Response;
      try {
        response = await send(ANTHROPIC_MESSAGES_URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': options.apiKey,
            'anthropic-version': ANTHROPIC_VERSION,
            'anthropic-beta': ANTHROPIC_FALLBACK_BETA,
          },
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        return failed(
          error instanceof DOMException && error.name === 'TimeoutError' ? 'timeout' : 'network',
        );
      }
      if (!response.ok) {
        // The error body is not read: it is not needed, and it is never logged.
        await response.body?.cancel();
        return failed('http', response.status);
      }
      let text: string | null;
      try {
        text = await readBounded(response, maxBytes);
      } catch (error) {
        return failed(
          error instanceof DOMException && error.name === 'TimeoutError' ? 'timeout' : 'network',
        );
      }
      if (text === null) return failed('too_large');
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return failed('invalid_response');
      }
      return resultOfMessage(json);
    },
  };
};
