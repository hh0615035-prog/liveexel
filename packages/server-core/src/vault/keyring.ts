// The secrets vault's keys, decoded from SECRET_KEY_V1, SECRET_KEY_V2, … (validated by
// @livetables/contracts/server-env). The highest version encrypts; older ones only decrypt
// secrets the rotation command has not re-encrypted yet.
import type { EnvSource } from '@livetables/contracts';
import { parseSecretKeyring, type SecretKeyring } from '@livetables/contracts/server-env';

/** AES-256 takes a 32-byte key. */
export const AES_256_KEY_BYTES = 32;

export interface VaultKeyring {
  /** The key version new and re-encrypted secrets use. */
  readonly current: number;
  readonly keys: ReadonlyMap<number, Uint8Array>;
}

/** The keys as bytes. Throws when one does not decode to 32 bytes. */
export const vaultKeyringOf = (keyring: SecretKeyring): VaultKeyring => {
  const keys = new Map<number, Uint8Array>();
  for (const [version, text] of keyring.keys) {
    const key = Buffer.from(text, 'base64');
    if (key.length !== AES_256_KEY_BYTES) {
      throw new RangeError(`SECRET_KEY_V${String(version)} is not a 32-byte key`);
    }
    keys.set(version, key);
  }
  if (!keys.has(keyring.current)) throw new RangeError('the current key version has no key');
  return { current: keyring.current, keys };
};

/**
 * The keys from the environment (SECRET_KEY_V<n>).
 * @throws EnvValidationError when none is set or one is invalid (no values in the message).
 */
export const vaultKeyringFromEnv = (source: EnvSource): VaultKeyring =>
  vaultKeyringOf(parseSecretKeyring(source));
