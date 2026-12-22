// Typed block errors. Every error names the node and, where one is involved, the port, so the
// UI can mark the exact place. Codes map to i18n keys in the UI; no user-facing text here.
import type { CurrencyCode, NodeId, ValueKind } from '@livetables/contracts';

/** A value of the wrong type reached a port. No implicit conversion ever happens. */
export interface TypeMismatchError {
  readonly code: 'TypeMismatch';
  readonly nodeId: NodeId;
  readonly port: string;
  /** Types the port accepts here. */
  readonly expected: readonly ValueKind[];
  readonly actual: ValueKind;
  /** Position of the offending item when the port holds an array. */
  readonly index?: number;
}

/** Currency math with two different currency codes (there are no exchange rates). */
export interface CurrencyMismatchError {
  readonly code: 'CurrencyMismatch';
  readonly nodeId: NodeId;
  readonly port: string;
  readonly expected: CurrencyCode;
  readonly actual: CurrencyCode;
  readonly index?: number;
}

/** Division, modulo or a negative power of zero. `port` is the zero operand. */
export interface DivisionByZeroError {
  readonly code: 'DivisionByZero';
  readonly nodeId: NodeId;
  readonly port: string;
}

export type InvalidConfigReason =
  | 'schema'
  | 'unknownKind'
  | 'roundingOptionsOnlyForRound'
  | 'currencyRequired'
  | 'currencyOnlyForCurrency'
  | 'unsupportedConversion'
  | 'unknownPlaceholder'
  | 'placeholderInOrigin';

/** The node's config does not fit its block. `path` points into the config. */
export interface InvalidConfigError {
  readonly code: 'InvalidConfig';
  readonly nodeId: NodeId;
  readonly path: readonly (string | number)[];
  readonly reason: InvalidConfigReason;
  readonly port?: string;
}

export type InvalidValueReason =
  | 'notANumber'
  | 'notABoolean'
  | 'notADate'
  | 'invalidJson'
  | 'tooDeep'
  | 'tooLong'
  | 'overflow'
  | 'undefinedResult'
  | 'invalidClock';

/**
 * A value of the right type whose content cannot be used: text that is not a number, a result
 * beyond the number range, a power with no real result, JSON nested deeper than maxJsonDepth,
 * a clock value that is not a UTC time.
 */
export interface InvalidValueError {
  readonly code: 'InvalidValue';
  readonly nodeId: NodeId;
  readonly port: string;
  readonly reason: InvalidValueReason;
  readonly index?: number;
}

export type BlockError =
  | TypeMismatchError
  | CurrencyMismatchError
  | DivisionByZeroError
  | InvalidConfigError
  | InvalidValueError;

export type BlockErrorCode = BlockError['code'];

/**
 * Carries a `BlockError` out of a block's evaluate function. Internal: the registry catches it
 * and returns `{ ok: false, error }`, so callers never see an exception for a block error.
 */
export class BlockFailure extends Error {
  override readonly name = 'BlockFailure';
  readonly error: BlockError;

  constructor(error: BlockError) {
    super(error.code);
    this.error = error;
  }
}

/** The node an error is raised for. */
export interface ErrorSite {
  readonly nodeId: NodeId;
}

const withIndex = <T extends object>(error: T, index: number | undefined): T =>
  index === undefined ? error : { ...error, index };

export const fail = (error: BlockError): never => {
  throw new BlockFailure(error);
};

export const typeMismatch = (
  site: ErrorSite,
  port: string,
  expected: readonly ValueKind[],
  actual: ValueKind,
  index?: number,
): never =>
  fail(
    withIndex<TypeMismatchError>(
      { code: 'TypeMismatch', nodeId: site.nodeId, port, expected, actual },
      index,
    ),
  );

export const currencyMismatch = (
  site: ErrorSite,
  port: string,
  expected: CurrencyCode,
  actual: CurrencyCode,
  index?: number,
): never =>
  fail(
    withIndex<CurrencyMismatchError>(
      { code: 'CurrencyMismatch', nodeId: site.nodeId, port, expected, actual },
      index,
    ),
  );

export const divisionByZero = (site: ErrorSite, port: string): never =>
  fail({ code: 'DivisionByZero', nodeId: site.nodeId, port });

export const invalidValue = (
  site: ErrorSite,
  port: string,
  reason: InvalidValueReason,
  index?: number,
): never =>
  fail(
    withIndex<InvalidValueError>(
      { code: 'InvalidValue', nodeId: site.nodeId, port, reason },
      index,
    ),
  );

export const invalidConfigError = (
  site: ErrorSite,
  path: readonly (string | number)[],
  reason: InvalidConfigReason,
): InvalidConfigError => ({ code: 'InvalidConfig', nodeId: site.nodeId, path, reason });
