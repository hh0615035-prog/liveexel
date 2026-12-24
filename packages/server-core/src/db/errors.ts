/** PostgreSQL error code of a unique constraint violation. */
const UNIQUE_VIOLATION = '23505';

const field = (error: unknown, name: string): unknown =>
  error !== null && typeof error === 'object' && name in error
    ? (error as Record<string, unknown>)[name]
    : undefined;

/** Whether `error` is a PostgreSQL unique violation, optionally of the named constraint. */
export const isUniqueViolation = (error: unknown, constraint?: string): boolean =>
  field(error, 'code') === UNIQUE_VIOLATION &&
  (constraint === undefined || field(error, 'constraint') === constraint);
