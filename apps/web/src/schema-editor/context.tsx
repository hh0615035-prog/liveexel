// The schema drafts of the open workbook, and how a table view opens a cell's schema editor.
import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { CellPosition } from '../canvas/flow.js';
import { entryOf, type DraftEntry, type DraftsState, type SchemaDrafts } from './drafts.js';

const DraftsContext = createContext<SchemaDrafts | undefined>(undefined);

export function SchemaDraftsProvider({
  drafts,
  children,
}: {
  readonly drafts: SchemaDrafts;
  readonly children: ReactNode;
}) {
  return <DraftsContext.Provider value={drafts}>{children}</DraftsContext.Provider>;
}

/** The open workbook's schema drafts, or undefined where there are none (no workbook open). */
export const useOptionalSchemaDrafts = (): SchemaDrafts | undefined => useContext(DraftsContext);

/** The open workbook's schema drafts. Only inside a SchemaDraftsProvider. */
export const useSchemaDrafts = (): SchemaDrafts => {
  const drafts = useContext(DraftsContext);
  if (drafts === undefined) throw new Error('useSchemaDrafts needs a SchemaDraftsProvider');
  return drafts;
};

/** Reads part of the drafts' state; the component re-renders when that part changes. */
export const useDrafts = <T,>(drafts: SchemaDrafts, selector: (state: DraftsState) => T): T =>
  useSyncExternalStore(
    drafts.subscribe,
    () => selector(drafts.getState()),
    () => selector(drafts.getState()),
  );

/** The draft and node positions of one tab. */
export const useDraftEntry = (drafts: SchemaDrafts, key: string): DraftEntry =>
  useDrafts(drafts, (state) => entryOf(state, key));

/** Opens (or shows) the schema editor tab of a cell position. */
export interface SchemaEditorOpener {
  readonly open: (position: CellPosition) => void;
}

const OpenerContext = createContext<SchemaEditorOpener | undefined>(undefined);

export const SchemaEditorOpenerProvider = OpenerContext.Provider;

/** How to open a schema editor, or undefined where there is none (outside the app shell). */
export const useSchemaEditorOpener = (): SchemaEditorOpener | undefined =>
  useContext(OpenerContext);
