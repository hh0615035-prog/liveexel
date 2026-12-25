// Test support only (excluded from the build): the real secrets vault of server-core (it really
// encrypts) over an in-memory repository with the same rules as the PostgreSQL one (workspace
// ownership, admin-only writes, unique names, no overwrite on create), which
// packages/server-core/src/db.integration.test.ts checks against PostgreSQL. Membership and
// blocking are left to the session guard here.
import type { SecretRef, WorkspaceId } from '@livetables/contracts';
import {
  ADMIN_ROLES,
  createSecretVault,
  hasRole,
  vaultKeyringOf,
  type Actor,
  type SealedSecret,
  type SecretInfo,
  type SecretVaultDeps,
  type SecurityLogRepository,
} from '@livetables/server-core';
import { randomBytes } from 'node:crypto';

export interface StoredSecret {
  readonly workspaceId: WorkspaceId;
  info: SecretInfo;
  sealed: SealedSecret;
}

export const createMemorySecretStore = (
  now: () => number,
  securityLog: Pick<SecurityLogRepository, 'logSecurityEvent'>,
) => {
  const secrets: StoredSecret[] = [];
  const find = (actor: Actor, id: SecretRef) =>
    secrets.find((s) => s.workspaceId === actor.workspaceId && s.info.id === id);

  const repository: SecretVaultDeps['repository'] = {
    createSecret: (actor, { id, name, sealed }) => {
      if (!hasRole(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      const existing = find(actor, id);
      if (existing !== undefined) {
        return Promise.resolve({ status: 'id_taken', secret: { ...existing.info } });
      }
      if (secrets.some((s) => s.workspaceId === actor.workspaceId && s.info.name === name)) {
        return Promise.resolve({ status: 'name_taken' });
      }
      const at = new Date(now());
      const info: SecretInfo = {
        id,
        name,
        keyVersion: sealed.keyVersion,
        createdAt: at,
        updatedAt: at,
        lastUsedAt: null,
      };
      secrets.push({ workspaceId: actor.workspaceId, info, sealed });
      return Promise.resolve({ status: 'created', secret: { ...info } });
    },

    replaceSecretValue: (actor, id, sealed) => {
      if (!hasRole(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      const existing = find(actor, id);
      if (existing === undefined) return Promise.resolve({ status: 'not_found' });
      existing.sealed = sealed;
      existing.info = {
        ...existing.info,
        keyVersion: sealed.keyVersion,
        updatedAt: new Date(now()),
      };
      return Promise.resolve({ status: 'replaced', secret: { ...existing.info } });
    },

    deleteSecret: (actor, id) => {
      if (!hasRole(actor, ADMIN_ROLES)) return Promise.resolve({ status: 'forbidden' });
      const existing = find(actor, id);
      if (existing === undefined) return Promise.resolve({ status: 'not_found' });
      secrets.splice(secrets.indexOf(existing), 1);
      return Promise.resolve({ status: 'deleted', name: existing.info.name });
    },

    listSecrets: (actor) =>
      Promise.resolve(
        secrets
          .filter((s) => s.workspaceId === actor.workspaceId)
          .map((s) => ({ ...s.info }))
          .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
      ),

    missingSecretRefs: (actor, refs) =>
      Promise.resolve([...new Set(refs)].filter((ref) => find(actor, ref) === undefined).sort()),
  };

  const keyring = vaultKeyringOf({
    current: 1,
    keys: new Map([[1, randomBytes(32).toString('base64')]]),
  });
  const store = createSecretVault({ repository, securityLog, keyring });

  return {
    store,
    /** What is stored, sealed bytes included (to check that no plaintext is kept). */
    secrets,
    /** Notes a use, as the proxy or worker would (they live outside the API). */
    markUsed: (workspaceId: WorkspaceId, id: SecretRef) => {
      const found = secrets.find((s) => s.workspaceId === workspaceId && s.info.id === id);
      if (found !== undefined) found.info = { ...found.info, lastUsedAt: new Date(now()) };
    },
  };
};
