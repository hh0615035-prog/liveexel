// What the app opens at start, from what the browser storage held.
import type { Workbook } from '@livetables/contracts';
import type { LoadResult, SaveStatus } from './persistence.js';

export interface Startup {
  readonly workbook: Workbook;
  /** Whether the workbook is already the stored one (when not, it is saved at once). */
  readonly stored: boolean;
  /** Whether to save to the storage at all (not when it could not even be read). */
  readonly save: boolean;
  readonly status: SaveStatus;
}

/**
 * The stored workbook when there is one; otherwise `fresh()` (a new workbook, or the sample in
 * development). Stored data that cannot be opened is kept until the first change replaces it,
 * and the user is told.
 */
export const startupFrom = (result: LoadResult, fresh: () => Workbook): Startup => {
  switch (result.kind) {
    case 'loaded':
      return { workbook: result.workbook, stored: true, save: true, status: { kind: 'idle' } };
    case 'empty':
      return { workbook: fresh(), stored: false, save: true, status: { kind: 'idle' } };
    case 'unreadable':
      return { workbook: fresh(), stored: true, save: true, status: { kind: 'unreadable' } };
    case 'unavailable':
      return { workbook: fresh(), stored: true, save: false, status: { kind: 'unavailable' } };
  }
};
