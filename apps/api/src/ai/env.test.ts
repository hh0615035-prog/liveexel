import { parseApiEnv } from '@livetables/contracts/server-env';
import { RequestId, UserId, WorkspaceId } from '@livetables/contracts';
import { createLogger } from '@livetables/logger';
import { describe, expect, it } from 'vitest';
import { createMemoryAiStore } from '../testing/memory-ai-store.js';
import { ANTHROPIC_MESSAGES_URL } from './anthropic.js';
import { aiGatewayFromEnv } from './env.js';

const KEY = 'ai-env-test-key-0000'; // secret-scan:allow test value, not a real key

const base = {
  PUBLIC_APP_URL: 'https://app.example.com',
  DATABASE_URL: 'postgres://livetables:local-only@localhost:5432/livetables',
  CORS_ALLOWED_ORIGINS: 'https://app.example.com',
  NODE_ENV: 'development',
  SESSION_SECRET: 's'.repeat(40),
  /** A well-formed vault key (43 base64 characters), not a real key. */
  SECRET_KEY_V1: 'k'.repeat(43),
};

const runtime = (lines: string[] = [], sent: { url: string; init: RequestInit }[] = []) => ({
  store: createMemoryAiStore().store,
  logger: createLogger({ name: 'api', destination: { write: (line: string) => lines.push(line) } }),
  now: () => Date.UTC(2026, 11, 27),
  fetch: (input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: input instanceof Request ? input.url : input.toString(), init: init ?? {} });
    return Promise.resolve(
      new Response(
        JSON.stringify({
          content: [{ type: 'text', text: 'ok' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 3, output_tokens: 4 },
        }),
        { status: 200 },
      ),
    );
  },
});

describe('aiGatewayFromEnv', () => {
  it('has no gateway while FEATURE_AI is off', () => {
    expect(aiGatewayFromEnv(parseApiEnv(base), runtime())).toBeNull();
  });

  it('builds the provider from AI_API_KEY and keeps the key out of the logs', async () => {
    const lines: string[] = [];
    const sent: { url: string; init: RequestInit }[] = [];
    const env = parseApiEnv({
      ...base,
      FEATURE_AI: 'true',
      AI_API_KEY: KEY,
      AI_DAILY_TOKEN_CAP: '5',
    });
    const gateway = aiGatewayFromEnv(env, runtime(lines, sent));
    expect(gateway).not.toBeNull();
    const actor = {
      userId: UserId.parse('u-1'),
      workspaceId: WorkspaceId.parse('ws-1'),
      role: 'admin' as const,
    };
    const result = await gateway?.run(actor, 'explainWorkbook', 'p', RequestId.parse('r-1'));
    expect(result).toMatchObject({ status: 'ok', tokens: { input: 3, output: 4 } });
    expect(sent[0]?.url).toBe(ANTHROPIC_MESSAGES_URL);
    expect(new Headers(sent[0]?.init.headers).get('x-api-key')).toBe(KEY);
    // 7 tokens used, the cap is 5: the next call is refused.
    expect(await gateway?.available()).toBe(false);
    expect(lines.join('\n')).not.toContain(KEY);
  });

  it('refuses FEATURE_AI=true without its variables even if validation was skipped', () => {
    const env = { ...parseApiEnv(base), FEATURE_AI: true };
    expect(() => aiGatewayFromEnv(env, runtime())).toThrow(/AI_API_KEY/);
  });
});
