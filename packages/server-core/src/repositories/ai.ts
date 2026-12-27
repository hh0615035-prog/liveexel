// AI settings of a workspace and the AI gateway's token metering (P45). Settings and a member's
// own usage are limited to the actor's workspace and checked against the membership in the
// database. The service-wide daily total is the one number not tied to a workspace: the gateway
// compares it with AI_DAILY_TOKEN_CAP before every call, and it never says who used the tokens.
import { z } from 'zod';
import { ADMIN_ROLES, ANY_ROLE, actorIsMember, hasRole, type Actor } from '../actor.js';
import type { Database } from '../db/database.js';
import { sql } from '../db/sql.js';

/** A UTC calendar day, "2026-12-27". */
export const UsageDay = z.iso.date();
export type UsageDay = z.infer<typeof UsageDay>;

/** The UTC day of `epochMs`. */
export const usageDayOf = (epochMs: number): UsageDay =>
  UsageDay.parse(new Date(epochMs).toISOString().slice(0, 10));

export interface AiSettingsInfo {
  /** Redacted sample values may be sent to the model (off by default). */
  readonly includeSampleValues: boolean;
}

export interface AiTokens {
  readonly input: number;
  readonly output: number;
}

const SettingsRow = z.object({ sample: z.boolean() });
const UsageRow = z.object({
  input_tokens: z.coerce.number().int().min(0),
  output_tokens: z.coerce.number().int().min(0),
});
const TotalRow = z.object({ tokens: z.coerce.number().int().min(0) });

/** A token count from the provider: a whole number, never negative. */
const TokenCount = z.int().min(0);

export const createAiRepository = (db: Database) => ({
  /** The workspace's AI settings. Any role; null when not a member. */
  getAiSettings: async (actor: Actor): Promise<AiSettingsInfo | null> => {
    const [raw] = await db.query(sql`
      SELECT w.ai_sample_values AS sample FROM workspaces w
      WHERE w.id = ${actor.workspaceId} AND ${actorIsMember(actor, ANY_ROLE)}`);
    return raw === undefined ? null : { includeSampleValues: SettingsRow.parse(raw).sample };
  },

  /** Turns redacted sample values on or off for the workspace. Admins only. */
  setAiSettings: async (
    actor: Actor,
    settings: AiSettingsInfo,
  ): Promise<
    | { readonly status: 'saved'; readonly settings: AiSettingsInfo }
    | { readonly status: 'forbidden' }
  > => {
    if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
    const [raw] = await db.query(sql`
      UPDATE workspaces w SET ai_sample_values = ${settings.includeSampleValues}
      WHERE w.id = ${actor.workspaceId} AND ${actorIsMember(actor, ADMIN_ROLES)}
      RETURNING w.ai_sample_values AS sample`);
    if (raw === undefined) return { status: 'forbidden' };
    return { status: 'saved', settings: { includeSampleValues: SettingsRow.parse(raw).sample } };
  },

  /** The member's own tokens in the workspace on `day` (zero when none). Any role. */
  getAiUsage: async (actor: Actor, day: UsageDay): Promise<AiTokens> => {
    const [raw] = await db.query(sql`
      SELECT u.input_tokens, u.output_tokens FROM ai_usage u
      WHERE u.workspace_id = ${actor.workspaceId} AND u.user_id = ${actor.userId}
        AND u.day = ${UsageDay.parse(day)}::date AND ${actorIsMember(actor, ANY_ROLE)}`);
    if (raw === undefined) return { input: 0, output: 0 };
    const row = UsageRow.parse(raw);
    return { input: row.input_tokens, output: row.output_tokens };
  },

  /**
   * Adds the tokens of one provider call: always to the service's total of `day`, and to the
   * member's own usage while they are still a member (tokens spent are counted even if the
   * membership ended during the call).
   */
  recordAiUsage: async (actor: Actor, day: UsageDay, tokens: AiTokens): Promise<void> => {
    const date = UsageDay.parse(day);
    const input = TokenCount.parse(tokens.input);
    const output = TokenCount.parse(tokens.output);
    await db.transaction(async (tx) => {
      await tx.query(sql`
        INSERT INTO ai_daily_usage AS d (day, tokens) VALUES (${date}::date, ${input + output})
        ON CONFLICT (day) DO UPDATE SET tokens = d.tokens + EXCLUDED.tokens`);
      await tx.query(sql`
        INSERT INTO ai_usage AS u (workspace_id, user_id, day, input_tokens, output_tokens, calls)
        SELECT ${actor.workspaceId}, ${actor.userId}, ${date}::date, ${input}, ${output}, 1
        FROM members m
        WHERE m.workspace_id = ${actor.workspaceId} AND m.user_id = ${actor.userId}
        ON CONFLICT (workspace_id, user_id, day) DO UPDATE SET
          input_tokens = u.input_tokens + EXCLUDED.input_tokens,
          output_tokens = u.output_tokens + EXCLUDED.output_tokens,
          calls = u.calls + 1`);
    });
  },

  /** Tokens the whole service used on `day`: what AI_DAILY_TOKEN_CAP limits. */
  serviceAiTokens: async (day: UsageDay): Promise<number> => {
    const [raw] = await db.query(sql`
      SELECT d.tokens FROM ai_daily_usage d WHERE d.day = ${UsageDay.parse(day)}::date`);
    return raw === undefined ? 0 : TotalRow.parse(raw).tokens;
  },
});

export type AiRepository = ReturnType<typeof createAiRepository>;
