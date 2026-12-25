// Using a secret: the only way to get a plaintext out of the vault. Imported as
// `@livetables/server-core/secret-access` (not from the package's main entry), and an ESLint rule
// lets only the proxy (server-core's src/proxy) and apps/worker import it: the API manages
// secrets but never decrypts one (AGENTS.md invariant 3). Every use, successful or not, is
// written to security_log; a successful one also sets the secret's "last used" time.
import type { SecretRef } from '@livetables/contracts';
import type { Actor } from '../actor.js';
import type { Database } from '../db/database.js';
import { createSecretRepository, type SecretRepository } from '../repositories/secrets.js';
import {
  createSecurityLogRepository,
  type SecurityLogRepository,
} from '../repositories/security-log.js';
import type { VaultKeyring } from './keyring.js';
import { SecretUnavailableError, openSecret, type SecretUnavailableReason } from './open.js';

export { vaultKeyringFromEnv, type VaultKeyring } from './keyring.js';

export type UseSecretResult =
  /** The plaintext: use it for the one request it is for, never log or store it. */
  | { readonly status: 'ok'; readonly value: string }
  /** No such secret in the actor's workspace (deleted, or another workspace's). */
  | { readonly status: 'not_found' }
  | { readonly status: 'unavailable'; readonly reason: SecretUnavailableReason };

export interface SecretAccessDeps {
  readonly repository: Pick<SecretRepository, 'getSealedSecret' | 'markSecretUsed'>;
  readonly securityLog: Pick<SecurityLogRepository, 'logSecurityEvent'>;
  readonly keyring: VaultKeyring;
}

export interface SecretAccess {
  /** Decrypts a secret of the actor's workspace for one use. */
  readonly useSecret: (actor: Actor, ref: SecretRef) => Promise<UseSecretResult>;
}

export const createSecretAccess = ({
  repository,
  securityLog,
  keyring,
}: SecretAccessDeps): SecretAccess => ({
  useSecret: async (actor, ref) => {
    const sealed = await repository.getSealedSecret(actor, ref);
    if (sealed === null) {
      await securityLog.logSecurityEvent(actor, 'secret.use_failed', {
        ref,
        reason: 'not_found',
      });
      return { status: 'not_found' };
    }
    try {
      const value = openSecret(keyring, sealed, { workspaceId: actor.workspaceId, secretId: ref });
      await repository.markSecretUsed(actor, ref);
      await securityLog.logSecurityEvent(actor, 'secret.used', { ref });
      return { status: 'ok', value };
    } catch (error) {
      if (!(error instanceof SecretUnavailableError)) throw error;
      await securityLog.logSecurityEvent(actor, 'secret.use_failed', {
        ref,
        reason: error.reason,
      });
      return { status: 'unavailable', reason: error.reason };
    }
  },
});

/** Secret use backed by PostgreSQL. */
export const createPostgresSecretAccess = (db: Database, keyring: VaultKeyring): SecretAccess =>
  createSecretAccess({
    repository: createSecretRepository(db),
    securityLog: createSecurityLogRepository(db),
    keyring,
  });
