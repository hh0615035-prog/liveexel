// The secrets vault as the API exposes it (apps/api/src/secrets/routes.ts). A secret's value goes
// one way only: the browser sends it when creating or replacing a secret, and no response ever
// carries it back, not even right after creation (AGENTS.md invariant 3). Responses list
// metadata only; schemas refer to a secret by its id, a secretRef.
import { z } from 'zod';
import { SecretRef } from './ids.js';
import { maxNameLength, maxSecretValueLength } from './limits.js';
import { UtcDateTime } from './values.js';

/** A secret's display name, unique in its workspace (surrounding spaces are dropped). */
export const SecretName = z.string().trim().min(1).max(maxNameLength);

/** A secret's value as typed: sent to the API, never returned. */
export const SecretValue = z.string().min(1).max(maxSecretValueLength);

/** Body of `POST /secrets`. */
export const CreateSecretRequest = z.object({ name: SecretName, value: SecretValue }).strict();
export type CreateSecretRequest = z.infer<typeof CreateSecretRequest>;

/** Body of `PUT /secrets/:id`: a new value; the name stays. */
export const ReplaceSecretRequest = z.object({ value: SecretValue }).strict();
export type ReplaceSecretRequest = z.infer<typeof ReplaceSecretRequest>;

/** What anyone may know about a secret: never its value. */
export const SecretSummary = z
  .object({
    id: SecretRef,
    name: z.string().min(1).max(maxNameLength),
    createdAt: UtcDateTime,
    /** When the value was last set (created or replaced). */
    updatedAt: UtcDateTime,
    /** When the proxy or the worker last used it; null when never. */
    lastUsedAt: UtcDateTime.nullable(),
  })
  .strict();
export type SecretSummary = z.infer<typeof SecretSummary>;

/** Data of `GET /secrets`: the workspace's secrets, by name. */
export const SecretList = z.object({ secrets: z.array(SecretSummary) }).strict();
export type SecretList = z.infer<typeof SecretList>;

/** Data of `DELETE /secrets/:id`. */
export const DeletedSecret = z.object({ id: SecretRef, deleted: z.literal(true) }).strict();
export type DeletedSecret = z.infer<typeof DeletedSecret>;
