import {
  CreateSecretRequest,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKey,
  ReplaceSecretRequest,
  SecretRef,
  maxSecretValueLength,
  type DeletedSecret,
  type SecretList,
  type SecretSummary,
} from '@livetables/contracts';
import { ADMIN_ROLES, ANY_ROLE, type Actor, type SecretInfo } from '@livetables/server-core';
import type { Context, Hono } from 'hono';
import type { AppEnv } from '../app-env.js';
import { sha256Hex } from '../auth/crypto.js';
import type { Guards } from '../auth/guards.js';
import { limitBody } from '../middleware/body-limit.js';
import { hasIdempotencyKey, readJsonBody } from '../request-body.js';
import { errorResponse, successResponse } from '../respond.js';
import { failure, runIdempotent, success, type IdempotencyStore } from '../workbooks/idempotent.js';
import type { SecretStore } from './store.js';

export interface SecretRouteDeps {
  readonly store: SecretStore;
  readonly guards: Guards;
  /** Idempotency-Keys of DELETE (the workbook store keeps them). */
  readonly idempotency: IdempotencyStore;
}

/**
 * Largest request body: a value of maxSecretValueLength characters, each at most 6 bytes once
 * JSON-escaped (`\uXXXX`), plus room for the name and the JSON around them.
 */
export const maxSecretBodyBytes = maxSecretValueLength * 6 + 4_096;

/** The metadata a response may carry: never the value, never the sealed bytes. */
export const secretSummaryOf = (info: SecretInfo): SecretSummary => ({
  id: info.id,
  name: info.name,
  createdAt: info.createdAt.toISOString(),
  updatedAt: info.updatedAt.toISOString(),
  lastUsedAt: info.lastUsedAt === null ? null : info.lastUsedAt.toISOString(),
});

/**
 * The id of the secret a create request makes: derived from the workspace, the user and the
 * Idempotency-Key, so a retried create finds the secret it made instead of making a second one.
 * The request body is not stored for idempotency (it holds the value), unlike other mutations.
 */
export const secretIdFor = (actor: Actor, key: IdempotencyKey): SecretRef =>
  SecretRef.parse(`sec_${sha256Hex(`${actor.workspaceId}\u0000${actor.userId}\u0000${key}`)}`);

/**
 * The secrets vault of the signed-in workspace. A value goes in only: no response carries it,
 * not even the one to its creation (AGENTS.md invariant 3).
 * - GET /secrets: metadata (name, created, last used), by name (any role).
 * - POST /secrets: encrypts and stores a new secret (admins only).
 * - PUT /secrets/:id: encrypts and stores a new value; the name stays (admins only).
 * - DELETE /secrets/:id: deletes it; blocks that refer to it stop working (admins only).
 * Mutations need an Idempotency-Key header. A retried create returns the secret the first
 * request made; replacing is idempotent by nature; a retried delete gets the stored response.
 * The vault writes every change to security_log.
 */
export const registerSecretRoutes = (app: Hono<AppEnv>, deps: SecretRouteDeps) => {
  const { store, guards } = deps;
  const sizeLimit = limitBody(maxSecretBodyBytes, 'errors.secret.tooLarge');

  /** The `:id` path parameter, when it is a valid secretRef. */
  const secretIdOf = (c: Context<AppEnv>): SecretRef | null => {
    const parsed = SecretRef.safeParse(c.req.param('id'));
    return parsed.success ? parsed.data : null;
  };

  app.get('/secrets', guards.requireRole(ANY_ROLE), async (c) => {
    const secrets = await store.listSecrets(c.get('actor'));
    const list: SecretList = { secrets: secrets.map(secretSummaryOf) };
    return successResponse(c, list);
  });

  app.post('/secrets', guards.requireRole(ADMIN_ROLES), sizeLimit, async (c) => {
    const key = IdempotencyKey.safeParse(c.req.header(IDEMPOTENCY_KEY_HEADER));
    if (!key.success) return errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.required');
    const body = await readJsonBody(c, CreateSecretRequest);
    if (body === null) return errorResponse(c, 'VALIDATION', 'errors.secret.invalid');
    const actor = c.get('actor');
    const result = await store.createSecret(actor, {
      id: secretIdFor(actor, key.data),
      name: body.name,
      value: body.value,
    });
    switch (result.status) {
      case 'created':
        return successResponse(c, secretSummaryOf(result.secret));
      case 'id_taken':
        // A retry: the first request's secret stays. The same key with another name is a misuse.
        return result.secret.name === body.name
          ? successResponse(c, secretSummaryOf(result.secret))
          : errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.reused');
      case 'forbidden':
        return errorResponse(c, 'FORBIDDEN', 'errors.auth.forbidden');
      case 'name_taken':
        return errorResponse(c, 'CONFLICT', 'errors.secret.nameTaken');
    }
  });

  app.put('/secrets/:id', guards.requireRole(ADMIN_ROLES), sizeLimit, async (c) => {
    if (!hasIdempotencyKey(c)) {
      return errorResponse(c, 'VALIDATION', 'errors.idempotencyKey.required');
    }
    const id = secretIdOf(c);
    const body = await readJsonBody(c, ReplaceSecretRequest);
    if (id === null || body === null)
      return errorResponse(c, 'VALIDATION', 'errors.secret.invalid');
    const result = await store.replaceSecret(c.get('actor'), id, body.value);
    switch (result.status) {
      case 'replaced':
        return successResponse(c, secretSummaryOf(result.secret));
      case 'forbidden':
        return errorResponse(c, 'FORBIDDEN', 'errors.auth.forbidden');
      case 'not_found':
        return errorResponse(c, 'NOT_FOUND', 'errors.secret.notFound');
    }
  });

  app.delete('/secrets/:id', guards.requireRole(ADMIN_ROLES), (c) =>
    runIdempotent(c, deps.idempotency, async () => {
      const id = secretIdOf(c);
      if (id === null) return failure(c, 'VALIDATION', 'errors.validation');
      const result = await store.deleteSecret(c.get('actor'), id);
      switch (result.status) {
        case 'deleted': {
          const data: DeletedSecret = { id, deleted: true };
          return success(c, data);
        }
        case 'forbidden':
          return failure(c, 'FORBIDDEN', 'errors.auth.forbidden');
        case 'not_found':
          return failure(c, 'NOT_FOUND', 'errors.secret.notFound');
      }
    }),
  );
};
