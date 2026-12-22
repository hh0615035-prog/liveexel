import type { z } from 'zod';

/** Raw variables, e.g. `process.env` or Vite's `import.meta.env`. */
export type EnvSource = Readonly<Record<string, unknown>>;

export interface EnvProblem {
  readonly name: string;
  readonly problem: 'missing' | 'invalid' | 'not allowed in the browser';
  /** What the value must look like. Never the value itself. */
  readonly expected?: string;
}

/** Thrown when variables are missing or invalid. The message lists every problem, no values. */
export class EnvValidationError extends Error {
  readonly problems: readonly EnvProblem[];

  constructor(problems: readonly EnvProblem[]) {
    const lines = problems.map(
      (p) =>
        `  - ${p.name}: ${p.problem}${p.expected === undefined ? '' : `, expected ${p.expected}`}`,
    );
    super(['Invalid environment variables (values are not shown):', ...lines].join('\n'));
    this.name = 'EnvValidationError';
    this.problems = problems;
  }
}

/** Keeps only non-empty string values: an empty `FOO=` line counts as unset. */
export const presentStrings = (source: EnvSource): Record<string, string> =>
  Object.fromEntries(
    Object.entries(source).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '',
    ),
  );

/** Validates `vars` against `schema`; collects one problem per failing variable, no values. */
export const validateEnv = <S extends z.ZodObject>(
  schema: S,
  vars: Readonly<Record<string, string>>,
  hints: Readonly<Record<string, string>>,
): { data?: z.output<S>; problems: EnvProblem[] } => {
  const result = schema.safeParse(vars);
  if (result.success) return { data: result.data, problems: [] };

  const names = new Set(result.error.issues.map((issue) => String(issue.path[0] ?? '')));
  const problems = [...names].sort().map((name): EnvProblem => {
    const expected = hints[name];
    const problem = vars[name] === undefined ? 'missing' : 'invalid';
    return expected === undefined ? { name, problem } : { name, problem, expected };
  });
  return { problems };
};
