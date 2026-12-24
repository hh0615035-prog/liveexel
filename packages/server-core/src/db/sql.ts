/**
 * Parameterized SQL by construction (AGENTS.md invariant 5). A query is written with the `sql`
 * tag: every `${value}` becomes a numbered placeholder ($1, $2, ...) and travels separately as a
 * parameter, so a value can never change the statement. A nested `sql` fragment is spliced in
 * with its own placeholders renumbered. There is no way to splice a plain string into the text.
 */

/** A value sent as a query parameter. Objects for jsonb columns go through `jsonb()`. */
export type SqlParam =
  | string
  | number
  | boolean
  | null
  | Date
  | Uint8Array
  | readonly (string | null)[]
  | readonly number[];

/** A parameterized statement. Built only by the `sql` tag (its constructor is private). */
export class SqlQuery {
  /** Text pieces around the placeholders: always one more than `values`. */
  readonly #pieces: readonly string[];
  readonly #values: readonly SqlParam[];

  private constructor(pieces: readonly string[], values: readonly SqlParam[]) {
    this.#pieces = pieces;
    this.#values = values;
  }

  /** The statement with $1, $2, ... placeholders. */
  get text(): string {
    return this.#pieces.reduce((text, piece, index) => `${text}$${String(index)}${piece}`);
  }

  /** The parameters, in placeholder order. */
  get values(): readonly SqlParam[] {
    return this.#values;
  }

  /** @internal Implementation of the `sql` tag. */
  static fromTemplate(
    strings: TemplateStringsArray,
    values: readonly (SqlParam | SqlQuery)[],
  ): SqlQuery {
    if (!Object.isFrozen(strings) || !Array.isArray(strings.raw)) {
      throw new TypeError('sql must be used as a tagged template');
    }
    const pieces: string[] = [strings[0] ?? ''];
    const params: SqlParam[] = [];
    values.forEach((value, index) => {
      const next = strings[index + 1] ?? '';
      if (value instanceof SqlQuery) {
        const [first = '', ...rest] = value.#pieces;
        pieces[pieces.length - 1] += first;
        pieces.push(...rest);
        params.push(...value.#values);
        pieces[pieces.length - 1] += next;
      } else {
        params.push(value);
        pieces.push(next);
      }
    });
    return new SqlQuery(pieces, params);
  }
}

/** Tag for parameterized SQL: sql`SELECT ... WHERE id = ${id}`. */
export const sql = (strings: TemplateStringsArray, ...values: (SqlParam | SqlQuery)[]): SqlQuery =>
  SqlQuery.fromTemplate(strings, values);

/** A value for a jsonb parameter, as JSON text. Write the cast in the query: ${jsonb(x)}::jsonb. */
export const jsonb = (value: unknown): string => {
  const text: unknown = JSON.stringify(value);
  if (typeof text !== 'string') throw new TypeError('jsonb() needs a JSON-serializable value');
  return text;
};
