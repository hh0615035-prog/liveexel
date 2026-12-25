import { SecretRef } from '@livetables/contracts';
import { z } from 'zod';
import { ADMIN_ROLES, ANY_ROLE, actorIsMember, hasRole, type Actor } from '../actor.js';
import type { Database } from '../db/database.js';
import { isUniqueViolation } from '../db/errors.js';
import { sql } from '../db/sql.js';

/**
 * A secret encrypted with AES-256-GCM under key version `keyVersion` (AGENTS.md invariant 3).
 * This repository only stores and returns the sealed bytes: encrypting and decrypting is the
 * secrets vault's job (../vault), and the plaintext never reaches the database.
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
  readonly createdAt: Date;
  /** When the value was last set (created or replaced). */
  readonly updatedAt: Date;
  /** When the proxy or the worker last used it; null when never. */
  readonly lastUsedAt: Date | null;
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

export type CreateSecretResult =
  | { readonly status: 'created'; readonly secret: SecretInfo }
  /** A secret with this id exists already (a retried create): nothing changed. */
  | { readonly status: 'id_taken'; readonly secret: SecretInfo }
  | { readonly status: 'forbidden' }
  | { readonly status: 'name_taken' };

export type ReplaceSecretResult =
  | { readonly status: 'replaced'; readonly secret: SecretInfo }
  | { readonly status: 'forbidden' }
  | { readonly status: 'not_found' };

export type DeleteSecretResult =
  | { readonly status: 'deleted'; readonly name: string }
  | { readonly status: 'forbidden' }
  | { readonly status: 'not_found' };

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
  created_at: z.date(),
  updated_at: z.date(),
  last_used_at: z.date().nullable(),
});
const IdRow = z.object({ id: SecretRef });
const NameRow = z.object({ name: z.string() });

const infoOf = (raw: unknown): SecretInfo => {
  const row = InfoRow.parse(raw);
  return {
    id: row.id,
    name: row.name,
    keyVersion: row.key_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
  };
};

/** Sealed workspace secrets (secrets). */
export const createSecretRepository = (db: Database) => {
  /** One secret of the actor's workspace, metadata only. */
  const getSecretInfo = async (actor: Actor, id: SecretRef): Promise<SecretInfo | null> => {
    const [raw] = await db.query(sql`
      SELECT s.id, s.name, s.key_version, s.created_at, s.updated_at, s.last_used_at
      FROM secrets s
      WHERE s.workspace_id = ${actor.workspaceId} AND s.id = ${id}
        AND ${actorIsMember(actor, ANY_ROLE)}`);
    return raw === undefined ? null : infoOf(raw);
  };

  return {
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

    /**
     * Stores a new secret of the actor's workspace; never overwrites one. When `id` exists
     * already (a retried create), nothing changes and its metadata comes back. Admins only.
     */
    createSecret: async (actor: Actor, input: PutSecretInput): Promise<CreateSecretResult> => {
      if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
      const { sealed } = input;
      try {
        const [raw] = await db.query(sql`
          INSERT INTO secrets (workspace_id, id, name, key_version, iv, ciphertext, auth_tag, created_by)
          SELECT ${actor.workspaceId}, ${input.id}, ${input.name}, ${sealed.keyVersion},
            ${sealed.iv}, ${sealed.ciphertext}, ${sealed.authTag}, ${actor.userId}
          WHERE ${actorIsMember(actor, ADMIN_ROLES)}
          ON CONFLICT (workspace_id, id) DO NOTHING
          RETURNING id, name, key_version, created_at, updated_at, last_used_at`);
        if (raw !== undefined) return { status: 'created', secret: infoOf(raw) };
      } catch (error) {
        if (isUniqueViolation(error, 'secrets_workspace_id_name_key')) {
          return { status: 'name_taken' };
        }
        throw error;
      }
      const existing = await getSecretInfo(actor, input.id);
      // Not inserted and not found: the actor is no admin member (any more).
      return existing === null ? { status: 'forbidden' } : { status: 'id_taken', secret: existing };
    },

    /** Replaces the value (sealed bytes) of a secret of the actor's workspace. Admins only. */
    replaceSecretValue: async (
      actor: Actor,
      id: SecretRef,
      sealed: SealedSecret,
    ): Promise<ReplaceSecretResult> => {
      if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
      const [raw] = await db.query(sql`
        UPDATE secrets s SET
          key_version = ${sealed.keyVersion},
          iv = ${sealed.iv},
          ciphertext = ${sealed.ciphertext},
          auth_tag = ${sealed.authTag},
          updated_at = now()
        WHERE s.workspace_id = ${actor.workspaceId} AND s.id = ${id}
          AND ${actorIsMember(actor, ADMIN_ROLES)}
        RETURNING s.id, s.name, s.key_version, s.created_at, s.updated_at, s.last_used_at`);
      if (raw !== undefined) return { status: 'replaced', secret: infoOf(raw) };
      return (await getSecretInfo(actor, id)) === null
        ? { status: 'not_found' }
        : { status: 'forbidden' };
    },

    /** Deletes a secret of the actor's workspace, sealed bytes and all. Admins only. */
    deleteSecret: async (actor: Actor, id: SecretRef): Promise<DeleteSecretResult> => {
      if (!hasRole(actor, ADMIN_ROLES)) return { status: 'forbidden' };
      const [raw] = await db.query(sql`
        DELETE FROM secrets s
        WHERE s.workspace_id = ${actor.workspaceId} AND s.id = ${id}
          AND ${actorIsMember(actor, ADMIN_ROLES)}
        RETURNING s.name`);
      if (raw !== undefined) return { status: 'deleted', name: NameRow.parse(raw).name };
      return (await getSecretInfo(actor, id)) === null
        ? { status: 'not_found' }
        : { status: 'forbidden' };
    },

    getSecretInfo,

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

    /** Notes that a secret of the actor's workspace was just used. False when there is none. */
    markSecretUsed: async (actor: Actor, id: SecretRef): Promise<boolean> => {
      const rows = await db.query(sql`
        UPDATE secrets s SET last_used_at = now()
        WHERE s.workspace_id = ${actor.workspaceId} AND s.id = ${id}
          AND ${actorIsMember(actor, ANY_ROLE)}
        RETURNING s.id`);
      return rows.length > 0;
    },

    /**
     * Which of `refs` are not secrets of the actor's workspace (all of them when the actor is no
     * member). A workbook may only refer to its own workspace's secrets.
     */
    missingSecretRefs: async (actor: Actor, refs: readonly SecretRef[]): Promise<SecretRef[]> => {
      if (refs.length === 0) return [];
      const rows = await db.query(sql`
        SELECT s.id FROM secrets s
        WHERE s.workspace_id = ${actor.workspaceId} AND s.id = ANY(${refs}::text[])
          AND ${actorIsMember(actor, ANY_ROLE)}`);
      const found = new Set(rows.map((raw) => IdRow.parse(raw).id));
      return [...new Set(refs)].filter((ref) => !found.has(ref)).sort();
    },

    /** The secrets of the actor's workspace, by name: metadata only. */
    listSecrets: async (actor: Actor): Promise<SecretInfo[]> => {
      const rows = await db.query(sql`
        SELECT s.id, s.name, s.key_version, s.created_at, s.updated_at, s.last_used_at
        FROM secrets s
        WHERE s.workspace_id = ${actor.workspaceId} AND ${actorIsMember(actor, ANY_ROLE)}
        ORDER BY s.name, s.id`);
      return rows.map(infoOf);
    },
  };
};

export type SecretRepository = ReturnType<typeof createSecretRepository>;
