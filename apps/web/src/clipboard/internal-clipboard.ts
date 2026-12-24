// The app's internal clipboard: where "Copy with schema" puts cells with their schemas. It lives
// only in this page's memory and never reaches the system clipboard: values leave the app by
// the system clipboard and by export, schemas never do (AGENTS.md invariant 15).
import { createContext, useContext } from 'react';

export interface InternalClipboard {
  /** The text copied last, if any. */
  readonly read: () => string | undefined;
  readonly write: (text: string) => void;
}

export const createInternalClipboard = (): InternalClipboard => {
  let content: string | undefined;
  return {
    read: () => content,
    write: (text) => {
      content = text;
    },
  };
};

/** The page's one internal clipboard; tests provide their own. */
export const InternalClipboardContext = createContext<InternalClipboard>(createInternalClipboard());

export const useInternalClipboard = (): InternalClipboard => useContext(InternalClipboardContext);
