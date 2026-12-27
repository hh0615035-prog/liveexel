import { describe, expect, it } from 'vitest';
import {
  ANTHROPIC_FALLBACK_BETA,
  ANTHROPIC_MESSAGES_URL,
  ANTHROPIC_VERSION,
  createAnthropicProvider,
  resultOfMessage,
} from './anthropic.js';
import type { ProviderRequest } from './provider.js';

const KEY = 'ai-test-key-do-not-use'; // secret-scan:allow test value, not a real key

const request: ProviderRequest = {
  model: 'claude-opus-5-5',
  system: 'service rules',
  prompt: '<data kind="question">\n"hi"\n</data>',
  maxOutputTokens: 1000,
  effort: 'medium',
};

const message = (overrides: Record<string, unknown> = {}) => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-5',
  content: [
    { type: 'thinking', thinking: '' },
    { type: 'text', text: 'Two ' },
    { type: 'text', text: 'tables.' },
  ],
  stop_reason: 'end_turn',
  usage: {
    input_tokens: 40,
    output_tokens: 12,
    cache_creation_input_tokens: 5,
    cache_read_input_tokens: 3,
  },
  ...overrides,
});

/** A fetch that records its calls and answers with `respond`. */
const fakeFetch = (respond: () => Response | Promise<Response>) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const send: typeof fetch = (input, init) => {
    calls.push({ url: input instanceof Request ? input.url : input.toString(), init: init ?? {} });
    return Promise.resolve(respond());
  };
  return { send, calls };
};

/** The body of a recorded request, when it was a string. */
const bodyText = (body: unknown): string => (typeof body === 'string' ? body : '');

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('Anthropic provider', () => {
  it('posts one Messages API request with the key in its header only', async () => {
    const { send, calls } = fakeFetch(() => json(message()));
    const provider = createAnthropicProvider({ apiKey: KEY, fetch: send });
    const result = await provider.complete(request);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(ANTHROPIC_MESSAGES_URL);
    expect(call?.init.method).toBe('POST');
    expect(call?.init.redirect).toBe('error');
    const headers = new Headers(call?.init.headers);
    expect(headers.get('x-api-key')).toBe(KEY);
    expect(headers.get('anthropic-version')).toBe(ANTHROPIC_VERSION);
    expect(headers.get('anthropic-beta')).toBe(ANTHROPIC_FALLBACK_BETA);
    expect(headers.get('content-type')).toBe('application/json');
    const body: unknown = JSON.parse(bodyText(call?.init.body));
    expect(body).toEqual({
      model: 'claude-opus-5-5',
      max_tokens: 1000,
      system: 'service rules',
      messages: [{ role: 'user', content: request.prompt }],
      output_config: { effort: 'medium' },
      fallbacks: 'default',
    });
    expect(bodyText(call?.init.body)).not.toContain(KEY);
    expect(result).toEqual({
      status: 'ok',
      text: 'Two tables.',
      truncated: false,
      usage: { input: 48, output: 12 },
    });
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it('counts the tokens of a refusal', () => {
    expect(resultOfMessage(message({ stop_reason: 'refusal', content: [] }))).toEqual({
      status: 'refused',
      usage: { input: 48, output: 12 },
    });
  });

  it('marks an answer cut at the token limit', () => {
    expect(resultOfMessage(message({ stop_reason: 'max_tokens' }))).toMatchObject({
      status: 'ok',
      truncated: true,
    });
  });

  it('accepts unknown fields and block types, but not wrong usage', () => {
    expect(
      resultOfMessage(
        message({ extra: 1, content: [{ type: 'fallback' }, { type: 'text', text: 'A' }] }),
      ),
    ).toMatchObject({ status: 'ok', text: 'A' });
    for (const usage of [
      { input_tokens: -1, output_tokens: 0 },
      { input_tokens: 1.5, output_tokens: 0 },
      { input_tokens: '3', output_tokens: 0 },
      { output_tokens: 0 },
    ]) {
      expect(resultOfMessage(message({ usage }))).toEqual({
        status: 'failed',
        reason: 'invalid_response',
        usage: { input: 0, output: 0 },
      });
    }
    expect(resultOfMessage(null)).toMatchObject({ status: 'failed' });
    expect(resultOfMessage(message({ content: [{ type: 'text' }] }))).toMatchObject({
      status: 'failed',
    });
  });

  it('reports an HTTP error by status, without its body', async () => {
    const { send } = fakeFetch(() =>
      json({ type: 'error', error: { type: 'overloaded_error', message: 'echo: hi' } }, 529),
    );
    const result = await createAnthropicProvider({ apiKey: KEY, fetch: send }).complete(request);
    expect(result).toEqual({
      status: 'failed',
      reason: 'http',
      httpStatus: 529,
      usage: { input: 0, output: 0 },
    });
  });

  it('reports network errors, timeouts, bad JSON and oversized answers', async () => {
    const reject =
      (error: Error): typeof fetch =>
      () =>
        Promise.reject(error);
    expect(
      await createAnthropicProvider({ apiKey: KEY, fetch: reject(new TypeError('down')) }).complete(
        request,
      ),
    ).toMatchObject({ status: 'failed', reason: 'network' });
    expect(
      await createAnthropicProvider({
        apiKey: KEY,
        fetch: reject(new DOMException('slow', 'TimeoutError')),
      }).complete(request),
    ).toMatchObject({ status: 'failed', reason: 'timeout' });
    const notJson = fakeFetch(() => new Response('<html>', { status: 200 }));
    expect(
      await createAnthropicProvider({ apiKey: KEY, fetch: notJson.send }).complete(request),
    ).toMatchObject({ status: 'failed', reason: 'invalid_response' });
    const big = fakeFetch(() =>
      json(message({ content: [{ type: 'text', text: 'x'.repeat(500) }] })),
    );
    expect(
      await createAnthropicProvider({
        apiKey: KEY,
        fetch: big.send,
        maxResponseBytes: 200,
      }).complete(request),
    ).toMatchObject({ status: 'failed', reason: 'too_large' });
    const declared = fakeFetch(
      () => new Response('{}', { status: 200, headers: { 'content-length': '999999999' } }),
    );
    expect(
      await createAnthropicProvider({ apiKey: KEY, fetch: declared.send }).complete(request),
    ).toMatchObject({ status: 'failed', reason: 'too_large' });
  });
});
