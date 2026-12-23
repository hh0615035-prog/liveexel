// Saving a file the app made, through the browser's download (no server involved).

/** How long the file's object URL lives after the download starts, in ms. */
export const REVOKE_DELAY_MS = 1000;

/** Starts a download of `blob` named `fileName`. */
export const saveFile = (blob: Blob, fileName: string): void => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, REVOKE_DELAY_MS);
};
