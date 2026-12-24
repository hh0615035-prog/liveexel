import { SecretRef } from '@livetables/contracts';
import { z } from 'zod';
import { ADMIN_ROLES, ANY_ROLE, actorIsMember, hasRole, type Actor } from '../actor.js';
import type { Database } from '../db/database.js';
import { isUniqueViolation } from '../db/errors.js';
import { sql } from '../db/sql.js';

/**
 * A secret encrypted with AES-256-GCM under key version `keyVersion` (AGENTS.md invariant 3).
 * This repository only stores and returns the sealed bytes: encrypting and decrypting is the
 * secrets vault's job, and the plaintext never reaches the database.
 */
export interface SealedSecret {
  readonly keyVersion: number;
  /** 12-byte GCM nonce. */
  readonly iv: Uint8Array;
  readonly ciphertext: Uint8Array;
  /** 16-byte GCM authentication tag. */
  readonly authTag: Uint8Array;
}

/** What may be listed about a secret: never the sealed bytes. */
export interface SecretInfo {
  readonly id: SecretRef;
  readonly name: string;
  readonly keyVersion: number;
  readonly updatedAt: Date;
}

export interface PutSecretInput {
  readonly id: SecretRef;
  readonly name: string;
  readonly sealed: SealedSecret;
}

export type PutSecretResult =
  | { readonly status: 'saved' }
  | { readonly status: 'forbidden' }
  /** Another secret of the workspace has this name. */
  | { readonly status: 'name_taken' };

const Bytes = z.instanceof(Uint8Array);
const SealedRow = z.object({
  key_version: z.int(),
  iv: Bytes,
  ciphertext: Bytes,
  auth_tag: Bytes,
});
const InfoRow = z.object({
  id: SecretRef,
  name: z.string(),
  key_version: z.int(),
  updated_at: z.date(),
});

/** Sealed workspace secrets (secrets). */
export const createSecretRepository = (db: Database) => ({
  /** Creates or replaces a secret of the actor's workspace. Admins only. */
  putSecret: async (actor: Actor, input: PutSecretInput): Promise<PutSecretResult> => {
    if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
    const { sealed } = input;
    try {
      const saved = await db.query(sql`
        INSERT INTO secrets (workspace_id, id, name, key_version, iv, ciphertext, auth_tag, created_by)
        SELECT ${actor.workspaceId}, ${input.id}, ${input.name}, ${sealed.keyVersion},
          ${sealed.iv}, ${sealed.ciphertext}, ${sealed.authTag}, ${actor.userId}
        WHERE ${actorIsMember(actor, ADMIN_ROLES)}
        ON CONFLICT (workspace_id, id) DO UPDATE SET
          name = EXCLUDED.name,
          key_version = EXCLUDED.key_version,
          iv = EXCLUDED.iv,
          ciphertext = EXCLUDED.ciphertext,
          auth_tag = EXCLUDED.auth_tag,
          updated_at = now()
        RETURNING id`);
      return saved.length > 0 ? { status: 'saved' } : { status: 'forbidden' };
    } catch (error) {
      if (isUniqueViolation(error, 'secrets_workspace_id_name_key')) {
        return { status: 'name_taken' };
      }
      throw error;
    }
  },

  /** The sealed bytes of a secret of the actor's workspace, for the server to decrypt. */
  getSealedSecret: async (actor: Actor, id: SecretRef): Promise<SealedSecret | null> => {
    const [raw] = await db.query(sql`
      SELECT s.key_version, s.iv, s.ciphertext, s.auth_tag
      FROM secrets s
      WHERE s.workspace_id = ${actor.workspaceId} AND s.id = ${id}
        AND ${actorIsMember(actor, ANY_ROLE)}`);
    if (raw === undefined) return null;
    const row = SealedRow.parse(raw);
    return {
      keyVersion: row.key_version,
      iv: row.iv,
      ciphertext: row.ciphertext,
      authTag: row.auth_tag,
    };
  },

  /** The secrets of the actor's workspace, by name: names and key versions only. */
  listSecrets: async (actor: Actor): Promise<SecretInfo[]> => {
    const rows = await db.query(sql`
      SELECT s.id, s.name, s.key_version, s.updated_at
      FROM secrets s
      WHERE s.workspace_id = ${actor.workspaceId} AND ${actorIsMember(actor, ANY_ROLE)}
      ORDER BY s.name`);
    return rows.map((raw) => {
      const row = InfoRow.parse(raw);
      return { id: row.id, name: row.name, keyVersion: row.key_version, updatedAt: row.updated_at };
    });
  },
});

export type SecretRepository = ReturnType<typeof createSecretRepository>;
