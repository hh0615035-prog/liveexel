import { maxLogEntriesPerPage } from '@livetables/contracts';

/** A requested page size, clamped to 1..maxLogEntriesPerPage (whole entries). */
export const pageSize = (limit: number = maxLogEntriesPerPage): number =>
  Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), maxLogEntriesPerPage) : 1;
