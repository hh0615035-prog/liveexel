// Backup files on disk (P49): one gzipped file per backup in BACKUP_DIR, named by its UTC time
// (livetables-backup-20260101T023000Z.ndjson.gz), so names sort by age. A file is written under
// a ".partial" name and renamed when complete: a backup that failed half-way is never mistaken
// for a good one. Files are readable by their owner only (they hold personal data).
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { backupJobTimeoutMinutes, backupRetentionCount } from '@livetables/contracts';
import type { Database } from '../db/database.js';
import { writeBackup } from './dump.js';
import type { BackupSummary } from './format.js';

const BACKUP_FILE = /^livetables-backup-[0-9]{8}T[0-9]{6}Z\.ndjson\.gz$/;
const PARTIAL_FILE =
  /^livetables-backup-([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})Z\.ndjson\.gz\.partial$/;

/** When the partial file's backup started (epoch milliseconds), or undefined for other files. */
const partialStarted = (name: string): number | undefined => {
  const match = PARTIAL_FILE.exec(name);
  if (match === null) return undefined;
  const [, year, month, day, hour, minute, second] = match;
  return Date.parse(
    `${year ?? ''}-${month ?? ''}-${day ?? ''}T${hour ?? ''}:${minute ?? ''}:${second ?? ''}Z`,
  );
};

/** The file name of a backup taken at `millis` (epoch milliseconds). */
export const backupFileName = (millis: number): string =>
  `livetables-backup-${new Date(millis)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.[0-9]{3}/, '')}.ndjson.gz`;

export interface BackupFile extends BackupSummary {
  /** The file's name in the folder. */
  readonly file: string;
}

/** Writes a backup of the database into `dir` (created if missing). */
export const writeBackupFile = async (
  db: Database,
  dir: string,
  now: () => number,
): Promise<BackupFile> => {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = backupFileName(now());
  const partial = join(dir, `${file}.partial`);
  const gzip = createGzip();
  const done = pipeline(gzip, createWriteStream(partial, { flags: 'wx', mode: 0o600 }));
  // Without this, a write error would surface only once `done` is awaited.
  done.catch(() => undefined);
  try {
    const summary = await writeBackup(
      db,
      async (text) => {
        if (!gzip.write(text)) {
          await new Promise<void>((resolve, reject) => {
            gzip.once('drain', resolve);
            gzip.once('error', reject);
          });
        }
      },
      now,
    );
    gzip.end();
    await done;
    await rename(partial, join(dir, file));
    return { ...summary, file };
  } catch (error) {
    gzip.destroy();
    await done.catch(() => undefined);
    await rm(partial, { force: true });
    throw error;
  }
};

/**
 * Deletes all but the newest `keep` backups in `dir`, and partial files of backups that started
 * more than backupJobTimeoutMinutes ago (left by a process that was killed; a running backup's
 * file is younger). Other files are never touched. Returns the names deleted.
 */
export const pruneBackups = async (
  dir: string,
  now: () => number,
  keep = backupRetentionCount,
): Promise<string[]> => {
  const names = await readdir(dir);
  const old = names
    .filter((name) => BACKUP_FILE.test(name))
    .sort()
    .reverse()
    .slice(keep);
  const staleBefore = now() - backupJobTimeoutMinutes * 60_000;
  const partial = names.filter((name) => (partialStarted(name) ?? Infinity) < staleBefore);
  const deleted = [...old, ...partial].sort();
  for (const name of deleted) await rm(join(dir, name), { force: true });
  return deleted;
};

/** The lines of a backup file, unzipped. */
export const readBackupLines = (path: string): AsyncIterable<string> => {
  const gunzip = createGunzip();
  const file = createReadStream(path);
  // pipe() does not pass errors on: a missing file must fail the reading.
  file.on('error', (error) => gunzip.destroy(error));
  return createInterface({ input: file.pipe(gunzip), crlfDelay: Infinity });
};
