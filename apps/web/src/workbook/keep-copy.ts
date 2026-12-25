// "Keep my version as a copy": after a conflict, the user's version of the workbook (with the
// changes the server did not take) is stored as a new workbook, so nothing they typed is lost.
import { Workbook, maxNameLength, type WorkbookId } from '@livetables/contracts';
import type { ApiFailure } from '../api/failure.js';
import type { WorkbooksApi } from '../api/workbooks.js';

export type KeepCopyResult =
  | { readonly ok: true; readonly id: WorkbookId }
  | { readonly ok: false; readonly error: ApiFailure };

/** `name` cut to the longest name allowed, never inside a character. */
const fitName = (name: string): string => {
  let fitted = '';
  for (const character of name) {
    if (fitted.length + character.length > maxNameLength) break;
    fitted += character;
  }
  return fitted;
};

/**
 * Stores `workbook` as a new workbook named `name` (cut to the longest name allowed). The server
 * gives it a new ID and revision and computes its values.
 */
export const keepCopy = async (
  api: Pick<WorkbooksApi, 'create'>,
  workbook: Workbook,
  name: string,
): Promise<KeepCopyResult> => {
  const copy = Workbook.parse({
    ...workbook,
    name: fitName(name),
    revision: 0,
  });
  const result = await api.create(copy);
  return result.ok ? { ok: true, id: result.data.id } : { ok: false, error: result.error };
};
