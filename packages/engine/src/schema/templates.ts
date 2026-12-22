// Placeholder templates of httpGet URLs and notify messages: `{name}` is replaced by the text of
// input port `name`. Plain text substitution only: a template is never executed or evaluated,
// and a filled-in value is never scanned for placeholders again.

/**
 * `{portKey}`; anything else (`{1}`, `{ a }`, `{a.b}`) is literal text. In `${x}` only `{x}` is a
 * placeholder and the `$` stays literal: text is substituted, nothing is interpreted.
 */
const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;

/** Placeholder names in order of first appearance, without repeats. */
export const placeholdersOf = (template: string): readonly string[] => [
  ...new Set(Array.from(template.matchAll(PLACEHOLDER), (match) => match[1] ?? '')),
];

/** Replaces every placeholder with `valueOf(name)`, in one pass. */
export const fillTemplate = (template: string, valueOf: (name: string) => string): string =>
  template.replace(PLACEHOLDER, (_match, name: string) => valueOf(name));

const HTTPS = 'https://';

/**
 * Whether a placeholder sits in the scheme or host part of an https URL template. The origin
 * must be literal so input values can never choose which server is called.
 */
export const hasPlaceholderInOrigin = (template: string): boolean => {
  const rest = template.slice(HTTPS.length);
  const end = rest.search(/[/?#]/);
  const origin = end === -1 ? rest : rest.slice(0, end);
  return placeholdersOf(origin).length > 0 || origin.includes('{');
};
