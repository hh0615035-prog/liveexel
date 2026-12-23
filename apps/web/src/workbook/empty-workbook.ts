// A new, empty workbook. It is the starting value of a store, not a change to an existing
// workbook, so it is built here rather than by an operation; everything added to it afterwards
// (tables, columns, cells) goes through operations.
import { WORKBOOK_SCHEMA_VERSION, Workbook, type IdGenerator } from '@livetables/contracts';

/**
 * The workspace of workbooks made in the browser while there is no server (and so no
 * accounts or workspaces) yet.
 */
export const LOCAL_WORKSPACE_ID = 'local';

/** An empty workbook named `name`, checked by the contracts. */
export const emptyWorkbook = (
  name: string,
  newId: IdGenerator,
  workspaceId: string = LOCAL_WORKSPACE_ID,
): Workbook =>
  Workbook.parse({
    id: newId(),
    workspaceId,
    name,
    schemaVersion: WORKBOOK_SCHEMA_VERSION,
    revision: 0,
    tables: [],
  });
