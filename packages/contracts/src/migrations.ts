import { WORKBOOK_SCHEMA_VERSION } from './workbook.js';

/** Stored data of any format version. Validate the result with the current zod schema. */
export interface VersionedData {
  readonly schemaVersion: number;
  readonly [key: string]: unknown;
}

/**
 * Upgrades data from version `from` to version `from + 1`.
 * `migrate` must return new data and never mutate its argument.
 */
export interface Migration {
  readonly from: number;
  readonly migrate: (data: VersionedData) => Readonly<Record<string, unknown>>;
}

/**
 * Registry of workbook data migrations, one per format version step. Add an entry (with a test
 * holding a stored sample of the old format) whenever `WORKBOOK_SCHEMA_VERSION` is bumped.
 */
export const workbookMigrations: readonly Migration[] = [];

/**
 * Applies migrations in version order until `data` reaches `targetVersion`.
 * Never mutates `data`: each step builds a new object.
 *
 * @throws Error when `data` is newer than `targetVersion`, or a step is missing.
 */
export const applyMigrations = (
  data: VersionedData,
  migrations: readonly Migration[] = workbookMigrations,
  targetVersion: number = WORKBOOK_SCHEMA_VERSION,
): VersionedData => {
  if (data.schemaVersion > targetVersion) {
    throw new Error(
      `Data version ${data.schemaVersion} is newer than supported version ${targetVersion}`,
    );
  }

  let current = data;
  while (current.schemaVersion < targetVersion) {
    const version = current.schemaVersion;
    const step = migrations.find((m) => m.from === version);
    if (!step) {
      throw new Error(`No migration from version ${version}`);
    }
    current = { ...step.migrate(current), schemaVersion: version + 1 };
  }
  return current;
};
