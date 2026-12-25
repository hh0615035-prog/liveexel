// Key rotation: re-encrypts every secret not sealed under the current key version (the highest
// SECRET_KEY_V<n> set), batch by batch. Each secret is opened with its old key and sealed again
// at once; the plaintext never leaves this function. Safe to run again: a secret already under
// the current key is not touched, and one changed meanwhile is left for the next run.
import { secretRotationBatchSize } from '@livetables/contracts';
import type { RotationCursor, SecretRotationRepository } from '../repositories/secret-rotation.js';
import type { VaultKeyring } from './keyring.js';
import { SecretUnavailableError, openSecret } from './open.js';
import { sealSecret } from './seal.js';

export interface RotationReport {
  /** The key version every rotated secret uses now. */
  readonly currentVersion: number;
  readonly rotated: number;
  /** Secrets that could not be opened (their key is not set, or the bytes fail to verify). */
  readonly failed: number;
  /** Secrets changed or deleted while rotating: picked up by the next run. */
  readonly skipped: number;
  /** How many secrets each key version seals afterwards. */
  readonly secretsByKeyVersion: ReadonlyMap<number, number>;
}

export interface RotationDeps {
  readonly repository: SecretRotationRepository;
  readonly keyring: VaultKeyring;
  readonly batchSize?: number;
}

export const rotateSecretKeys = async ({
  repository,
  keyring,
  batchSize = secretRotationBatchSize,
}: RotationDeps): Promise<RotationReport> => {
  let rotated = 0;
  let failed = 0;
  let skipped = 0;
  let cursor: RotationCursor | null = null;
  for (;;) {
    const batch = await repository.listOutdatedSecrets(keyring.current, batchSize, cursor);
    for (const secret of batch) {
      const context = { workspaceId: secret.workspaceId, secretId: secret.id };
      let plaintext: string;
      try {
        plaintext = openSecret(keyring, secret.sealed, context);
      } catch (error) {
        if (!(error instanceof SecretUnavailableError)) throw error;
        failed += 1;
        continue;
      }
      const sealed = sealSecret(keyring, plaintext, context);
      const stored = await repository.resealSecret(secret, secret.sealed.keyVersion, sealed);
      if (stored) rotated += 1;
      else skipped += 1;
    }
    const last = batch.at(-1);
    if (last === undefined || batch.length < batchSize) break;
    cursor = { workspaceId: last.workspaceId, id: last.id };
  }
  return {
    currentVersion: keyring.current,
    rotated,
    failed,
    skipped,
    secretsByKeyVersion: await repository.countSecretsByKeyVersion(),
  };
};
