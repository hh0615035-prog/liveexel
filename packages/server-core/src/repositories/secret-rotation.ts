// Key rotation across every workspace, for the operator's `rotate-keys` command only (see
// ../vault/rotate.ts). Like the sign-in repository, its methods take no Actor: no request or
// member reaches them, only the command run by whoever holds the server's keys. It never sees a
// plaintext either; it reads and writes sealed bytes.
import { SecretRef, WorkspaceId } from '@livetables/contracts';
import { z } from 'zod';
import type { Database } from '../db/database.js';
import { jsonb, sql } from '../db/sql.js';
import type { SealedSecret } from './secrets.js';

/** A secret sealed under an older key version, where it is stored. */
export interface OutdatedSecret {
  readonly workspaceId: WorkspaceId;
  readonly id: SecretRef;
  readonly sealed: SealedSecret;
}

/** Where to continue listing: after this secret (keyset pagination). */
export interface RotationCursor {
  readonly workspaceId: WorkspaceId;
  readonly id: SecretRef;
}

const Bytes = z.instanceof(Uint8Array);
const OutdatedRow = z.object({
  workspace_id: WorkspaceId,
  id: SecretRef,
  key_version: z.int(),
  iv: Bytes,
  ciphertext: Bytes,
  auth_tag: Bytes,
});

export const createSecretRotationRepository = (db: Database) => ({
  /**
   * Up to `limit` secrets not sealed under `currentVersion`, after `cursor`, in a stable order
   * (workspace, then id).
   */
  listOutdatedSecrets: async (
    currentVersion: number,
    limit: number,
    cursor: RotationCursor | null,
  ): Promise<OutdatedSecret[]> => {
    const after =
      cursor === null
        ? sql`TRUE`
        : sql`(s.workspace_id, s.id) > (${cursor.workspaceId}::text, ${cursor.id}::text)`;
    const rows = await db.query(sql`
      SELECT s.workspace_id, s.id, s.key_version, s.iv, s.ciphertext, s.auth_tag
      FROM secrets s
      WHERE s.key_version <> ${currentVersion} AND ${after}
      ORDER BY s.workspace_id, s.id
      LIMIT ${limit}`);
    return rows.map((raw) => {
      const row = OutdatedRow.parse(raw);
      return {
        workspaceId: row.workspace_id,
        id: row.id,
        sealed: {
          keyVersion: row.key_version,
          iv: row.iv,
          ciphertext: row.ciphertext,
          authTag: row.auth_tag,
        },
      };
    });
  },

  /**
   * Stores `sealed` (the same value under the new key) for a secret still sealed under
   * `fromVersion`, and records it in security_log, in one transaction. False when the secret
   * changed or went away meanwhile: then nothing is written.
   */
  resealSecret: async (
    secret: RotationCursor,
    fromVersion: number,
    sealed: SealedSecret,
  ): Promise<boolean> =>
    db.transaction(async (tx) => {
      const updated = await tx.query(sql`
        UPDATE secrets s SET
          key_version = ${sealed.keyVersion},
          iv = ${sealed.iv},
          ciphertext = ${sealed.ciphertext},
          auth_tag = ${sealed.authTag}
        WHERE s.workspace_id = ${secret.workspaceId} AND s.id = ${secret.id}
          AND s.key_version = ${fromVersion}
        RETURNING s.id`);
      if (updated.length === 0) return false;
      await tx.query(sql`
        INSERT INTO security_log (workspace_id, user_id, event, detail)
        VALUES (${secret.workspaceId}, NULL, 'secret.rotated', ${jsonb({
          ref: secret.id,
          fromVersion,
          toVersion: sealed.keyVersion,
        })}::jsonb)`);
      return true;
    }),

  /** How many secrets each key version seals (what still needs which key). */
  countSecretsByKeyVersion: async (): Promise<ReadonlyMap<number, number>> => {
    const rows = await db.query(sql`
      SELECT s.key_version, count(*)::int AS secrets FROM secrets s GROUP BY s.key_version`);
    const Row = z.object({ key_version: z.int(), secrets: z.int() });
    return new Map(
      rows.map((raw) => {
        const row = Row.parse(raw);
        return [row.key_version, row.secrets] as const;
      }),
    );
  },
});

export type SecretRotationRepository = ReturnType<typeof createSecretRotationRepository>;
