// Web addresses inside cell text. Only http and https links are recognized; anything else
// (javascript:, data:, file:) stays plain text.

export type TextSegment =
  | { readonly kind: 'text'; readonly text: string }
  /** `text` as written in the cell; `href` the parsed address (IDN hosts in punycode). */
  | { readonly kind: 'link'; readonly text: string; readonly href: string };

const CANDIDATE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
/** Punctuation that usually ends a sentence rather than an address. */
const TRAILING = /[.,;:!?)\]}]+$/;

/** The address as a normalized http(s) URL, or undefined. */
export const safeHref = (text: string): string | undefined => {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.username !== '' || url.password !== '') return undefined;
  return url.href;
};

/** Splits text into plain parts and links, in order. Joined, the parts give back the text. */
export const linkify = (text: string): TextSegment[] => {
  const segments: TextSegment[] = [];
  let last = 0;
  const pushText = (part: string) => {
    if (part === '') return;
    const previous = segments.at(-1);
    if (previous?.kind === 'text')
      segments[segments.length - 1] = { kind: 'text', text: previous.text + part };
    else segments.push({ kind: 'text', text: part });
  };
  for (const match of text.matchAll(CANDIDATE)) {
    const candidate = match[0].replace(TRAILING, '');
    const href = safeHref(candidate);
    if (href === undefined) continue;
    pushText(text.slice(last, match.index));
    segments.push({ kind: 'link', text: candidate, href });
    last = match.index + candidate.length;
  }
  pushText(text.slice(last));
  return segments;
};

/** The first link in some text, if any. */
export const firstLink = (text: string): string | undefined => {
  for (const segment of linkify(text)) if (segment.kind === 'link') return segment.href;
  return undefined;
};
