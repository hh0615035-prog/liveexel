// Decrypting a secret. Only the vault's use path (secret-access.ts, for the proxy and the
// worker) and the key rotation (rotate.ts) may import this file: an ESLint rule refuses it
// everywhere else (tooling/eslint-boundaries.js).
import { createDecipheriv } from 'node:crypto';
import type { SealedSecret } from '../repositories/secrets.js';
import type { VaultKeyring } from './keyring.js';
import {
  GCM_NONCE_BYTES,
  GCM_TAG_BYTES,
  SECRET_CIPHER,
  secretAad,
  type SecretContext,
} from './seal.js';

/** Why a secret could not be decrypted. */
export type SecretUnavailableReason =
  /** Its key version is not set (SECRET_KEY_V<n> removed before the rotation finished). */
  | 'key_missing'
  /** The bytes or their workspace and id do not match: changed, or copied from another row. */
  | 'tampered';

export class SecretUnavailableError extends Error {
  readonly reason: SecretUnavailableReason;

  constructor(reason: SecretUnavailableReason) {
    super(`secret unavailable: ${reason}`);
    this.name = 'SecretUnavailableError';
    this.reason = reason;
  }
}

/**
 * Decrypts a sealed secret stored at `context`.
 * @throws SecretUnavailableError when its key is not set or the bytes fail authentication.
 */
export const openSecret = (
  keyring: VaultKeyring,
  sealed: SealedSecret,
  context: SecretContext,
): string => {
  const key = keyring.keys.get(sealed.keyVersion);
  if (key === undefined) throw new SecretUnavailableError('key_missing');
  if (sealed.iv.length !== GCM_NONCE_BYTES || sealed.authTag.length !== GCM_TAG_BYTES) {
    throw new SecretUnavailableError('tampered');
  }
  try {
    const decipher = createDecipheriv(SECRET_CIPHER, key, sealed.iv, {
      authTagLength: GCM_TAG_BYTES,
    });
    decipher.setAAD(secretAad(context));
    decipher.setAuthTag(sealed.authTag);
    return Buffer.concat([decipher.update(sealed.ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new SecretUnavailableError('tampered');
  }
};
