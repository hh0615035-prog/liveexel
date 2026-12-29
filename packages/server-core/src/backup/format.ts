// The backup file format (P49): gzipped JSON lines, readable with standard tools
// (`gunzip -c file | head`). Line 1 is the header; then, for every table in BACKUP_TABLES order,
// a section line followed by exactly that many row lines (each row as PostgreSQL's to_jsonb
// writes it); the last line marks the end, so a cut-off file is detected.
import { z } from 'zod';

export const BACKUP_FORMAT = 'livetables-backup';
export const BACKUP_FORMAT_VERSION = 1;

export const BackupHeader = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(BACKUP_FORMAT_VERSION),
  /** When the snapshot was taken (ISO 8601). */
  createdAt: z.iso.datetime({ offset: true }),
  /** The migrations the database had, in the order they ran: the schema of the rows. */
  migrations: z.array(z.string().regex(/^[0-9]{4}_[a-z0-9_]+$/)).min(1),
});
export type BackupHeader = z.infer<typeof BackupHeader>;

export const BackupSection = z.object({
  table: z.string().regex(/^[a-z_]+$/),
  rows: z.number().int().nonnegative(),
});
export type BackupSection = z.infer<typeof BackupSection>;

export const BackupEnd = z.object({
  end: z.literal(true),
  tables: z.number().int().nonnegative(),
  rows: z.number().int().nonnegative(),
});
export type BackupEnd = z.infer<typeof BackupEnd>;

/** A backup file that cannot be restored: wrong format, cut off, or from a newer version. */
export class BackupFormatError extends Error {
  override readonly name = 'BackupFormatError';
}

/** Parses one control line (header, section or end) with `schema`. */
export const parseLine = <T>(schema: z.ZodType<T>, line: string | undefined, what: string): T => {
  if (line === undefined) throw new BackupFormatError(`the file ends before the ${what}`);
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new BackupFormatError(`the ${what} is not JSON`);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new BackupFormatError(`the ${what} is not valid`);
  return parsed.data;
};

/** How many rows of each table a backup holds. */
export interface BackupSummary {
  readonly createdAt: string;
  readonly migrations: number;
  readonly rows: Readonly<Record<string, number>>;
  readonly totalRows: number;
}
