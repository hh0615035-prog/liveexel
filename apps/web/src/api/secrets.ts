// The API's secret routes (apps/api/src/secrets/routes.ts), typed by the contracts schemas. A
// value goes to the server only: no answer carries it back, so the browser never gets it again.
import {
  DeletedSecret,
  SecretList,
  SecretSummary,
  type CreateSecretRequest,
  type IdempotencyKey,
  type SecretRef,
} from '@livetables/contracts';
import type { ApiClient, ApiResult } from './client.js';

export interface SecretsApi {
  /** The workspace's secrets, by name: metadata only. */
  readonly list: () => Promise<ApiResult<SecretList>>;
  /**
   * Stores a new secret; the server encrypts the value. A retry of the same create sends the
   * same `key`: the server then answers with the secret the first attempt made.
   */
  readonly create: (
    request: CreateSecretRequest,
    key: IdempotencyKey,
  ) => Promise<ApiResult<SecretSummary>>;
  /** Stores a new value for a secret; its name stays. */
  readonly replace: (id: SecretRef, value: string) => Promise<ApiResult<SecretSummary>>;
  readonly remove: (id: SecretRef) => Promise<ApiResult<DeletedSecret>>;
}

const path = (id: SecretRef) => `/secrets/${encodeURIComponent(id)}`;

export const secretsApi = (client: ApiClient): SecretsApi => ({
  list: () => client.get('/secrets', SecretList),
  create: (request, key) =>
    client.mutate('POST', '/secrets', SecretSummary, { body: request, idempotencyKey: key }),
  replace: (id, value) => client.mutate('PUT', path(id), SecretSummary, { body: { value } }),
  remove: (id) => client.mutate('DELETE', path(id), DeletedSecret),
});
