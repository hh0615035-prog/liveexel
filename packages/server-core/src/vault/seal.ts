// Encrypting a secret: AES-256-GCM under the current key version, with a fresh random 96-bit
// nonce for every encryption (never reused with the same key) and the secret's workspace and id
// as additional authenticated data, so sealed bytes copied to another row do not open.
import { createCipheriv, randomBytes } from 'node:crypto';
import type { SealedSecret } from '../repositories/secrets.js';
import type { VaultKeyring } from './keyring.js';

export const SECRET_CIPHER = 'aes-256-gcm';
/** GCM's recommended nonce size. */
export const GCM_NONCE_BYTES = 12;
/** Full-length GCM authentication tag. */
export const GCM_TAG_BYTES = 16;

/** Where a secret is stored: bound to its sealed bytes. */
export interface SecretContext {
  readonly workspaceId: string;
  readonly secretId: string;
}

/** The additional authenticated data of a secret. */
export const secretAad = ({ workspaceId, secretId }: SecretContext): Buffer =>
  Buffer.from(JSON.stringify(['livetables.secret', workspaceId, secretId]), 'utf8');

/** Encrypts `plaintext` under the current key. */
export const sealSecret = (
  keyring: VaultKeyring,
  plaintext: string,
  context: SecretContext,
): SealedSecret => {
  const key = keyring.keys.get(keyring.current);
  if (key === undefined) throw new RangeError('the current key version has no key');
  const iv = randomBytes(GCM_NONCE_BYTES);
  const cipher = createCipheriv(SECRET_CIPHER, key, iv, { authTagLength: GCM_TAG_BYTES });
  cipher.setAAD(secretAad(context));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return { keyVersion: keyring.current, iv, ciphertext, authTag: cipher.getAuthTag() };
};
