import { z } from 'zod';

/** Decimal number as a string, so values never lose precision: "-12.50", "0", "3". No exponent. */
export const DecimalString = z.string().regex(/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/);
export type DecimalString = z.infer<typeof DecimalString>;

/** UTC date-time, ISO 8601 with a trailing Z: "2026-12-22T10:00:00Z". No offsets. */
export const UtcDateTime = z.iso.datetime({ offset: false, local: false });
export type UtcDateTime = z.infer<typeof UtcDateTime>;

/** ISO 4217 currency code: "USD", "EUR". */
export const CurrencyCode = z.string().regex(/^[A-Z]{3}$/);
export type CurrencyCode = z.infer<typeof CurrencyCode>;

export const ValueKind = z.enum([
  'empty',
  'number',
  'text',
  'boolean',
  'datetime',
  'currency',
  'json',
  'array',
]);
export type ValueKind = z.infer<typeof ValueKind>;

/** No value. Distinct from the number 0 and from empty text. */
export const EmptyValue = z.object({ type: z.literal('empty') }).strict();
export const NumberValue = z.object({ type: z.literal('number'), value: DecimalString }).strict();
export const TextValue = z.object({ type: z.literal('text'), value: z.string() }).strict();
export const BooleanValue = z.object({ type: z.literal('boolean'), value: z.boolean() }).strict();
export const DateTimeValue = z.object({ type: z.literal('datetime'), value: UtcDateTime }).strict();
export const CurrencyValue = z
  .object({ type: z.literal('currency'), amount: DecimalString, currency: CurrencyCode })
  .strict();
export const JsonValue = z.object({ type: z.literal('json'), value: z.json() }).strict();

export const ArrayValue = z
  .object({
    type: z.literal('array'),
    get items(): z.ZodArray<typeof CellValue> {
      return z.array(CellValue);
    },
  })
  .strict();

export const CellValue = z.discriminatedUnion('type', [
  EmptyValue,
  NumberValue,
  TextValue,
  BooleanValue,
  DateTimeValue,
  CurrencyValue,
  JsonValue,
  ArrayValue,
]);
export type CellValue = z.infer<typeof CellValue>;
