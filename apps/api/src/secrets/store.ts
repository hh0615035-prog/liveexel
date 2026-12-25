import {
  createPostgresSecretVault,
  type Database,
  type SecretVault,
  type VaultKeyring,
} from '@livetables/server-core';

/**
 * Everything the secret routes need: the secrets vault of server-core, which encrypts values on
 * the way in and lists metadata. It cannot decrypt: the API never imports the decrypting entry
 * point (@livetables/server-core/secret-access), so no response can ever carry a value.
 * Tests use the same vault over an in-memory repository.
 */
export type SecretStore = SecretVault;

/** The vault backed by PostgreSQL, sealing under the keyring's current key version. */
export const createPostgresSecretStore = (db: Database, keyring: VaultKeyring): SecretStore =>
  createPostgresSecretVault(db, keyring);
