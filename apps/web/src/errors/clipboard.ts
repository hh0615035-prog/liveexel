// Copying text for the person (the request ID for support), without assuming the clipboard
// works: it is missing on insecure origins and the browser may refuse.

export type CopyResult = 'copied' | 'failed';

/** The part of the Clipboard API used here. */
export interface TextClipboard {
  writeText(text: string): Promise<void>;
}

/** The browser clipboard, or undefined where there is none (server render, insecure origin). */
export const browserClipboard = (): TextClipboard | undefined =>
  typeof navigator === 'undefined' ? undefined : navigator.clipboard;

/** Copies `text`; never throws. */
export const copyText = async (
  text: string,
  clipboard: TextClipboard | undefined,
): Promise<CopyResult> => {
  if (clipboard === undefined) return 'failed';
  try {
    await clipboard.writeText(text);
    return 'copied';
  } catch {
    return 'failed';
  }
};
