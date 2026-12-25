// What the top bar says about saving: nothing yet, the server sync's status, or that nothing is
// saved because no server is set up.
import type { SyncStatus } from './sync.js';

export type SaveStatus =
  /** Nothing to report yet. */
  | { readonly kind: 'idle' }
  /** No server is set up (VITE_PUBLIC_API_URL unset): the workbook lives in this page only. */
  | { readonly kind: 'notSaved' }
  | { readonly kind: SyncStatus['kind'] };

/** The save status of a server workbook. */
export const saveStatusOf = (status: SyncStatus): SaveStatus => ({ kind: status.kind });

/** Whether the status is a problem (shown as one, not only by colour). */
export const isSaveProblem = (status: SaveStatus): boolean =>
  status.kind !== 'idle' && status.kind !== 'saving' && status.kind !== 'saved';
