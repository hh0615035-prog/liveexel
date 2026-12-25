// Managing a workspace's secrets (for the API): create, replace, delete and list. Values are
// encrypted here and never decrypted: this module cannot return a plaintext, and nothing it
// returns holds one. Every change is written to security_log.
import type { SecretRef } from '@livetables/contracts';
import type { Actor } from '../actor.js';
import type { Database } from '../db/database.js';
import {
  createSecretRepository,
  type CreateSecretResult,
  type DeleteSecretResult,
  type ReplaceSecretResult,
  type SecretInfo,
  type SecretRepository,
} from '../repositories/secrets.js';
import {
  createSecurityLogRepository,
  type SecurityLogRepository,
} from '../repositories/security-log.js';
import type { VaultKeyring } from './keyring.js';
import { sealSecret } from './seal.js';

export interface NewSecret {
  readonly id: SecretRef;
  readonly name: string;
  /** The plaintext, encrypted before it leaves this module. */
  readonly value: string;
}

export interface SecretVaultDeps {
  readonly repository: Pick<
    SecretRepository,
    'createSecret' | 'replaceSecretValue' | 'deleteSecret' | 'listSecrets' | 'missingSecretRefs'
  >;
  readonly securityLog: Pick<SecurityLogRepository, 'logSecurityEvent'>;
  readonly keyring: VaultKeyring;
}

export interface SecretVault {
  /** Encrypts and stores a new secret. A retry with the same id changes nothing. Admins only. */
  readonly createSecret: (actor: Actor, secret: NewSecret) => Promise<CreateSecretResult>;
  /** Encrypts and stores a new value for a secret; its name and id stay. Admins only. */
  readonly replaceSecret: (
    actor: Actor,
    id: SecretRef,
    value: string,
  ) => Promise<ReplaceSecretResult>;
  /** Deletes a secret. Blocks that refer to it can no longer call their API. Admins only. */
  readonly deleteSecret: (actor: Actor, id: SecretRef) => Promise<DeleteSecretResult>;
  /** Metadata of the workspace's secrets, by name. Any member. */
  readonly listSecrets: (actor: Actor) => Promise<SecretInfo[]>;
  /** Which of `refs` are not secrets of the actor's workspace. */
  readonly missingSecretRefs: (actor: Actor, refs: readonly SecretRef[]) => Promise<SecretRef[]>;
}

export const createSecretVault = ({
  repository,
  securityLog,
  keyring,
}: SecretVaultDeps): SecretVault => ({
  createSecret: async (actor, { id, name, value }) => {
    const sealed = sealSecret(keyring, value, { workspaceId: actor.workspaceId, secretId: id });
    const result = await repository.createSecret(actor, { id, name, sealed });
    if (result.status === 'created') {
      await securityLog.logSecurityEvent(actor, 'secret.created', { ref: id, name });
    }
    return result;
  },

  replaceSecret: async (actor, id, value) => {
    const sealed = sealSecret(keyring, value, { workspaceId: actor.workspaceId, secretId: id });
    const result = await repository.replaceSecretValue(actor, id, sealed);
    if (result.status === 'replaced') {
      await securityLog.logSecurityEvent(actor, 'secret.replaced', {
        ref: id,
        name: result.secret.name,
      });
    }
    return result;
  },

  deleteSecret: async (actor, id) => {
    const result = await repository.deleteSecret(actor, id);
    if (result.status === 'deleted') {
      await securityLog.logSecurityEvent(actor, 'secret.deleted', {
        ref: id,
        name: result.name,
      });
    }
    return result;
  },

  listSecrets: (actor) => repository.listSecrets(actor),
  missingSecretRefs: (actor, refs) => repository.missingSecretRefs(actor, refs),
});

/** The vault backed by PostgreSQL. */
export const createPostgresSecretVault = (db: Database, keyring: VaultKeyring): SecretVault =>
  createSecretVault({
    repository: createSecretRepository(db),
    securityLog: createSecurityLogRepository(db),
    keyring,
  });
