import { createContext, useContext, type ReactNode } from 'react';
import { useStore } from 'zustand';
import type { WorkbookHistory } from './history.js';
import type { WorkbookStore } from './store.js';

const WorkbookStoreContext = createContext<WorkbookStore | undefined>(undefined);

/** Makes the app's one workbook store available to the components inside. */
export function WorkbookProvider({
  store,
  children,
}: {
  readonly store: WorkbookStore;
  readonly children: ReactNode;
}) {
  return <WorkbookStoreContext.Provider value={store}>{children}</WorkbookStoreContext.Provider>;
}

/** The workbook store, or undefined when no workbook is loaded. */
export const useOptionalWorkbookStore = (): WorkbookStore | undefined =>
  useContext(WorkbookStoreContext);

/** The workbook store. Only for components rendered inside a WorkbookProvider. */
export const useWorkbookStore = (): WorkbookStore => {
  const store = useContext(WorkbookStoreContext);
  if (store === undefined) throw new Error('useWorkbookStore needs a WorkbookProvider');
  return store;
};

/** Reads part of the store's state; the component re-renders when that part changes. */
export const useWorkbook = <T,>(selector: (state: WorkbookHistory) => T): T =>
  useStore(useWorkbookStore(), selector);
